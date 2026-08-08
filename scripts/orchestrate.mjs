#!/usr/bin/env node
// Top-level composites:
//   up  : boot emulator -> install APK -> detect + persist appId
//   e2e : validation -> fresh up -> UI discovery -> generation task -> brain -> gate
//         (with correlated evidence and cleanup-aware terminalization)
// Thin sequencer: device steps call device-lib directly; AI steps spawn the node CLIs
// so each step's output streams and stays independently runnable.

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

import { REPO_ROOT, resolveEnv } from './lib/env.mjs';
import { parseFlowSpec, specSha256 } from './ai/lib/spec-parser.mjs';
import { assertArtifactIdentity } from './ai/lib/discovery-evidence.mjs';
import {
  detectLaunchActivity, freshInstall, installApk, persistAppId, resolveAppIdentity, startEmulator, stopEmulator
} from './device/device-lib.mjs';
import { createPipelineRecorder, sanitizePipelineDiagnostic } from './ai/lib/pipeline-recorder.mjs';

const MAX_CHILD_DIAGNOSTIC_LENGTH = 2_000;
const DEFAULT_CHILD_CAPTURE_BYTES = 64 * 1024;

function isUtf8Continuation(byte) {
  return (byte & 0xc0) === 0x80;
}

function utf8SafePrefix(buffer, limit) {
  if (buffer.length <= limit) return buffer;
  let end = limit;
  while (end > 0 && isUtf8Continuation(buffer[end])) end -= 1;
  return buffer.subarray(0, end);
}

function utf8SafeSuffix(buffer, limit) {
  let start = Math.max(0, buffer.length - limit);
  while (start < buffer.length && isUtf8Continuation(buffer[start])) start += 1;
  return buffer.subarray(start);
}

function createBoundedCapture(limit = DEFAULT_CHILD_CAPTURE_BYTES) {
  const marker = Buffer.from('\n…[output truncated; head and tail retained]…\n');
  if (!Number.isInteger(limit) || limit <= marker.length) {
    throw new TypeError(`maxCaptureBytes must be an integer greater than ${marker.length}.`);
  }
  const retainedBytes = limit - marker.length;
  const headLimit = Math.floor(retainedBytes / 2);
  const tailLimit = retainedBytes - headLimit;
  let completeChunks = [];
  let completeBytes = 0;
  let truncated = false;
  const headChunks = [];
  let headBytes = 0;
  let tailChunks = [];
  let tailBytes = 0;
  let tailStart = 0;
  let tailOffset = 0;

  const appendHead = (buffer) => {
    // Retain at most three look-ahead bytes so the final prefix can retreat from
    // an incomplete four-byte UTF-8 code point without retaining unbounded data.
    const remaining = headLimit + 3 - headBytes;
    if (remaining <= 0 || buffer.length === 0) return;
    // Copy the retained prefix. A subarray would keep an arbitrarily large
    // source chunk's backing store alive despite the logical capture cap.
    const retained = Buffer.from(buffer.subarray(0, remaining));
    headChunks.push(retained);
    headBytes += retained.length;
  };
  const appendTail = (buffer) => {
    if (buffer.length === 0) return;
    if (buffer.length >= tailLimit) {
      // One oversized write supersedes the prior tail. Copy only the bounded
      // suffix so the write's full backing store is immediately releasable.
      tailChunks = [Buffer.from(buffer.subarray(buffer.length - tailLimit))];
      tailBytes = tailLimit;
      tailStart = 0;
      tailOffset = 0;
      return;
    }
    tailChunks.push(Buffer.from(buffer));
    tailBytes += buffer.length;
    let overflow = tailBytes - tailLimit;
    while (overflow > 0 && tailStart < tailChunks.length) {
      const available = tailChunks[tailStart].length - tailOffset;
      if (overflow >= available) {
        overflow -= available;
        tailBytes -= available;
        tailStart += 1;
        tailOffset = 0;
      } else {
        tailOffset += overflow;
        tailBytes -= overflow;
        overflow = 0;
      }
    }
    if (tailStart > 64 && tailStart * 2 >= tailChunks.length) {
      tailChunks = tailChunks.slice(tailStart);
      tailStart = 0;
    }
  };
  const retainTruncated = (buffer) => {
    appendHead(buffer);
    appendTail(buffer);
  };
  const tailValue = () => {
    if (tailStart >= tailChunks.length) return Buffer.alloc(0);
    const active = tailChunks.slice(tailStart);
    const chunks = tailOffset > 0
      ? [active[0].subarray(tailOffset), ...active.slice(1)]
      : active;
    return utf8SafeSuffix(Buffer.concat(chunks, tailBytes), tailLimit);
  };
  return {
    append(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (!truncated && completeBytes + buffer.length <= limit) {
        // Own only the retained bytes; callers may provide a tiny view over a
        // much larger backing store.
        completeChunks.push(Buffer.from(buffer));
        completeBytes += buffer.length;
        return;
      }
      if (!truncated) {
        truncated = true;
        for (const retained of completeChunks) retainTruncated(retained);
        completeChunks = [];
        completeBytes = 0;
      }
      retainTruncated(buffer);
    },
    value() {
      if (!truncated) return Buffer.concat(completeChunks, completeBytes).toString('utf8');
      const head = utf8SafePrefix(Buffer.concat(headChunks, headBytes), headLimit);
      return Buffer.concat([head, marker, tailValue()]).toString('utf8');
    }
  };
}

function streamWithBackpressure(source, destination, capture) {
  let waitingForDrain = false;
  source?.on('data', (chunk) => {
    capture.append(chunk);
    const accepted = destination.write(chunk);
    if (accepted !== false || waitingForDrain || typeof source.pause !== 'function'
      || typeof source.resume !== 'function' || typeof destination.once !== 'function') return;
    waitingForDrain = true;
    source.pause();
    destination.once('drain', () => {
      waitingForDrain = false;
      source.resume();
    });
  });
}

function step(title) {
  console.log(`\n──▶ ${title}`);
}

export function runNodeProcess(scriptRel, args, {
  env,
  spawnImpl = spawn,
  stdout = process.stdout,
  stderr = process.stderr,
  maxCaptureBytes = DEFAULT_CHILD_CAPTURE_BYTES
} = {}) {
  return new Promise((resolve) => {
    const child = spawnImpl('node', [path.join(REPO_ROOT, scriptRel), ...args], {
      stdio: ['inherit', 'pipe', 'pipe'],
      ...(env ? { env } : {}),
      shell: false
    });
    const capturedStdout = createBoundedCapture(maxCaptureBytes);
    const capturedStderr = createBoundedCapture(maxCaptureBytes);
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    streamWithBackpressure(child.stdout, stdout, capturedStdout);
    streamWithBackpressure(child.stderr, stderr, capturedStderr);
    child.once('error', (error) => {
      capturedStderr.append(Buffer.from(`\n${error.message}`));
      finish({ status: 1, stdout: capturedStdout.value(), stderr: capturedStderr.value(), error });
    });
    child.once('close', (status, signal) => {
      finish({ status: status ?? 1, stdout: capturedStdout.value(), stderr: capturedStderr.value(), signal });
    });
  });
}

export async function up(env, { fresh = false, onProgress = () => {}, declaredAppId } = {}, dependencies = {}) {
  const {
    startEmulator: startEmulatorImpl = startEmulator,
    resolveAppIdentity: resolveAppIdentityImpl = resolveAppIdentity,
    freshInstall: freshInstallImpl = freshInstall,
    installApk: installApkImpl = installApk,
    detectLaunchActivity: detectLaunchActivityImpl = detectLaunchActivity,
    persistAppId: persistAppIdImpl = persistAppId
  } = dependencies;
  const identity = resolveAppIdentityImpl(env, { declaredAppId });
  step('Booting emulator');
  const boot = await startEmulatorImpl(env);
  console.log(boot.reused ? 'Reusing running emulator.' : 'Emulator booted.');
  onProgress({ operation: 'boot', reused: Boolean(boot.reused) });

  step('Installing APK');
  const apk = identity.apkPath;
  let installResult;
  if (fresh) {
    installResult = freshInstallImpl(env, apk, { appId: identity.appId });
  } else {
    installResult = installApkImpl(env, apk);
  }
  onProgress({ operation: 'install', fresh });
  const appId = identity.appId;
  const launchActivity = detectLaunchActivityImpl(env, appId);
  persistAppIdImpl(env, { appId, launchActivity, apk });
  console.log(`App ready: ${appId}${launchActivity ? ` (${launchActivity})` : ''}`);
  return {
    appId,
    apkPath: identity.apkPath,
    apkSha256: identity.apkSha256,
    deviceSerial: identity.deviceSerial,
    fresh,
    boot,
    install: { fresh, appId, apkPath: identity.apkPath, result: installResult ?? null }
  };
}

export function parseArgs(args) {
  const parsed = { spec: undefined, test: undefined, keepEmulator: false, stop: false, ui: false, brain: undefined };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--spec') { parsed.spec = args[++i]; continue; }
    if (args[i] === '--test' || args[i] === '--flow') { parsed.test = args[++i]; continue; }
    if (args[i] === '--keep-emulator') { parsed.keepEmulator = true; continue; }
    if (args[i] === '--stop') { parsed.stop = true; continue; }
    if (args[i] === '--ui' || args[i] === '--headed' || args[i] === '--window') { parsed.ui = true; continue; }
    if (args[i] === '--brain') {
      const brain = args[++i];
      if (!['auto', 'claude', 'codex'].includes(brain)) {
        throw new Error('--brain must be one of: auto, claude, codex.');
      }
      parsed.brain = brain;
      continue;
    }
    if (!args[i].startsWith('--') && !parsed.test) { parsed.test = args[i]; continue; }
  }
  return parsed;
}

// Boot the emulator (reuse if running), then run a test on it. The gate handles the
// fresh APK install + execution + verdict; with no --spec it runs the flow directly,
// and with no args it gates every spec/flow pair.
async function test(env, args) {
  step(`Booting emulator${args.ui ? ' (UI / windowed)' : ''}`);
  // --ui forces a visible window regardless of EMULATOR_HEADLESS.
  const boot = await startEmulator(env, args.ui ? { headless: false } : {});
  if (boot.reused) {
    console.log(args.ui
      ? 'Reusing the running emulator. If it is headless, run `npm run mobile:down` first to relaunch it windowed.'
      : 'Reusing running emulator.');
  } else {
    console.log(`Emulator booted${args.ui ? ' (windowed).' : '.'}`);
  }

  let status = 0;
  if (args.spec && args.test) {
    step(`Gate (fresh install + run + verdict): ${args.test}`);
    status = (await runNodeProcess('scripts/ai/generated-flow-gate.mjs', ['--spec', args.spec, '--test', args.test])).status;
  } else if (args.test) {
    step(`Fresh install + run flow: ${args.test}`);
    freshInstall(env);
    status = (await runNodeProcess('scripts/device/run-flow.mjs', [args.test])).status;
  } else {
    step('Gate all specs/flows (fresh install per flow)');
    status = (await runNodeProcess('scripts/ai/gate-all.mjs', [])).status;
  }

  // Leave the emulator running by default so repeat runs reuse it; --stop to tear down.
  if (args.stop) {
    step('Stopping emulator');
    stopEmulator(env);
  }
  if (status !== 0) {
    throw new Error('Test run failed.');
  }
  console.log('\n✓ Test run passed.');
}

function createE2eRunId(specPath) {
  return `${Date.now()}-${path.basename(specPath, path.extname(specPath)).replace(/[^A-Za-z0-9._-]/g, '-')}`;
}

function pipelineOutputPath(runId) {
  return path.join(REPO_ROOT, '.ai-runs', 'e2e', runId, 'pipeline.json');
}

function requireSuccessfulChild(result, label) {
  if (!result || result.status !== 0) {
    throw childProcessFailure(result, label);
  }
  return result.stdout ?? '';
}

function childProcessFailure(result, label) {
  const error = new Error(`${label} failed${result?.status === undefined ? '.' : ` (exit ${result.status}).`}`);
  error.childResult = result;
  return error;
}

function requiredEvidencePath(output, label, pattern) {
  const matches = [...String(output).matchAll(pattern)];
  const value = matches.at(-1)?.[1];
  if (!value) {
    throw new Error(`Could not determine ${label} evidence path from command output.`);
  }
  return value;
}

function optionalEvidencePath(output, pattern) {
  return [...String(output).matchAll(pattern)].at(-1)?.[1];
}

function normalizedRepositoryPath(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} path is missing.`);
  }
  const resolved = path.resolve(REPO_ROOT, value.trim());
  const relative = path.relative(REPO_ROOT, resolved);
  if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${label} path must identify a file inside the repository.`);
  }
  return relative.split(path.sep).join('/');
}

export function assertCompleteDeviceIdentity(device) {
  const fail = (message) => { throw new Error(`DEVICE_IDENTITY: ${message}`); };
  if (!device || typeof device !== 'object' || Array.isArray(device)) fail('up did not return an identity object.');
  if (typeof device.appId !== 'string' || !/^[A-Za-z][\w.]+$/.test(device.appId)) fail('appId is missing or invalid.');
  if (typeof device.apkPath !== 'string' || !path.isAbsolute(device.apkPath)) fail('apkPath must be an absolute path.');
  if (typeof device.apkSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(device.apkSha256)) fail('apkSha256 must be a SHA-256 digest.');
  if (typeof device.deviceSerial !== 'string' || !device.deviceSerial.trim()) fail('deviceSerial is missing.');
  if (device.fresh !== true) fail('up must report a fresh installation.');
  if (!device.boot || typeof device.boot !== 'object' || typeof device.boot.reused !== 'boolean') fail('boot evidence is missing.');
  if (device.boot.serial !== device.deviceSerial) fail('boot evidence does not match deviceSerial.');
  const install = device.install;
  if (!install || typeof install !== 'object' || install.fresh !== true) fail('fresh install evidence is missing.');
  if (install.appId !== device.appId || install.apkPath !== device.apkPath) {
    fail('install evidence does not match the resolved app/APK identity.');
  }
  if (!install.result || typeof install.result !== 'object' || install.result.installed !== true) {
    fail('install evidence does not prove a successful installation.');
  }
  if (install.result.appId !== device.appId) fail('install result appId does not match.');
  if (typeof install.result.uninstalled !== 'boolean') fail('install result uninstalled state is missing.');
  return device;
}

export function assertAdjacentGenerationManifest(taskPath, emittedManifestPath) {
  const normalizedTask = normalizedRepositoryPath(taskPath, 'Generation task');
  const normalizedManifest = normalizedRepositoryPath(emittedManifestPath, 'Generation manifest');
  const expected = path.posix.join(path.posix.dirname(normalizedTask), 'manifest.json');
  if (normalizedManifest !== expected) {
    throw new Error(`Generation manifest must be adjacent to the exact generation task (expected ${expected}, got ${normalizedManifest}).`);
  }
  return normalizedManifest;
}

export function assertSuccessfulGateSummary({
  childResult,
  summary,
  emittedSummaryPath,
  emittedEvidencePath,
  targetPath
}) {
  if (!childResult || childResult.status !== 0) throw childProcessFailure(childResult, 'Execution gate');
  const summaryPath = normalizedRepositoryPath(emittedSummaryPath, 'Gate summary');
  const evidencePath = normalizedRepositoryPath(emittedEvidencePath, 'Gate evidence');
  const expectedTarget = normalizedRepositoryPath(targetPath, 'Gate target');
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) {
    throw new Error('Gate summary must be a JSON object for a successful execution gate.');
  }
  if (summary.schemaVersion !== 1) throw new Error('Gate summary schemaVersion must be 1.');
  if (summary.status !== 'passed') throw new Error('Gate summary status must be passed.');
  if (summary.failureStage !== undefined && summary.failureStage !== null) {
    throw new Error('Passed gate summary must not record a failure stage.');
  }
  if (normalizedRepositoryPath(summary.summaryPath, 'Recorded gate summary') !== summaryPath) {
    throw new Error('Gate summary path does not match the emitted summary path.');
  }
  if (normalizedRepositoryPath(summary.evidencePath, 'Recorded gate evidence') !== evidencePath) {
    throw new Error('Gate evidence path does not match the emitted evidence path.');
  }
  if (path.posix.dirname(summaryPath) !== evidencePath) {
    throw new Error('Gate summary is not inside the exact emitted evidence directory.');
  }
  if (normalizedRepositoryPath(summary.testPath, 'Recorded gate test') !== expectedTarget) {
    throw new Error('Gate summary testPath does not match the exact generated target.');
  }
  if (summary.maestroExitCode !== 0) throw new Error('Gate summary must record Maestro exit code 0.');
  if (summary.counters?.reviewCount !== 1 || summary.counters?.maestroRuns !== 1) {
    throw new Error('Gate summary must record exactly one review and one Maestro run.');
  }
  const junit = summary.junit;
  if (!junit || junit.ok !== true || !Number.isInteger(junit.total) || junit.total < 1
    || !Number.isInteger(junit.passed) || junit.passed < 1
    || junit.passed !== junit.total
    || junit.failed !== 0 || junit.errors !== 0 || junit.skipped !== 0) {
    throw new Error('Gate summary JUnit verdict must be ok with at least one pass and zero failed, error, or skipped cases.');
  }
  return summary;
}

function childFailureDetails(error) {
  const result = error?.childResult;
  if (!result) return {};
  return {
    exitStatus: result.status,
    signal: result.signal ?? null,
    errorCode: result.error?.code ?? null,
    stdoutDiagnostic: sanitizePipelineDiagnostic(result.stdout ?? '', MAX_CHILD_DIAGNOSTIC_LENGTH),
    stderrDiagnostic: sanitizePipelineDiagnostic(result.stderr ?? '', MAX_CHILD_DIAGNOSTIC_LENGTH)
  };
}

function emitDiagnostic(reportError, message) {
  try {
    reportError(message);
  } catch {
    // Diagnostics are secondary and must never replace the pipeline failure.
  }
}

function recordStageFailure(recorder, stage, error, details, reportError) {
  try {
    recorder.failStage(stage, error, { ...details, ...childFailureDetails(error) });
  } catch (recordError) {
    emitDiagnostic(reportError, `Pipeline evidence update failed while preserving ${stage} error: ${recordError.message}`);
  }
}

function readJsonArtifact(artifactPath, readFile) {
  try {
    return JSON.parse(readFile(path.resolve(REPO_ROOT, artifactPath), 'utf8'));
  } catch (error) {
    throw new Error(`Could not read pipeline evidence ${artifactPath}: ${error.message}`);
  }
}

function incrementMeasuredCounter(recorder, counters, name) {
  const amount = counters?.[name];
  if (Number.isInteger(amount) && amount > 0) {
    recorder.increment(name, amount);
  }
}

function discoveryAttempts(discoveryPath, readFile = readFileSync) {
  try {
    const artifact = JSON.parse(readFile(path.resolve(REPO_ROOT, discoveryPath), 'utf8'));
    return Number.isInteger(artifact.attempts) && artifact.attempts > 0 ? artifact.attempts : undefined;
  } catch {
    return undefined;
  }
}

function reportedDiscoveryCaptureAttempts(result) {
  const diagnostic = `${result?.stdout ?? ''}\n${result?.stderr ?? ''}`;
  const encoded = [...diagnostic.matchAll(/^UI_DISCOVERY_METRICS\s+(\{[^\r\n]+\})\s*$/gm)].at(-1)?.[1];
  if (!encoded) return undefined;
  try {
    const value = JSON.parse(encoded)?.captureAttempts;
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  } catch {
    return undefined;
  }
}

export async function e2e(env, args, dependencies = {}) {
  const {
    existsSpec = existsSync,
    runNode = runNodeProcess,
    up: upImpl = up,
    stopEmulator: stopEmulatorImpl = stopEmulator,
    createPipelineRecorder: createRecorder = createPipelineRecorder,
    createRunId = createE2eRunId,
    pipelineOutputPath: resolvePipelineOutputPath = pipelineOutputPath,
    assertDiscoveryIdentity = assertArtifactIdentity,
    readFile = readFileSync,
    print = console.log,
    reportError = console.error
  } = dependencies;
  const specPath = args.spec ?? 'specs/app-smoke.md';
  const runId = createRunId(specPath);
  const outputPath = resolvePipelineOutputPath(runId);
  const recorder = createRecorder({ runId, specPath, outputPath });
  recorder.write('running');
  print(`Pipeline evidence: ${path.relative(REPO_ROOT, outputPath)}`);
  let primaryError;
  let initialScreen;
  let declaredAppId;
  let validatedSpecSha256;
  let deviceIdentity;

  try {
    step(`Validating spec ${specPath}`);
    recorder.startStage('validation');
    try {
      if (!existsSpec(path.resolve(REPO_ROOT, specPath))) {
        throw new Error(`Spec not found: ${specPath}. Pass --spec <path>.`);
      }
      requireSuccessfulChild(await runNode('scripts/ai/validate-flow-spec.mjs', [specPath]), 'Spec validation');
      const parsedSpec = parseFlowSpec(readFile(path.resolve(REPO_ROOT, specPath), 'utf8'));
      validatedSpecSha256 = specSha256(readFile(path.resolve(REPO_ROOT, specPath), 'utf8'));
      initialScreen = String(parsedSpec.metadata['Initial Screen'] ?? '').trim() || undefined;
      declaredAppId = String(parsedSpec.metadata['App Id'] ?? '').trim() || undefined;
      recorder.finishStage('validation', { specPath, initialScreen: initialScreen ?? null, declaredAppId: declaredAppId ?? null });
    } catch (error) {
      recordStageFailure(recorder, 'validation', error, { specPath }, reportError);
      throw error;
    }

    step('Booting emulator and fresh-installing APK');
    recorder.startStage('device');
    try {
      const device = await upImpl(env, {
        fresh: true,
        declaredAppId,
        onProgress(progress) {
          if (progress?.operation === 'boot') recorder.increment('bootCount');
          if (progress?.operation === 'install') recorder.increment('installCount');
        }
      });
      deviceIdentity = assertCompleteDeviceIdentity(device);
      recorder.finishStage('device', {
        appId: device.appId, apkPath: device.apkPath ?? null, apkSha256: device.apkSha256 ?? null,
        deviceSerial: device.deviceSerial ?? null, freshInstall: true, boot: device.boot ?? null, install: device.install ?? null
      });
    } catch (error) {
      recordStageFailure(recorder, 'device', error, { freshInstall: true }, reportError);
      throw error;
    }

    step('UI discovery');
    recorder.startStage('discovery');
    let discoveryPath;
    let captureAttempts;
    let attemptsRecorded = false;
    try {
      const discoveryArgs = ['--spec', specPath];
      if (initialScreen) {
        discoveryArgs.push('--screen', initialScreen);
      }
      const discoveryResult = await runNode('scripts/ai/ui-discover.mjs', discoveryArgs, { capture: true });
      const reportedAttempts = reportedDiscoveryCaptureAttempts(discoveryResult);
      const output = requireSuccessfulChild(discoveryResult, 'UI discovery');
      discoveryPath = requiredEvidencePath(output, 'UI discovery', /^Artifact:\s*(\S+)\s*$/gm);
      const artifact = readJsonArtifact(discoveryPath, readFile);
      const artifactAttempts = discoveryAttempts(discoveryPath, readFile);
      if (reportedAttempts !== undefined && artifactAttempts !== undefined && reportedAttempts !== artifactAttempts) {
        throw new Error(`UI discovery capture-attempt evidence disagrees (process ${reportedAttempts}, artifact ${artifactAttempts}).`);
      }
      captureAttempts = artifactAttempts ?? reportedAttempts;
      if (captureAttempts) {
        recorder.increment('discoveryAttempts', captureAttempts);
        attemptsRecorded = true;
      }
      assertDiscoveryIdentity(artifact, {
        specPath: path.relative(REPO_ROOT, path.resolve(specPath)).split(path.sep).join('/'),
        specSha256: validatedSpecSha256,
        appId: deviceIdentity.appId,
        apkSha256: deviceIdentity.apkSha256,
        deviceSerial: deviceIdentity.deviceSerial
      });
      recorder.finishStage('discovery', { evidence: { discovery: discoveryPath }, attempts: captureAttempts ?? null });
    } catch (error) {
      captureAttempts ??= reportedDiscoveryCaptureAttempts(error?.childResult);
      if (!attemptsRecorded && captureAttempts) {
        try {
          recorder.increment('discoveryAttempts', captureAttempts);
          attemptsRecorded = true;
        } catch (recordError) {
          emitDiagnostic(reportError, `Could not record failed discovery attempts: ${recordError.message}`);
        }
      }
      recordStageFailure(recorder, 'discovery', error, { attempts: captureAttempts ?? null }, reportError);
      throw error;
    }

    step('Building generation task');
    recorder.startStage('task');
    let taskPath;
    let target;
    let generationManifest;
    try {
      const taskArgs = [specPath, '--ui-artifact', discoveryPath];
      taskArgs.push('--app-id', deviceIdentity.appId, '--apk-path', deviceIdentity.apkPath, '--device-serial', deviceIdentity.deviceSerial);
      const output = requireSuccessfulChild(
        await runNode('scripts/ai/create-generation-task.mjs', taskArgs, { capture: true }),
        'Generation task creation'
      );
      taskPath = normalizedRepositoryPath(
        requiredEvidencePath(output, 'generation task', /^Generation task:\s*(\S+)\s*$/gm),
        'Generation task'
      );
      target = normalizedRepositoryPath(
        requiredEvidencePath(output, 'target flow', /^Target flow:\s*(\S+)\s*$/gm),
        'Target flow'
      );
      generationManifest = assertAdjacentGenerationManifest(
        taskPath,
        requiredEvidencePath(output, 'Generation manifest', /^Generation manifest:\s*(\S+)\s*$/gm)
      );
      recorder.finishStage('task', { evidence: { task: taskPath, target }, generationManifest });
    } catch (error) {
      recordStageFailure(recorder, 'task', error, {}, reportError);
      throw error;
    }

    step('Generating flow with AI brain');
    recorder.startStage('generation');
    try {
      recorder.increment('generationAttempts');
      requireSuccessfulChild(
        await runNode('scripts/ai/ai-generate.mjs', [taskPath, '--out', target, '--brain', args.brain ?? 'auto'], { capture: true }),
        'AI generation'
      );
      recorder.finishStage('generation', { brain: args.brain ?? 'auto' });
    } catch (error) {
      recordStageFailure(recorder, 'generation', error, { brain: args.brain ?? 'auto' }, reportError);
      throw error;
    }

    step('Execution gate');
    recorder.startStage('gate');
    let gateDetails = {};
    try {
      recorder.increment('gateCount');
      const result = await runNode('scripts/ai/generated-flow-gate.mjs', [
        '--spec', specPath, '--test', target, '--generation-manifest', generationManifest
      ], {
        capture: true,
        env: { ...env, GATE_FRESH_INSTALL: 'false' }
      });
      const combinedOutput = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
      const gateSummaryPath = optionalEvidencePath(combinedOutput, /^Gate summary:\s*(\S+)\s*$/gm);
      const outputGatePath = optionalEvidencePath(combinedOutput, /^Evidence:\s*(\S+)\s*$/gm);
      const gateChildError = result?.status === 0 ? undefined : childProcessFailure(result, 'Execution gate');
      gateDetails = {
        gateSummaryPath: gateSummaryPath ?? null,
        gateStatus: null,
        ...(outputGatePath ? { evidence: { gate: outputGatePath } } : {})
      };
      let gateSummary;
      let enrichmentError;
      try {
        if (gateSummaryPath) {
          gateSummary = readJsonArtifact(gateSummaryPath, readFile);
          if (gateChildError) {
            incrementMeasuredCounter(recorder, gateSummary.counters, 'reviewCount');
            incrementMeasuredCounter(recorder, gateSummary.counters, 'maestroRuns');
          }
        }
        const gatePath = outputGatePath ?? gateSummary?.evidencePath;
        gateDetails = {
          gateSummaryPath: gateSummaryPath ?? null,
          gateStatus: gateSummary?.status ?? null,
          ...(gatePath ? { evidence: { gate: gatePath } } : {})
        };
      } catch (error) {
        enrichmentError = error;
        const diagnostic = sanitizePipelineDiagnostic(error, 500);
        gateDetails.enrichmentDiagnostic = diagnostic;
        emitDiagnostic(reportError, `Gate evidence enrichment failed: ${diagnostic}`);
      }
      if (gateChildError) throw gateChildError;
      if (enrichmentError) throw enrichmentError;
      const requiredGateSummaryPath = requiredEvidencePath(combinedOutput, 'Gate summary', /^Gate summary:\s*(\S+)\s*$/gm);
      const requiredGatePath = requiredEvidencePath(combinedOutput, 'gate', /^Evidence:\s*(\S+)\s*$/gm);
      gateSummary ??= readJsonArtifact(requiredGateSummaryPath, readFile);
      assertSuccessfulGateSummary({
        childResult: result,
        summary: gateSummary,
        emittedSummaryPath: requiredGateSummaryPath,
        emittedEvidencePath: requiredGatePath,
        targetPath: target
      });
      incrementMeasuredCounter(recorder, gateSummary.counters, 'reviewCount');
      incrementMeasuredCounter(recorder, gateSummary.counters, 'maestroRuns');
      gateDetails = {
        gateSummaryPath: normalizedRepositoryPath(requiredGateSummaryPath, 'Gate summary'),
        gateStatus: gateSummary.status,
        evidence: { gate: normalizedRepositoryPath(requiredGatePath, 'Gate evidence') }
      };
      recorder.finishStage('gate', gateDetails);
    } catch (error) {
      recordStageFailure(recorder, 'gate', error, gateDetails, reportError);
      throw error;
    }
  } catch (error) {
    primaryError = error;
  }

  let cleanupError;
  const recordCleanup = (details) => {
    try {
      recorder.recordCleanup(details);
    } catch (error) {
      if (primaryError || cleanupError) {
        emitDiagnostic(reportError, `Could not record pipeline cleanup: ${error.message}`);
      } else {
        cleanupError = error;
      }
    }
  };
  if (args.keepEmulator) {
    recordCleanup({ outcome: 'kept', reason: '--keep-emulator' });
  } else {
    step('Stopping emulator');
    try {
      const cleanup = stopEmulatorImpl(env);
      recordCleanup({ outcome: cleanup?.stopped ? 'stopped' : 'not-running' });
    } catch (error) {
      cleanupError = error;
      const reason = String(error?.message ?? error);
      recordCleanup({ outcome: 'failed', reason });
      emitDiagnostic(reportError, `Emulator cleanup failed: ${reason}`);
    }
  }

  let terminalError = primaryError ?? cleanupError;
  try {
    recorder.write(terminalError ? 'failed' : 'passed');
  } catch (error) {
    if (terminalError) {
      emitDiagnostic(reportError, `Could not terminalize pipeline evidence: ${error.message}`);
    } else {
      terminalError = error;
    }
  }
  if (terminalError) {
    throw terminalError;
  }
  print('\n✓ End-to-end pipeline succeeded.');
  return { pipelinePath: outputPath };
}

async function runCli() {
  const [command, ...rest] = process.argv.slice(2);
  const { env } = resolveEnv();
  const args = parseArgs(rest);

  switch (command) {
    case 'up':
      await up(env);
      console.log('\n✓ Emulator up and APK installed. Run `npm run mobile:e2e -- --spec <spec>` to generate.');
      break;
    case 'e2e':
      await e2e(env, args);
      break;
    case 'test':
      await test(env, args);
      break;
    default:
      console.log('Usage: node scripts/orchestrate.mjs <up|e2e|test> [--spec specs/<flow>.md] [--test flows/<flow>.yaml] [--brain auto|claude|codex] [--keep-emulator]');
      process.exit(1);
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli().catch((error) => {
    console.error(`\n✗ ${error.message}`);
    process.exit(1);
  });
}
