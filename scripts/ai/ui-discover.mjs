#!/usr/bin/env node
// UI discovery — the mobile analog of dom-discover.mjs. Boots/uses the running
// emulator + installed app, launches it, dumps the live view hierarchy via
// `maestro hierarchy`, scores selector candidates, and writes a grounding artifact
// that create-generation-task.mjs auto-links by specPath + specSha256.

import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

import { REPO_ROOT, resolveEnv } from '../lib/env.mjs';
import { parseFlowSpec, readSpecFile, specSha256 } from './lib/spec-parser.mjs';
import { collectElements, runMaestroHierarchy } from './lib/hierarchy-runner.mjs';
import { assessDiscoveryEvidence } from './lib/discovery-evidence.mjs';
import {
  adb, clearApp, isBooted, launchApp, resolveAppIdentity, resolveApkForAppId, resolveAppId, serialOf, sha256File
} from '../device/device-lib.mjs';

const MAX_DISCOVERY_ATTEMPTS = 6;
const DISCOVERY_POLL_INTERVAL_MS = 1000;
const MAX_FOREGROUND_ATTEMPTS = 6;
const FOREGROUND_POLL_INTERVAL_MS = 500;
const DISCOVERY_METRICS_PREFIX = 'UI_DISCOVERY_METRICS ';

function attachCaptureAttempts(error, captureAttempts) {
  const normalized = error instanceof Error ? error : new Error(String(error));
  normalized.captureAttempts = captureAttempts;
  return normalized;
}

function printDiscoveryMetrics(captureAttempts, print = console.log) {
  const normalized = Number.isSafeInteger(captureAttempts) && captureAttempts >= 0 ? captureAttempts : 0;
  print(`${DISCOVERY_METRICS_PREFIX}${JSON.stringify({ captureAttempts: normalized })}`);
}

export function parseArgs(args) {
  const parsed = { spec: undefined, screen: undefined, serial: undefined, out: undefined, noLaunch: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--spec') { parsed.spec = args[++i]; continue; }
    if (arg === '--screen') { parsed.screen = args[++i]; continue; }
    if (arg === '--serial') { parsed.serial = args[++i]; continue; }
    if (arg === '--out') { parsed.out = args[++i]; continue; }
    if (arg === '--no-launch') { parsed.noLaunch = true; continue; }
    if (arg.startsWith('--')) { throw new Error(`Unexpected argument: ${arg}`); }
    if (!parsed.spec) { parsed.spec = arg; continue; }
    throw new Error(`Unexpected argument: ${arg}`);
  }
  return parsed;
}

function discoveryDir(flowId) {
  const dir = path.join(REPO_ROOT, '.ai-runs', 'ui-discovery', `${Date.now()}-${flowId}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function discoveryOutputPath(flowId, output) {
  if (!output) {
    return path.join(discoveryDir(flowId), 'selector-candidates.json');
  }
  const resolved = path.resolve(REPO_ROOT, output);
  const outPath = path.extname(resolved).toLowerCase() === '.json'
    ? resolved
    : path.join(resolved, 'selector-candidates.json');
  mkdirSync(path.dirname(outPath), { recursive: true });
  return outPath;
}

function normalizedExpectedScreen(value) {
  const normalized = String(value ?? '').trim().toLowerCase();
  return normalized || undefined;
}

function assertStateResult(result, action, appId) {
  const clearSucceeded = action !== 'clearApp' || /\bSuccess\b/.test(String(result?.stdout ?? ''));
  if (!result?.ok || !clearSucceeded) {
    throw new Error(`STATE_MISMATCH: ${action} failed for ${appId}.`);
  }
}

function runStateAction(action, appId, operation) {
  try {
    const result = operation();
    assertStateResult(result, action, appId);
    return result;
  } catch (error) {
    if (String(error?.message ?? '').startsWith('STATE_MISMATCH:')) {
      throw error;
    }
    throw new Error(`STATE_MISMATCH: ${action} failed for ${appId}: ${String(error?.message ?? error).slice(0, 200)}`);
  }
}

export function parseForegroundAppId(output) {
  const match = String(output ?? '').match(
    /(?:mResumedActivity|topResumedActivity|ResumedActivity)[^\n]*?\s([A-Za-z][\w.]*)\/[A-Za-z0-9_.$]+/
  );
  return match?.[1];
}

function foregroundAppId(env, serial) {
  const result = adb(['shell', 'dumpsys', 'activity', 'activities'], { env, serial });
  if (!result.ok) {
    return undefined;
  }
  return parseForegroundAppId(result.stdout);
}

async function requireTargetForeground({
  env, serial, appId, launched, getForegroundAppId, wait, maxAttempts, pollIntervalMs, now, startedAt
}) {
  const attemptsLimit = launched ? maxAttempts : 1;
  let observed;
  for (let attempt = 1; attempt <= attemptsLimit; attempt += 1) {
    try {
      observed = await getForegroundAppId(env, serial);
    } catch (error) {
      throw new Error(`STATE_MISMATCH: foreground package query failed for ${appId}; attempts: ${attempt}; durationMs: ${now() - startedAt}: ${String(error?.message ?? error).slice(0, 200)}`);
    }
    if (observed === appId) {
      return observed;
    }
    if (attempt < attemptsLimit) {
      await wait(pollIntervalMs);
    }
  }
  throw new Error(`STATE_MISMATCH: expected foreground package ${appId}, observed ${observed ?? 'unknown'}; attempts: ${attemptsLimit}; durationMs: ${now() - startedAt}.`);
}

export async function discover({ specPath, screen, serial, env, noLaunch = false, out }, dependencies = {}) {
  const {
    now = Date.now,
    checkBooted = isBooted,
    clearTargetApp = clearApp,
    launchTargetApp = launchApp,
    getForegroundAppId = foregroundAppId,
    resolveTargetAppId = resolveAppId,
    resolveTargetApk = resolveApkForAppId,
    hashApk = sha256File,
    captureHierarchy = runMaestroHierarchy,
    extractElements = collectElements,
    wait = delay,
    maxForegroundAttempts = MAX_FOREGROUND_ATTEMPTS,
    foregroundPollIntervalMs = FOREGROUND_POLL_INTERVAL_MS,
    maxDiscoveryAttempts = MAX_DISCOVERY_ATTEMPTS,
    discoveryPollIntervalMs = DISCOVERY_POLL_INTERVAL_MS
  } = dependencies;
  const startedAt = now();
  if (!existsSync(specPath)) {
    throw new Error(`Spec not found: ${specPath}`);
  }
  const content = readSpecFile(specPath);
  const parsed = parseFlowSpec(content);
  const flowId = parsed.metadata['Flow ID'] || path.basename(specPath, '.md');
  const targetSerial = serial ?? serialOf(env);
  const targetEnv = { ...env, EMULATOR_SERIAL: targetSerial };
  // Normal discovery resolves the declared spec app and its exact APK together. The
  // legacy injected pair remains only for the existing hermetic discovery seam.
  const identity = typeof dependencies.resolveTargetAppId === 'function'
    ? (() => {
        const appId = resolveTargetAppId(targetEnv);
        const apk = resolveTargetApk(targetEnv, appId);
        return { appId, apk, apkSha256: hashApk(apk) };
      })()
    : (() => {
        const resolved = resolveAppIdentity(targetEnv, {
          declaredAppId: parsed.metadata['App Id'], serial: targetSerial
        });
        return { appId: resolved.appId, apk: resolved.apkPath, apkSha256: resolved.apkSha256 };
      })();
  const { appId, apk, apkSha256 } = identity;
  const launchStateExpected = String(parsed.metadata['Launch State'] ?? 'keep').trim().toLowerCase();
  // An explicit command-line value deliberately takes precedence over the
  // behavioral spec metadata so failure-screen diagnosis remains controllable.
  const expectedScreen = normalizedExpectedScreen(screen ?? parsed.metadata['Initial Screen']);

  if (!checkBooted(targetEnv, targetSerial)) {
    throw new Error(`Emulator ${targetSerial} is not booted. Run \`npm run mobile:up\` first.`);
  }

  let launchStateApplied = 'preserved';
  if (!noLaunch) {
    if (launchStateExpected === 'fresh') {
      runStateAction('clearApp', appId, () => clearTargetApp(targetEnv, appId));
    }
    runStateAction('launchApp', appId, () => launchTargetApp(targetEnv, appId));
    launchStateApplied = launchStateExpected;
  }

  const verifiedForegroundAppId = await requireTargetForeground({
    env: targetEnv,
    serial: targetSerial,
    appId,
    launched: !noLaunch,
    getForegroundAppId,
    wait,
    maxAttempts: maxForegroundAttempts,
    pollIntervalMs: foregroundPollIntervalMs,
    now,
    startedAt
  });

  // Flutter may expose splash/SystemUI nodes before app semantics. If the spec
  // declares an initial screen, continue polling until that app-owned state is
  // observed exactly; usable but wrong/unknown app content is not safe evidence.
  let assessment;
  let lastEvidenceError;
  let lastObservedScreen = 'unknown';
  let captureAttempts = 0;
  for (let attempt = 1; attempt <= maxDiscoveryAttempts; attempt += 1) {
    captureAttempts = attempt;
    let tree;
    try {
      tree = captureHierarchy(targetEnv, { serial: targetSerial });
    } catch (error) {
      throw attachCaptureAttempts(error, captureAttempts);
    }
    const elements = extractElements(tree);
    try {
      assessment = assessDiscoveryEvidence(elements, {
        targetAppId: appId,
        foregroundAppId: verifiedForegroundAppId
      });
      lastEvidenceError = undefined;
      lastObservedScreen = assessment.observedScreen;
      if (!expectedScreen || assessment.observedScreen === expectedScreen) {
        break;
      }
      assessment = undefined;
    } catch (error) {
      if (!String(error?.message ?? '').startsWith('EVIDENCE_GAP:')) {
        throw attachCaptureAttempts(error, captureAttempts);
      }
      lastEvidenceError = error;
      lastObservedScreen = 'unknown';
    }
    if (attempt < maxDiscoveryAttempts) {
      await wait(discoveryPollIntervalMs);
    }
  }
  if (!assessment) {
    const durationMs = now() - startedAt;
    if (expectedScreen) {
      const evidenceDiagnostic = lastEvidenceError ? ` ${lastEvidenceError.message}` : '';
      throw attachCaptureAttempts(
        new Error(`STATE_MISMATCH: expected screen ${expectedScreen}, observed ${lastObservedScreen}; attempts: ${captureAttempts}; durationMs: ${durationMs}.${evidenceDiagnostic}`),
        captureAttempts
      );
    }
    throw attachCaptureAttempts(
      new Error(`${lastEvidenceError?.message ?? 'EVIDENCE_GAP: discovery did not produce app-owned evidence.'} Attempts: ${captureAttempts}; durationMs: ${durationMs}.`),
      captureAttempts
    );
  }

  const completedAt = now();

  const artifact = {
    specPath: path.relative(REPO_ROOT, path.resolve(specPath)),
    specSha256: specSha256(content),
    appId,
    apkSha256,
    deviceSerial: targetSerial,
    flowId,
    specVersion: parsed.metadata['Spec Version'] ?? '',
    capturedAt: new Date(completedAt).toISOString(),
    source: 'maestro-hierarchy',
    selectorOwnership: 'framework',
    // Keep `screen` for consumers of the existing artifact shape, but make the
    // expected state explicit alongside the independently inferred observation.
    screen: expectedScreen ?? null,
    expectedScreen: expectedScreen ?? null,
    launchStateExpected,
    launchStateApplied,
    observedScreen: assessment.observedScreen,
    attempts: captureAttempts,
    durationMs: completedAt - startedAt,
    appOwnedElementCount: assessment.appOwnedElementCount,
    rejectedElementCount: assessment.rejectedElementCount,
    elementCount: assessment.elements.length,
    elements: assessment.elements
  };

  const outPath = discoveryOutputPath(flowId, out);
  writeFileSync(outPath, `${JSON.stringify(artifact, null, 2)}\n`);
  return { artifact, outPath };
}

function printHelp() {
  console.log(`Usage:
  node scripts/ai/ui-discover.mjs --spec specs/<flow>.md [--screen <name>] [--serial <id>] [--out <artifact.json|dir>] [--no-launch]

Launches the app on the booted emulator, dumps the Maestro view hierarchy, scores
selector candidates, and writes .ai-runs/ui-discovery/<ts>-<flowId>/selector-candidates.json.
The generation task auto-links the latest artifact for the spec (matched by sha256).`);
}

async function runCli() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    printHelp();
    process.exit(1);
  }
  if (!args.spec) {
    printHelp();
    process.exit(1);
  }

  const { env } = resolveEnv();
  const { artifact, outPath } = await discover({
    specPath: args.spec, screen: args.screen, serial: args.serial, env, noLaunch: args.noLaunch, out: args.out
  });

  printDiscoveryMetrics(artifact.attempts);
  console.log(`UI discovery captured ${artifact.elementCount} selector-bearing elements.`);
  console.log(`Artifact: ${path.relative(REPO_ROOT, outPath)}`);
  const top = artifact.elements.slice(0, 8);
  for (const el of top) {
    console.log(`  - ${el.candidateSelectors[0]?.maestro}${el.text ? ` (text: ${JSON.stringify(el.text).slice(0, 40)})` : ''}`);
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli().catch((error) => {
    printDiscoveryMetrics(error?.captureAttempts, console.error);
    console.error(`UI discovery failed: ${error.message}`);
    process.exit(1);
  });
}
