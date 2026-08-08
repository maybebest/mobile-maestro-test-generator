#!/usr/bin/env node
// Runs a CLI-only generation brain and writes its validated Maestro YAML output.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';

import { resolveEnv } from './lib/ai-client.mjs';
import { redactArtifactDiagnostic } from './lib/artifact-redactor.mjs';
import { runCliGeneration, selectCliGenerationBrain } from './lib/cli-generation-adapter.mjs';
import { isPlausibleMaestroYaml } from './lib/maestro-yaml.mjs';

const MAX_REASON_LENGTH = 500;

export class GenerationManifestError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'GenerationManifestError';
    this.code = code;
  }
}

function manifestFailure(code, message) {
  return new GenerationManifestError(code, message);
}

export function parseArgs(args) {
  const parsed = { task: undefined, spec: undefined, out: undefined, brain: undefined };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--out') { parsed.out = args[index + 1]; index += 1; continue; }
    if (arg === '--spec') { parsed.spec = args[index + 1]; index += 1; continue; }
    if (arg === '--brain') { parsed.brain = args[index + 1]; index += 1; continue; }
    if (arg.startsWith('--')) { throw new Error(`Unexpected argument: ${arg}`); }
    if (!parsed.task) { parsed.task = arg; continue; }
    throw new Error(`Unexpected argument: ${arg}`);
  }
  if ((args.includes('--out') && !parsed.out) || (args.includes('--spec') && !parsed.spec) || (args.includes('--brain') && !parsed.brain)) {
    throw new Error('Options --out, --spec, and --brain each require a value.');
  }
  return parsed;
}

function nowMilliseconds(now) {
  const value = now();
  const milliseconds = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(milliseconds)) {
    throw new TypeError('The generation clock must return a Date or finite millisecond timestamp.');
  }
  return milliseconds;
}

function nowIso(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('The generation clock must return a Date or finite millisecond timestamp.');
  }
  return date.toISOString();
}

function boundedReason(error, limit = MAX_REASON_LENGTH) {
  const primary = redactArtifactDiagnostic(error, limit);
  const cleanup = typeof error?.cleanupDiagnostic === 'string'
    ? redactArtifactDiagnostic(error.cleanupDiagnostic, 250)
    : null;
  return cleanup
    ? redactArtifactDiagnostic(`${primary} Cleanup diagnostic: ${cleanup}`, limit)
    : primary;
}

function minimalManifest({ promptPath, sourceKind, now }) {
  const absolutePromptPath = path.resolve(promptPath);
  return {
    sourceKind,
    [sourceKind === 'spec' ? 'specPath' : 'taskPath']: absolutePromptPath,
    createdAt: nowIso(now)
  };
}

function readManifest({ manifestPath, promptPath, sourceKind, now, recoverInvalid, fsImpl }) {
  const fallback = () => minimalManifest({ promptPath, sourceKind, now });
  if (!fsImpl.existsSync(manifestPath)) {
    return fallback();
  }

  let content;
  try {
    content = fsImpl.readFileSync(manifestPath, 'utf8');
  } catch (error) {
    throw manifestFailure('GENERATION_MANIFEST_READ_FAILED', `Could not read the adjacent manifest: ${boundedReason(error, 250)}.`);
  }

  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch {
    if (recoverInvalid) {
      return {
        ...fallback(),
        manifestRecovery: {
          reason: 'Existing manifest contained invalid JSON.',
          recoveredAt: nowIso(now)
        }
      };
    }
    throw manifestFailure('GENERATION_MANIFEST_INVALID', 'Adjacent manifest contains invalid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    if (recoverInvalid) {
      return {
        ...fallback(),
        manifestRecovery: {
          reason: 'Existing manifest was not a JSON object.',
          recoveredAt: nowIso(now)
        }
      };
    }
    throw manifestFailure('GENERATION_MANIFEST_INVALID', 'Adjacent manifest must be a JSON object.');
  }
  return parsed;
}

function atomicWriteManifest(manifestPath, manifest, fsImpl) {
  const temporaryPath = path.join(
    path.dirname(manifestPath),
    `.${path.basename(manifestPath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  );
  let descriptor;
  let directoryDescriptor;
  try {
    descriptor = fsImpl.openSync(temporaryPath, 'wx', 0o600);
    fsImpl.writeFileSync(descriptor, `${JSON.stringify(manifest, null, 2)}\n`);
    fsImpl.fsyncSync(descriptor);
    fsImpl.closeSync(descriptor);
    descriptor = undefined;
    fsImpl.renameSync(temporaryPath, manifestPath);
    directoryDescriptor = fsImpl.openSync(path.dirname(manifestPath), 'r');
    fsImpl.fsyncSync(directoryDescriptor);
  } catch (error) {
    throw manifestFailure('GENERATION_MANIFEST_WRITE_FAILED', `Could not durably update the adjacent manifest: ${boundedReason(error, 250)}.`);
  } finally {
    if (descriptor !== undefined) {
      try { fsImpl.closeSync(descriptor); } catch { /* best-effort descriptor cleanup */ }
    }
    if (directoryDescriptor !== undefined) {
      try { fsImpl.closeSync(directoryDescriptor); } catch { /* best-effort descriptor cleanup */ }
    }
    try {
      if (fsImpl.existsSync(temporaryPath)) {
        fsImpl.unlinkSync(temporaryPath);
      }
    } catch {
      // The durable-write error is more useful than a secondary temp cleanup error.
    }
  }
}

// Every generation attempt owns durable adjacent evidence. Existing valid manifest
// fields are retained; an absent manifest gets the minimal source identity needed by
// direct task or --spec generation.
export function recordGenerationInManifest({
  promptPath,
  generation,
  sourceKind = 'task',
  recoverInvalid = false,
  now = () => new Date(),
  fsImpl = fs
}) {
  if (sourceKind !== 'task' && sourceKind !== 'spec') {
    throw new TypeError('sourceKind must be task or spec.');
  }
  const manifestPath = path.join(path.dirname(path.resolve(promptPath)), 'manifest.json');
  const manifest = readManifest({ manifestPath, promptPath, sourceKind, now, recoverInvalid, fsImpl });
  manifest.generation = {
    status: generation.status,
    adapter: generation.adapter ?? null,
    elapsedMs: generation.elapsedMs,
    outputBytes: generation.outputBytes ?? null,
    reason: generation.reason ?? null,
    targetPath: generation.targetPath ?? manifest.target ?? null,
    // A failed generation deliberately has no accepted target digest. This clears a
    // prior success rather than allowing an old target to be mistaken for this attempt.
    targetSha256: generation.status === 'passed' ? generation.targetSha256 ?? null : null,
    completedAt: generation.completedAt ?? nowIso(now)
  };
  atomicWriteManifest(manifestPath, manifest, fsImpl);
  return manifestPath;
}

function writeValidatedFlow(outPath, yaml) {
  const target = path.resolve(outPath);
  const targetDirectory = path.dirname(target);
  fs.mkdirSync(targetDirectory, { recursive: true });
  const temporaryPath = path.join(targetDirectory, `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let replaced = false;
  try {
    const descriptor = fs.openSync(temporaryPath, 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, yaml);
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.renameSync(temporaryPath, target);
    replaced = true;
  } finally {
    if (!replaced && fs.existsSync(temporaryPath)) {
      fs.unlinkSync(temporaryPath);
    }
  }
}

function targetPathForManifest(outPath) {
  const absolute = path.resolve(outPath);
  const relative = path.relative(process.cwd(), absolute).split(path.sep).join('/');
  return relative && !relative.startsWith('../') ? relative : absolute;
}

function sha256Text(content) {
  return createHash('sha256').update(content).digest('hex');
}

function adapterName(brain) {
  if (brain === 'claude' || brain === 'claude-cli') return 'claude';
  if (brain === 'codex' || brain === 'codex-cli') return 'codex';
  return null;
}

function combinedEvidenceFailure(primaryError, manifestError) {
  return manifestFailure(
    'GENERATION_MANIFEST_EVIDENCE_FAILED',
    `Primary failure: ${boundedReason(primaryError, 220)} Evidence failure: ${boundedReason(manifestError, 220)}`
  );
}

// Kept synchronous to match spawnSync and make the no-write-on-failure guarantee
// straightforward to test. The CLI adapter performs all provider-output validation.
export function generateFlow({
  promptPath,
  outPath,
  brain,
  sourceKind = 'task',
  env = process.env,
  runCliGenerationImpl = runCliGeneration,
  manifestFs = fs,
  now = () => new Date()
}) {
  const startedAt = nowMilliseconds(now);
  let result;
  try {
    const prompt = fs.readFileSync(promptPath, 'utf8');
    result = runCliGenerationImpl(prompt, { brain, env });
    if (!isPlausibleMaestroYaml(result?.yaml)) {
      throw new Error('CLI_GENERATION_IMPLAUSIBLE_YAML: CLI adapter returned yaml that is not a plausible Maestro flow.');
    }

    const yaml = result.yaml.endsWith('\n') ? result.yaml : `${result.yaml}\n`;
    recordGenerationInManifest({
      promptPath,
      sourceKind,
      fsImpl: manifestFs,
      now,
      generation: {
        status: 'passed',
        adapter: result.adapter,
        elapsedMs: result.elapsedMs,
        outputBytes: result.outputBytes,
        reason: null,
        targetPath: targetPathForManifest(outPath),
        targetSha256: sha256Text(yaml),
        completedAt: nowIso(now)
      }
    });
    // The target is the commit point. No target bytes are replaced until the passed
    // manifest is durable, and the atomic rename is the final fallible operation.
    writeValidatedFlow(outPath, yaml);
    return result;
  } catch (error) {
    const elapsedMs = Math.max(0, nowMilliseconds(now) - startedAt);
    try {
      recordGenerationInManifest({
        promptPath,
        sourceKind,
        recoverInvalid: true,
        fsImpl: manifestFs,
        now,
        generation: {
          status: 'failed',
          adapter: result?.adapter ?? adapterName(brain),
          elapsedMs,
          outputBytes: null,
          reason: boundedReason(error),
          targetPath: targetPathForManifest(outPath),
          completedAt: nowIso(now)
        }
      });
    } catch (manifestError) {
      throw combinedEvidenceFailure(error, manifestError);
    }
    throw error;
  }
}

function printHelp() {
  console.log(`Usage:
  node scripts/ai/ai-generate.mjs <generation-task.md> --out <target.yaml> [--brain auto|claude|codex]
  node scripts/ai/ai-generate.mjs --spec <spec.md> --out <target.yaml> [--brain auto|claude|codex]

Runs Claude or Codex CLI in an isolated directory and requires a structured JSON
result containing a complete Maestro YAML flow.`);
}

function failCliGeneration(promptPath, sourceKind, brain, error) {
  let reportedError = error;
  try {
    recordGenerationInManifest({
      promptPath,
      sourceKind,
      recoverInvalid: true,
      generation: {
        status: 'failed',
        adapter: brain ?? null,
        elapsedMs: 0,
        outputBytes: null,
        reason: boundedReason(error),
        targetPath: null,
        completedAt: new Date().toISOString()
      }
    });
  } catch (manifestError) {
    reportedError = combinedEvidenceFailure(error, manifestError);
  }
  console.error(`AI generation failed: ${boundedReason(reportedError)}`);
  console.error('No file was written.');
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
    process.exitCode = 1;
    return;
  }

  const promptPath = args.task ?? args.spec;
  if (!promptPath || !args.out) {
    printHelp();
    process.exitCode = 1;
    return;
  }
  if (!fs.existsSync(promptPath)) {
    console.error(`Input file does not exist: ${promptPath}`);
    process.exitCode = 1;
    return;
  }

  const resolved = resolveEnv();
  const sourceKind = args.spec ? 'spec' : 'task';
  const generationEnv = { ...resolved.env, AI_BRAIN: args.brain ?? resolved.env.AI_BRAIN };
  let brain;
  try {
    brain = selectCliGenerationBrain(generationEnv);
  } catch (error) {
    failCliGeneration(promptPath, sourceKind, null, error);
    process.exitCode = 1;
    return;
  }

  try {
    generateFlow({ promptPath, outPath: args.out, sourceKind, brain, env: generationEnv });
  } catch (error) {
    console.error(`AI generation failed: ${boundedReason(error)}`);
    console.error('No file was written.');
    process.exitCode = 1;
    return;
  }

  console.log(`Generated flow written via ${brain}: ${args.out}`);
  console.log('Next steps:');
  console.log('- Run `npm run ai:test:review` to review the generated flow against its spec.');
  console.log('- Run `npm run ai:test:gate` to run the full quality gate on the emulator.');
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli();
}
