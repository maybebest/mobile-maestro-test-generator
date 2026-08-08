#!/usr/bin/env node
// Full quality gate for a generated Maestro flow. Staged + fail-closed, mirroring the
// web framework's generated-test-gate.mjs:
//   A. YAML/command lint            (structure)
//   B. static review                (drift header, tags, AC coverage, secrets, assertion)
//   C. real execution on emulator   (maestro test --format junit)
//   D. JUnit verdict                (>=1 genuine pass, 0 failure/error/skipped)
// The runner exit code and the JUnit report are independent required verdicts.

import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT, resolveEnv } from '../lib/env.mjs';
import { inspectExternalRunFlowDependencies, lintMaestroFlow, parseMaestroFlow } from './lib/maestro-yaml.mjs';
import { sanitizePipelineDiagnostic } from './lib/pipeline-recorder.mjs';
import { verifyMaestroJUnitReport } from './lib/strict-junit.mjs';
import { reviewFlow } from './review-generated-flow.mjs';
import { assertArtifactIdentity } from './lib/discovery-evidence.mjs';
import { parseFlowSpec, specSha256 } from './lib/spec-parser.mjs';
import { freshInstall, isBooted, resolveApkForAppId, runsDir, serialOf, sha256File } from '../device/device-lib.mjs';
import { runMaestroFlow } from '../device/run-flow.mjs';
import { assertCanonicalRegularFile } from './lib/canonical-artifact.mjs';
import { inspectSelectorProvenance } from './lib/selector-provenance.mjs';

const MAX_GATE_REASON_LENGTH = 500;

function boundedGateReason(error) {
  return formatRedactedGateDiagnostic(error, MAX_GATE_REASON_LENGTH);
}

export function formatRedactedGateDiagnostic(value, maxLength = 64 * 1024) {
  return sanitizePipelineDiagnostic(value, maxLength);
}

function gateDate(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError('Gate reporter clock returned an invalid date.');
  return date;
}

export function createGateReporter({ gateDir, testPath, now = () => new Date(), writeFile = writeFileSync }) {
  const summaryPath = path.join(gateDir, 'gate-summary.json');
  const startedAt = gateDate(now);
  let summary = {
    schemaVersion: 1,
    status: 'running',
    testPath,
    evidencePath: path.relative(REPO_ROOT, gateDir),
    summaryPath: path.relative(REPO_ROOT, summaryPath),
    startedAt: startedAt.toISOString(),
    completedAt: null,
    elapsedMs: null,
    reachedStages: [],
    counters: { reviewCount: 0, maestroRuns: 0 },
    maestroExitCode: null,
    junit: null,
    failureStage: null,
    reason: null
  };
  const commit = (candidate) => {
    writeFile(summaryPath, `${JSON.stringify(candidate, null, 2)}\n`);
    summary = candidate;
  };
  const withReachedStage = (candidate, stage) => {
    if (!candidate.reachedStages.includes(stage)) candidate.reachedStages.push(stage);
  };
  const complete = (candidate, status) => {
    const completedAt = gateDate(now);
    candidate.status = status;
    candidate.completedAt = completedAt.toISOString();
    candidate.elapsedMs = completedAt.getTime() - startedAt.getTime();
  };
  commit(summary);
  return Object.freeze({
    summaryPath,
    reach(stage, counters = {}) {
      const candidate = structuredClone(summary);
      withReachedStage(candidate, stage);
      for (const name of ['reviewCount', 'maestroRuns']) {
        const amount = counters[name];
        if (Number.isInteger(amount) && amount > 0) candidate.counters[name] += amount;
      }
      commit(candidate);
    },
    recordMaestroExitCode(exitCode) {
      if (!Number.isInteger(exitCode)) throw new TypeError('Maestro exit code must be an integer.');
      const candidate = structuredClone(summary);
      candidate.maestroExitCode = exitCode;
      commit(candidate);
    },
    fail(stage, error, junit = null) {
      const candidate = structuredClone(summary);
      withReachedStage(candidate, stage);
      complete(candidate, 'failed');
      candidate.failureStage = stage;
      candidate.reason = boundedGateReason(error);
      candidate.junit = junit ? { ...junit } : null;
      commit(candidate);
    },
    pass(junit) {
      const candidate = structuredClone(summary);
      complete(candidate, 'passed');
      candidate.junit = junit ? { ...junit } : null;
      commit(candidate);
    }
  });
}

class GateFailure extends Error {
  constructor(message) {
    super(message);
    this.name = 'GateFailure';
  }
}

export { verifyMaestroJUnitReport };

export function verifyMaestroGateResult(maestroExitCode, xml, target = {}) {
  const junit = verifyMaestroJUnitReport(xml, target);
  const processOk = maestroExitCode === 0;
  if (!processOk) {
    return {
      ok: false,
      maestroExitCode,
      junit,
      reason: `Maestro exited with code ${maestroExitCode}; a zero exit code and a passing JUnit report are both required.`
    };
  }
  return { ok: junit.ok, maestroExitCode, junit, reason: junit.reason };
}

export function repositoryRelativePhysicalPath(flowPath, { repoRoot = REPO_ROOT } = {}) {
  if (typeof flowPath !== 'string' || !flowPath.trim()) {
    throw new TypeError('Physical Maestro flow path must be a nonempty string.');
  }
  const root = path.resolve(repoRoot);
  const relative = path.relative(root, path.resolve(flowPath));
  if (!relative || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Physical Maestro flow must stay inside the repository: ${flowPath}`);
  }
  return relative.split(path.sep).join('/');
}

export function verifyPhysicalMaestroGateResult(maestroExitCode, xml, flowPath, options = {}) {
  return verifyMaestroGateResult(maestroExitCode, xml, {
    targetPath: repositoryRelativePhysicalPath(flowPath, options)
  });
}

export function parseArgs(args) {
  const parsed = { spec: undefined, test: undefined, generationManifest: undefined };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--spec') { parsed.spec = args[++i]; continue; }
    if (args[i] === '--test' || args[i] === '--flow') { parsed.test = args[++i]; continue; }
    if (args[i] === '--generation-manifest') { parsed.generationManifest = args[++i]; continue; }
  }
  return parsed;
}

export function requiresGenerationManifest(env = process.env, args = {}) {
  return String(env.GATE_FRESH_INSTALL ?? 'true').toLowerCase() === 'false' || Boolean(args.generationManifest);
}

export function assertGatePreflight({
  args,
  env = process.env,
  repoRoot = REPO_ROOT,
  readFile = readFileSync,
  resolveApk = resolveApkForAppId,
  hashApk = sha256File
}) {
  if (!args || typeof args !== 'object') throw new Error('Gate arguments are missing.');
  const spec = assertCanonicalRegularFile({
    artifactPath: args.spec, repoRoot, requiredArea: 'specs', label: 'spec'
  });
  const flow = assertCanonicalRegularFile({
    artifactPath: args.test, repoRoot, requiredArea: 'flows', label: 'target'
  });
  let generationManifestPath = null;
  let generationBinding = null;
  if (requiresGenerationManifest(env, args)) {
    if (!args.generationManifest) {
      manifestFailure('--generation-manifest is required when GATE_FRESH_INSTALL=false.');
    }
    const generationManifest = assertCanonicalRegularFile({
      artifactPath: args.generationManifest, repoRoot, requiredArea: '.ai-runs', label: 'generation manifest'
    });
    generationManifestPath = generationManifest.path;
    generationBinding = assertGenerationManifestIntegrity({
      manifestPath: generationManifest.path,
      specPath: spec.path,
      flowPath: flow.path,
      env,
      repoRoot,
      readFile,
      resolveApk,
      hashApk
    });
  }
  return Object.freeze({
    specPath: spec.path,
    flowPath: flow.path,
    generationManifestPath,
    generationBinding
  });
}

export function formatRedactedReviewDiagnostics(issues) {
  const diagnostic = (Array.isArray(issues) ? issues : [])
    .map((issue) => `[${issue?.severity ?? 'unknown'}] ${issue?.message ?? ''}`)
    .join('\n');
  return formatRedactedGateDiagnostic(diagnostic);
}

function sha256Path(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

export function captureExecutionInputs({
  targetPath,
  dependencyPaths = [],
  repoRoot = REPO_ROOT,
  expectedTargetSha256,
  expectedDependencyDigests = []
}) {
  const canonicalInputRoot = realpathSync(path.resolve(repoRoot));
  const canonicalInputPath = (inputPath) => {
    const absolutePath = path.resolve(repoRoot, inputPath);
    try {
      return realpathSync(absolutePath);
    } catch {
      return absolutePath;
    }
  };
  const expected = new Map(expectedDependencyDigests.map((entry) => [canonicalInputPath(entry.path), entry]));
  const artifacts = [targetPath, ...dependencyPaths];
  const files = [];
  const seen = new Set();
  let canonicalRepoRoot;
  for (const [index, artifactPath] of artifacts.entries()) {
    const canonicalArtifactPath = canonicalInputPath(artifactPath);
    const expectedBinding = expected.get(canonicalArtifactPath);
    const requiredArea = index === 0 ? 'flows' : expectedBinding?.requiredArea ?? 'flows';
    if (!['flows', 'docs/ai-testing'].includes(requiredArea)) {
      throw new Error(`EXECUTION_INTEGRITY: unsupported verified input area ${requiredArea}.`);
    }
    const artifact = assertCanonicalRegularFile({
      artifactPath: canonicalArtifactPath,
      repoRoot: canonicalInputRoot,
      requiredArea,
      label: index === 0 ? 'execution target' : 'verified dependency/evidence'
    });
    canonicalRepoRoot ??= artifact.repoRoot;
    if (seen.has(artifact.path)) continue;
    seen.add(artifact.path);
    const sha256 = sha256Path(artifact.path);
    const requiredDigest = index === 0 ? expectedTargetSha256 : expected.get(artifact.path)?.sha256;
    if (requiredDigest && sha256 !== requiredDigest) {
      throw new Error(`EXECUTION_INTEGRITY: ${artifact.relativePath} changed after static verification.`);
    }
    files.push(Object.freeze({ path: artifact.path, relativePath: artifact.relativePath, requiredArea, sha256 }));
  }
  return Object.freeze({ repoRoot: canonicalRepoRoot ?? path.resolve(repoRoot), files: Object.freeze(files) });
}

export function assertExecutionInputsUnchanged(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.files) || snapshot.files.length === 0) {
    throw new Error('EXECUTION_INTEGRITY: verified input snapshot is missing.');
  }
  for (const expected of snapshot.files) {
    const artifact = assertCanonicalRegularFile({
      artifactPath: expected.relativePath,
      repoRoot: snapshot.repoRoot,
      requiredArea: expected.requiredArea,
      label: 'execution input'
    });
    if (artifact.path !== expected.path || sha256Path(artifact.path) !== expected.sha256) {
      throw new Error(`EXECUTION_INTEGRITY: ${expected.relativePath} changed after static verification.`);
    }
  }
  return snapshot;
}

export function executionDependencyPaths(flowText, flowPath, repoRoot = REPO_ROOT) {
  const flowRoot = path.join(repoRoot, 'flows');
  const graph = inspectExternalRunFlowDependencies(flowText, { flowPath, dependencyRoot: flowRoot });
  if (graph.issues.length) {
    throw new Error(`EXECUTION_INTEGRITY: ${graph.issues[0]}`);
  }
  const dependencies = graph.dependencies.map((dependency) => realpathSync(path.resolve(flowRoot, dependency)));
  for (const record of graph.runScripts) {
    if (record.target.error) {
      const rawValue = JSON.stringify(record.rawValue) ?? String(record.rawValue);
      throw new Error(
        `EXECUTION_INTEGRITY: runScript target ${rawValue} declared by ` +
        `${JSON.stringify(record.displayPath)} ${record.target.error}.`
      );
    }
    dependencies.push(record.target.canonicalPath);
  }
  return [...new Set(dependencies)];
}

function manifestFailure(message) {
  throw new Error(`GENERATION_MANIFEST: ${message}`);
}

function requiredSha(value, label) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value)) manifestFailure(`${label} must be a SHA-256 hex digest.`);
  return value.toLowerCase();
}

function digestFile(file, readFile = readFileSync) {
  return createHash('sha256').update(readFile(file)).digest('hex');
}

// Validates the immutable generation evidence before any lint/review/device work.
// `repoRoot` and IO seams keep this contract hermetic in unit tests.
export function assertGenerationManifestIntegrity({
  manifestPath: inputManifestPath,
  specPath,
  flowPath,
  env = process.env,
  repoRoot = REPO_ROOT,
  readFile = readFileSync,
  resolveApk = resolveApkForAppId,
  hashApk = sha256File
}) {
  const manifestArtifact = assertCanonicalRegularFile({
    artifactPath: inputManifestPath, repoRoot, requiredArea: '.ai-runs', label: 'generation manifest'
  });
  const specArtifact = assertCanonicalRegularFile({
    artifactPath: specPath, repoRoot, requiredArea: 'specs', label: 'spec'
  });
  const flowArtifact = assertCanonicalRegularFile({
    artifactPath: flowPath, repoRoot, requiredArea: 'flows', label: 'target'
  });
  let manifest;
  try {
    manifest = JSON.parse(readFile(manifestArtifact.path, 'utf8'));
  } catch (error) {
    manifestFailure(`could not read manifest ${manifestArtifact.relativePath}: ${error.message}`);
  }
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.schemaVersion !== 2) {
    manifestFailure('schemaVersion 2 object is required.');
  }
  const specContent = readFile(specArtifact.path, 'utf8');
  const spec = parseFlowSpec(specContent);
  const expectedSpecPath = specArtifact.relativePath;
  if (manifest.specPath !== expectedSpecPath) manifestFailure(`specPath mismatch (expected ${expectedSpecPath}).`);
  if (requiredSha(manifest.specSha256, 'specSha256') !== specSha256(specContent)) manifestFailure('specSha256 does not match current spec bytes.');
  if (manifest.specVersion !== String(spec.metadata['Spec Version'] ?? '')) manifestFailure('specVersion does not match current spec.');

  const expectedTargetPath = flowArtifact.relativePath;
  if (manifest.target !== expectedTargetPath) manifestFailure(`target mismatch (expected ${expectedTargetPath}).`);
  if (manifest.generation?.status !== 'passed') manifestFailure('generation status must be passed when reusing the pipeline install.');
  if (manifest.generation.targetPath !== expectedTargetPath) manifestFailure('generation targetPath does not match gate target.');
  if (requiredSha(manifest.generation.targetSha256, 'generation.targetSha256') !== digestFile(flowArtifact.path, readFile)) {
    manifestFailure('generation targetSha256 does not match current target bytes.');
  }

  let parsedFlow;
  try {
    parsedFlow = parseMaestroFlow(readFile(flowArtifact.path, 'utf8'));
  } catch (error) {
    manifestFailure(`target flow cannot be parsed for identity verification: ${error.message}`);
  }
  const flowAppId = String(parsedFlow.config?.appId ?? '').trim();
  if (!flowAppId || manifest.appId !== flowAppId) manifestFailure('appId does not match target flow config.');
  const declaredAppId = String(spec.metadata['App Id'] ?? '').trim();
  if (declaredAppId && declaredAppId.toLowerCase() !== 'auto' && manifest.appId !== declaredAppId) {
    manifestFailure('appId does not match spec App Id.');
  }
  const currentApk = path.resolve(resolveApk(env, manifest.appId));
  if (path.resolve(manifest.apkPath ?? '') !== currentApk) manifestFailure('apkPath does not match the resolved app APK.');
  if (requiredSha(manifest.apkSha256, 'apkSha256') !== hashApk(currentApk)) manifestFailure('apkSha256 does not match the resolved app APK.');
  if (typeof manifest.deviceSerial !== 'string' || !manifest.deviceSerial.trim()) manifestFailure('deviceSerial is missing.');
  if (manifest.deviceSerial !== serialOf(env)) manifestFailure(`deviceSerial mismatch (expected ${serialOf(env)}).`);

  const taskArtifact = assertCanonicalRegularFile({
    artifactPath: manifest.taskPath, repoRoot, requiredArea: '.ai-runs', label: 'generation task'
  });
  if (path.dirname(taskArtifact.path) !== path.dirname(manifestArtifact.path)) {
    manifestFailure('generation manifest must be adjacent to the exact generation task.');
  }
  if (requiredSha(manifest.taskSha256, 'taskSha256') !== digestFile(taskArtifact.path, readFile)) manifestFailure('taskSha256 does not match task bytes.');
  const uiArtifactFile = assertCanonicalRegularFile({
    artifactPath: manifest.uiArtifact, repoRoot, requiredArea: '.ai-runs', label: 'UI artifact'
  });
  if (requiredSha(manifest.uiArtifactSha256, 'uiArtifactSha256') !== digestFile(uiArtifactFile.path, readFile)) manifestFailure('uiArtifactSha256 does not match UI artifact bytes.');
  let uiArtifact;
  try {
    uiArtifact = JSON.parse(readFile(uiArtifactFile.path, 'utf8'));
    assertArtifactIdentity(uiArtifact, {
      specPath: expectedSpecPath,
      specSha256: manifest.specSha256,
      appId: manifest.appId,
      apkSha256: manifest.apkSha256,
      deviceSerial: manifest.deviceSerial
    });
  } catch (error) {
    manifestFailure(`bound UI artifact identity is invalid: ${error.message}`);
  }
  return {
    manifest,
    appId: manifest.appId,
    manifestPath: manifestArtifact.path,
    specPath: specArtifact.path,
    flowPath: flowArtifact.path,
    taskPath: taskArtifact.path,
    uiArtifact,
    uiArtifactPath: uiArtifactFile.path
  };
}

function fail(stage, message, gateDir, reporter, { summaryStage = stage, junit } = {}) {
  const diagnostic = boundedGateReason(message);
  reporter?.fail(summaryStage, new Error(diagnostic), junit);
  console.error(`\n✗ GATE FAILED at ${stage}: ${diagnostic}`);
  if (gateDir) {
    console.error(`Evidence: ${path.relative(REPO_ROOT, gateDir)}`);
  }
  throw new GateFailure(`${stage}: ${diagnostic}`);
}

function printHelp() {
  console.log(`Usage:
  node scripts/ai/generated-flow-gate.mjs --spec specs/<flow>.md --test flows/<type>/<flow>.yaml [--generation-manifest .ai-runs/<run>/manifest.json]

Runs lint -> review -> maestro execution -> JUnit verdict on the booted emulator.
Exits 1 on the first failing stage.`);
}

async function runCli() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }
  const args = parseArgs(process.argv.slice(2));
  if (!args.spec || !args.test) {
    console.error('Both --spec and --test are required.');
    printHelp();
    process.exit(1);
  }

  const { env } = resolveEnv();
  const gateDir = path.join(runsDir(), `gate-${Date.now()}-${path.basename(args.test, '.yaml')}`);
  mkdirSync(gateDir, { recursive: true });
  const reporter = createGateReporter({ gateDir, testPath: args.test });
  console.log(`Gate summary: ${path.relative(REPO_ROOT, reporter.summaryPath)}`);

  try {
    const requiresManifest = requiresGenerationManifest(env, args);
    if (requiresManifest) {
      reporter.reach('integrity');
    }
    let preflight;
    try {
      preflight = assertGatePreflight({ args, env });
    } catch (error) {
      fail('Stage 0 (integrity)', error.message, gateDir, reporter, { summaryStage: 'integrity' });
    }
    const generationBinding = preflight.generationBinding;
    const flowText = readFileSync(preflight.flowPath, 'utf8');
    if (requiresManifest) {
      console.log('Stage 0: generation/device integrity… ok');
    }

    // Stage A — lint.
    console.log('Stage A: YAML/command lint…');
    reporter.reach('lint');
    const lint = lintMaestroFlow(flowText, { flowPath: preflight.flowPath });
    if (lint.issues.length) {
      writeFileSync(path.join(gateDir, 'lint.txt'), formatRedactedGateDiagnostic(lint.issues.join('\n')));
      fail('Stage A (lint)', lint.issues[0], gateDir, reporter, { summaryStage: 'lint' });
    }
    console.log('  ok');

    // Seal the exact external dependency bytes accepted by lint before static
    // review starts. Standalone gates have no generation provenance, so delaying
    // their first dependency snapshot until after review would accept a swap in
    // the review-to-snapshot interval.
    let lintDependencyPaths;
    let lintVerifiedInputs;
    try {
      lintDependencyPaths = executionDependencyPaths(flowText, preflight.flowPath);
      lintVerifiedInputs = captureExecutionInputs({
        targetPath: preflight.flowPath,
        dependencyPaths: lintDependencyPaths,
        expectedTargetSha256: generationBinding?.manifest.generation.targetSha256
          ?? createHash('sha256').update(flowText).digest('hex')
      });
    } catch (error) {
      fail('Stage A (execution integrity)', error.message, gateDir, reporter, { summaryStage: 'integrity' });
    }

    // Stage B — static review.
    console.log('Stage B: static review…');
    reporter.reach('review', { reviewCount: 1 });
    let provenanceResult;
    if (generationBinding) {
      provenanceResult = inspectSelectorProvenance({
        flowText,
        flowPath: preflight.flowPath,
        specContent: readFileSync(preflight.specPath, 'utf8'),
        uiArtifact: generationBinding.uiArtifact,
        appId: generationBinding.manifest.appId
      });
    }
    const issues = [
      ...(provenanceResult?.errors ?? []).map((message) => ({ severity: 'error', message })),
      ...reviewFlow({
        specPath: preflight.specPath,
        flowPath: preflight.flowPath
      })
    ];
    const errors = issues.filter((i) => i.severity === 'error');
    if (issues.length) {
      writeFileSync(path.join(gateDir, 'review.txt'), formatRedactedReviewDiagnostics(issues));
    }
    if (errors.length) {
      for (const e of errors) {
        console.error(`  [ERROR] ${formatRedactedGateDiagnostic(e.message, 2_000)}`);
      }
      fail('Stage B (review)', `${errors.length} review error(s).`, gateDir, reporter, { summaryStage: 'review' });
    }
    console.log('  ok');

    let executionInputs;
    try {
      assertExecutionInputsUnchanged(lintVerifiedInputs);
      const provenanceBindings = [
        ...(provenanceResult?.dependencies ?? []),
        ...(provenanceResult?.evidenceBindings ?? [])
      ];
      executionInputs = captureExecutionInputs({
        targetPath: preflight.flowPath,
        dependencyPaths: [
          ...lintDependencyPaths,
          ...provenanceBindings.map((binding) => binding.path)
        ],
        expectedDependencyDigests: provenanceBindings,
        expectedTargetSha256: generationBinding?.manifest.generation.targetSha256
          ?? createHash('sha256').update(flowText).digest('hex')
      });
      // Close the small interval used to add provenance-only evidence files:
      // every lint-sealed execution file must still be the reviewed version.
      assertExecutionInputsUnchanged(lintVerifiedInputs);
      assertExecutionInputsUnchanged(executionInputs);
      // Archive only after integrity, lint, review, and secret checks accepted the
      // exact target bytes.  A second check catches mutation during archival.
      copyFileSync(preflight.flowPath, path.join(gateDir, path.basename(preflight.flowPath)));
      assertExecutionInputsUnchanged(executionInputs);
    } catch (error) {
      fail('Stage B (execution integrity)', error.message, gateDir, reporter, { summaryStage: 'integrity' });
    }

    // Stage C — execution.
    reporter.reach('execution');
    if (!isBooted(env, serialOf(env))) {
      fail('Stage C (execution)', `Emulator ${serialOf(env)} is not booted. Run \`npm run mobile:up\` first.`, gateDir, reporter, { summaryStage: 'execution' });
    }
    // Fresh install so no cached state from a previous run affects the flow
    // (disable with GATE_FRESH_INSTALL=false). The flow's launchApp clearState then
    // starts from a guaranteed-clean app.
    if (String(env.GATE_FRESH_INSTALL ?? 'true').toLowerCase() !== 'false') {
      // Install the APK that matches THIS flow's appId (multi-app suites), not a global one.
      const flowAppId = (flowText.match(/^\s*appId:\s*(\S+)/m) || [])[1];
      const apk = resolveApkForAppId(env, flowAppId);
      console.log(`Stage C: fresh APK install (clean state) — ${flowAppId ?? 'default'} <- ${path.basename(apk)}`);
      try {
        freshInstall(env, apk);
      } catch (error) {
        fail('Stage C (install)', error.message, gateDir, reporter, { summaryStage: 'install' });
      }
    } else {
      console.log('Stage C: reusing pipeline fresh install');
    }
    try {
      assertExecutionInputsUnchanged(executionInputs);
    } catch (error) {
      fail('Stage C (execution integrity)', error.message, gateDir, reporter, { summaryStage: 'integrity' });
    }
    console.log('Stage C: maestro execution…');
    const reportPath = path.join(gateDir, 'report.xml');
    reporter.reach('maestro', { maestroRuns: 1 });
    let status;
    try {
      ({ status } = runMaestroFlow(env, preflight.flowPath, { reportPath, runDir: gateDir }));
    } catch (error) {
      fail('Stage C (evidence)', error.message, gateDir, reporter, { summaryStage: 'evidence' });
    }
    reporter.recordMaestroExitCode(status);
    console.log(`  maestro exit code: ${status}`);
    try {
      // Trusted-user TOCTOU boundary: this seals the verified files after Maestro
      // returns and before the verdict. The lean gate does not snapshot a second
      // tree, so mutation after this check remains outside its protection.
      assertExecutionInputsUnchanged(executionInputs);
    } catch (error) {
      fail('Stage C (execution integrity)', error.message, gateDir, reporter, { summaryStage: 'integrity' });
    }

    // Stage D — parse JUnit even when Maestro exits nonzero; both verdicts are required.
    console.log('Stage D: JUnit verdict…');
    reporter.reach('junit');
    const xml = existsSync(reportPath) ? readFileSync(reportPath, 'utf8') : '';
    const gateResult = verifyPhysicalMaestroGateResult(status, xml, preflight.flowPath);
    const verdict = gateResult.junit;
    writeFileSync(path.join(gateDir, 'verdict.json'), `${JSON.stringify(gateResult, null, 2)}\n`);
    if (!verdict.ok) {
      fail('Stage D (verdict)', verdict.reason, gateDir, reporter, { summaryStage: 'junit', junit: verdict });
    }
    if (!gateResult.ok) {
      fail('Stage C (execution)', gateResult.reason, gateDir, reporter, { summaryStage: 'maestro', junit: verdict });
    }
    reporter.pass(verdict);

    console.log(`\n✓ GATE PASSED: ${verdict.reason}`);
    console.log(`Evidence: ${path.relative(REPO_ROOT, gateDir)}`);
  } catch (error) {
    if (!(error instanceof GateFailure)) {
      reporter.fail('internal', error);
      console.error(`Evidence: ${path.relative(REPO_ROOT, gateDir)}`);
    }
    throw error;
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli().catch((error) => {
    if (!(error instanceof GateFailure)) console.error(`Gate error: ${boundedGateReason(error)}`);
    process.exit(1);
  });
}
