#!/usr/bin/env node
// Builds a generation task (markdown prompt) + run manifest from a validated spec,
// embedding the UI-discovery evidence and the Maestro output contract. Mirrors the web
// framework's create-generation-task.mjs.

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT, resolveEnv } from '../lib/env.mjs';
import {
  TEST_TYPE_TO_DIR, parseFlowSpec, readSpecFile, resolveGenerationMode, specGenerationMode, specSha256
} from './lib/spec-parser.mjs';
import { assertArtifactIdentity } from './lib/discovery-evidence.mjs';
import { resolveAppIdentity, serialOf } from '../device/device-lib.mjs';

const MAX_REPOSITORY_EVIDENCE_CHARS = 20_000;

export function parseArgs(args) {
  const parsed = { spec: undefined, target: undefined, uiArtifact: undefined, mode: undefined, appId: undefined, apkPath: undefined, deviceSerial: undefined };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--target') { parsed.target = args[++i]; continue; }
    if (arg === '--ui-artifact') { parsed.uiArtifact = args[++i]; continue; }
    if (arg === '--mode') { parsed.mode = args[++i]; continue; }
    if (arg === '--app-id') { parsed.appId = args[++i]; continue; }
    if (arg === '--apk-path') { parsed.apkPath = args[++i]; continue; }
    if (arg === '--device-serial') { parsed.deviceSerial = args[++i]; continue; }
    if (arg.startsWith('--')) { throw new Error(`Unexpected argument: ${arg}`); }
    if (!parsed.spec) { parsed.spec = arg; continue; }
    throw new Error(`Unexpected argument: ${arg}`);
  }
  return parsed;
}

// Newest identity-bound UI-discovery artifact for the exact spec/app/APK context.
export function findLatestUiArtifact(specRelPath, sha, appId, apkSha256, { baseDir, deviceSerial } = {}) {
  const base = baseDir ?? path.join(REPO_ROOT, '.ai-runs', 'ui-discovery');
  if (!existsSync(base)) {
    return undefined;
  }
  const matches = [];
  for (const dir of readdirSync(base)) {
    const file = path.join(base, dir, 'selector-candidates.json');
    if (!existsSync(file)) {
      continue;
    }
    try {
      const artifact = JSON.parse(readFileSync(file, 'utf8'));
      assertArtifactIdentity(artifact, { specPath: specRelPath, specSha256: sha, appId, apkSha256, deviceSerial });
      matches.push({ file, mtime: dir });
    } catch {
      // Stale, legacy, identity-mismatched, and unreadable artifacts cannot be used.
    }
  }
  matches.sort((a, b) => (a.mtime < b.mtime ? 1 : -1));
  return matches[0]?.file;
}

export function readValidatedUiArtifact(uiArtifactPath, expectedIdentity) {
  if (!uiArtifactPath || !existsSync(uiArtifactPath)) {
    throw new Error(`ARTIFACT_IDENTITY: UI discovery artifact was not found: ${uiArtifactPath ?? '(none)'}.`);
  }
  let artifact;
  try {
    artifact = JSON.parse(readFileSync(uiArtifactPath, 'utf8'));
  } catch (error) {
    throw new Error(`ARTIFACT_IDENTITY: UI discovery artifact is not valid JSON: ${uiArtifactPath}. ${error.message}`);
  }
  return assertArtifactIdentity(artifact, expectedIdentity);
}

function renderEvidence(artifact) {
  if (!artifact) {
    return 'No UI discovery artifact found. Run `npm run ai:ui:discover -- --spec <spec>` first so selectors are grounded in the live app. Do NOT invent resource-ids or text.';
  }
  const lines = [
    `Captured ${artifact.appOwnedElementCount} app-owned selector-bearing elements via ${artifact.source} at ${artifact.capturedAt}.`,
    `Observed screen: ${artifact.observedScreen}; captures: ${artifact.attempts}; duration: ${artifact.durationMs}ms.`,
    'These are matching live selector sources. Prefer the highest-scored candidate per element; reviewed repository evidence and spec-declared reasoned exceptions remain allowed by the policy above.',
    '',
    '| Class | Best selector | Text | Clickable |',
    '| --- | --- | --- | --- |'
  ];
  for (const el of artifact.elements.slice(0, 60)) {
    const best = el.candidateSelectors[0]?.maestro ?? '';
    lines.push(`| ${(el.class || '').split('.').pop()} | \`${best}\` | ${el.text ? JSON.stringify(el.text) : ''} | ${el.clickable ? 'yes' : 'no'} |`);
  }
  return lines.join('\n');
}

function markdownSection(content, number) {
  const heading = new RegExp(`^## ${number}\\. .*?$`, 'm');
  const start = content.search(heading);
  if (start < 0) {
    return '';
  }
  const afterHeading = content.indexOf('\n', start);
  const next = content.slice(afterHeading + 1).search(/^## \d+\. /m);
  return content.slice(start, next < 0 ? content.length : afterHeading + 1 + next).trim();
}

function capRepositoryEvidence(parts) {
  let remaining = MAX_REPOSITORY_EVIDENCE_CHARS;
  const result = [];
  for (const part of parts) {
    if (!part || remaining <= 0) {
      continue;
    }
    const clipped = part.slice(0, remaining);
    result.push(clipped);
    remaining -= clipped.length;
  }
  return result.join('\n\n');
}

export function reviewedRepositoryEvidence(appId) {
  if (appId !== 'net.psychicbook.app') {
    return '';
  }
  const knowledgePath = path.join(REPO_ROOT, 'docs', 'ai-testing', 'app-knowledge.md');
  const parts = [
    '# Reviewed repository evidence (PsychicBook)',
    'This context is reviewed repository evidence, not live UI evidence. Live evidence remains authoritative for current selectors.',
    ...[2, 3, 5, 6].map((number) => markdownSection(readFileSync(knowledgePath, 'utf8'), number))
  ];
  const screensDir = path.join(REPO_ROOT, 'flows', '_screens');
  if (existsSync(screensDir)) {
    for (const name of readdirSync(screensDir).filter((entry) => /^pb-.*\.yaml$/.test(entry)).sort()) {
      parts.push(`### flows/_screens/${name}\n${readFileSync(path.join(screensDir, name), 'utf8').trim()}`);
    }
  }
  return capRepositoryEvidence(parts);
}

function modeInstructions(mode) {
  if (mode === 'suite') {
    return 'Suite mode: produce one flow file containing multiple focused flows is NOT supported by Maestro; instead generate a single primary flow covering all ACs in order, plus a clearly separated NEG section if negative cases exist. Every AC id and NEG id must be covered.';
  }
  return 'Single mode: one primary flow covering all ACs in order, ending in exactly one final assertion that proves the business outcome. Optionally include the highest-value NEG case as additional asserted steps.';
}

export function buildTask({ specPath, target, uiArtifact, mode, appId, apkSha256, deviceSerial }) {
  const content = readSpecFile(specPath);
  const parsed = parseFlowSpec(content);
  const sha = specSha256(content);
  const specVersion = parsed.metadata['Spec Version'] ?? '';
  const specRel = path.relative(REPO_ROOT, path.resolve(specPath));
  const acIds = parsed.acceptanceCriteria.join(' ');
  const tags = (parsed.metadata.Tags ?? '').split(/\s+/).filter(Boolean);
  const identity = { specPath: specRel, specSha256: sha, appId, apkSha256, deviceSerial };
  if (uiArtifact && !apkSha256) {
    throw new Error('ARTIFACT_IDENTITY: cannot validate UI discovery evidence without the current APK SHA-256.');
  }
  const artifact = uiArtifact ? readValidatedUiArtifact(uiArtifact, identity) : undefined;
  const repositoryEvidence = reviewedRepositoryEvidence(appId);

  const task = `# Generation Task: ${parsed.metadata['Flow ID'] ?? parsed.title}

## Target
- Spec path: \`${specRel}\`
- Target flow file: \`${target}\`
- Flow ID: \`${parsed.metadata['Flow ID'] ?? ''}\`
- Spec version: \`${specVersion}\`
- App Id: \`${appId}\`
- Generation mode: \`${mode}\`
- AC IDs to cover: \`${acIds}\`
- Spec hash: \`sha256:${sha}\` (behavioral sections only)
- APK hash: \`sha256:${apkSha256 ?? 'unavailable'}\`
- Device serial: \`${deviceSerial ?? 'unavailable'}\`

## Contract
The Markdown spec is the contract. The generated Maestro YAML flow is the implementation.
The gate is the acceptance check.

## Required Flow Style
- Start with the YAML config document, then \`---\`, then the command sequence:
  \`\`\`
  appId: ${appId}
  ---
  # spec: ${specRel} version:${specVersion} sha256:${sha}
  - launchApp${parsed.metadata['Launch State'] === 'fresh' ? ':\n      clearState: true' : ''}
  ...
  \`\`\`
- Put the drift header comment (\`# spec: ... sha256:...\`) as the first line after \`---\`, exactly as shown.
- Declare flow-level tags equal to the spec Tags: ${tags.map((t) => `\`${t}\``).join(', ') || '(none)'} (use a \`tags:\` key in the config document).
- Label each step group with its AC id in a \`# AC-00X:\` comment so coverage is auditable.
- ${modeInstructions(mode)}
- End with exactly ONE final \`assertVisible\` that proves the salient business outcome.

## Selector Policy
1. \`id: <resource-id>\` when a stable resource-id exists (highest preference).
2. \`text: <accessibility or visible text>\` only when no stable id exists.
3. Ground every selector in matching Live UI Discovery Evidence below, or in the reviewed repository evidence where it is explicitly applicable; do not invent ids/text.
4. \`index:\`, \`point:\`, and \`childOf:\` are permitted only for an exact, reasoned \`# selector-policy:exception <reason>\` declared in this spec. Do not use them otherwise.

## UI Discovery Evidence
${renderEvidence(artifact)}

${repositoryEvidence ? `## Reviewed Repository Evidence\n${repositoryEvidence}\n` : ''}

## Quality Gate Summary (your output must pass these)
- Valid Maestro YAML; config doc with \`appId\`; only documented commands.
- Drift header sha256 matches the spec.
- No secrets/credentials literals; no forbidden selectors.
- Every AC id appears in a step label; exactly one final assertion.

## Original Flow Spec
${content}
`;

  return { task, sha, specRel, specVersion };
}

function runDir(flowId) {
  const dir = path.join(REPO_ROOT, '.ai-runs', `${Date.now()}-${flowId}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function printHelp() {
  console.log(`Usage:
  node scripts/ai/create-generation-task.mjs <spec.md> [--target flows/<type>/<name>.yaml] [--ui-artifact <path>] [--mode single|suite] [--app-id <id> --apk-path <path> --device-serial <serial>]

Builds .ai-runs/<ts>-<flowId>/generation-task.md (+ manifest.json). Run the brain with:
  npm run ai:brain:generate -- <task.md> --out <target.yaml>`);
}

function runCli() {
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
  if (!args.spec || !existsSync(args.spec)) {
    console.error(`Spec not found: ${args.spec ?? '(none)'}`);
    process.exit(1);
  }

  const { env } = resolveEnv();
  const content = readSpecFile(args.spec);
  const parsed = parseFlowSpec(content);
  const flowId = parsed.metadata['Flow ID'] || path.basename(args.spec, '.md');
  const mode = resolveGenerationMode({ cliMode: args.mode, specMode: specGenerationMode(parsed.metadata) });

  const testType = (parsed.metadata['Test Type'] ?? 'regression').toLowerCase();
  const target = args.target
    ?? parsed.metadata['Target Flow File']
    ?? `${TEST_TYPE_TO_DIR[testType] ?? 'flows/regression/'}${path.basename(args.spec, '.md')}.yaml`;

  const identity = resolveAppIdentity(env, {
    declaredAppId: parsed.metadata['App Id'], appId: args.appId, apkPath: args.apkPath,
    serial: args.deviceSerial ?? serialOf(env)
  });
  const { appId, apkPath, apkSha256, deviceSerial } = identity;

  const specRel = path.relative(REPO_ROOT, path.resolve(args.spec));
  const sha = specSha256(content);
  const artifactIdentity = apkSha256 ? { specPath: specRel, specSha256: sha, appId, apkSha256, deviceSerial } : undefined;
  if (args.uiArtifact && !artifactIdentity) {
    throw new Error('ARTIFACT_IDENTITY: cannot validate an explicit UI artifact because the current app/APK identity is unavailable.');
  }
  const uiArtifact = args.uiArtifact
    ?? (artifactIdentity ? findLatestUiArtifact(specRel, sha, appId, apkSha256, { deviceSerial }) : undefined);

  const { task } = buildTask({ specPath: args.spec, target, uiArtifact, mode, appId, apkSha256, deviceSerial });

  const dir = runDir(flowId);
  const taskPath = path.join(dir, 'generation-task.md');
  writeFileSync(taskPath, task);
  const taskSha256 = createHash('sha256').update(task).digest('hex');
  const uiArtifactPath = uiArtifact ? path.relative(REPO_ROOT, uiArtifact) : null;
  const uiArtifactSha256 = uiArtifact ? createHash('sha256').update(readFileSync(uiArtifact)).digest('hex') : null;
  const manifestPath = path.join(dir, 'manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify({
    schemaVersion: 2,
    specPath: specRel, specSha256: sha, specVersion: parsed.metadata['Spec Version'] ?? '', flowId, target, mode,
    appId, apkPath: apkPath ?? null, apkSha256: apkSha256 ?? null, deviceSerial: deviceSerial ?? null,
    uiArtifact: uiArtifactPath, uiArtifactSha256,
    taskPath: path.relative(REPO_ROOT, taskPath), taskSha256,
    generation: { status: 'not-started', targetPath: target, targetSha256: null },
    createdAt: new Date().toISOString()
  }, null, 2)}\n`);

  console.log(`Generation task: ${path.relative(REPO_ROOT, taskPath)}`);
  console.log(`Generation manifest: ${path.relative(REPO_ROOT, manifestPath)}`);
  console.log(`Target flow: ${target}`);
  console.log(uiArtifact ? `UI evidence: ${path.relative(REPO_ROOT, uiArtifact)}` : 'UI evidence: NONE (run ai:ui:discover first for grounded selectors)');
  console.log('');
  console.log('Next: npm run ai:brain:generate -- ' + path.relative(REPO_ROOT, taskPath) + ' --out ' + target);
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli();
}
