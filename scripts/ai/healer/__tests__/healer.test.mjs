import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { parseApplyArgs } from '../apply-heal-proposal.mjs';
import { parseHealArgs } from '../heal-flow.mjs';
import { parseSubmitArgs } from '../submit-heal-candidate.mjs';
import {
  createHealArtifactStore,
  createHealRunStore,
  createRunId,
  sha256Hex
} from '../lib/heal-run-store.mjs';
import {
  validateHierarchyArtifact,
  verifyHealCandidate
} from '../lib/heal-flow-policy.mjs';
import {
  applyMobileHealProposal,
  createMobileHealProposal,
  submitMobileHealAgentCandidate
} from '../lib/mobile-healer.mjs';
import { classifyMaestroFailure, createMobileHealVerification } from '../lib/mobile-heal-verification.mjs';
import { specSha256 } from '../../lib/spec-parser.mjs';

const temporaryDirectories = [];

function findRepositoryRoot(startDirectory) {
  let current = path.resolve(startDirectory);
  while (current !== path.dirname(current)) {
    if (fs.existsSync(path.join(current, 'package.json'))) return current;
    current = path.dirname(current);
  }
  throw new Error('Repository root containing package.json was not found.');
}

test('healer-owned code and tests live under one feature directory', () => {
  const repositoryRoot = findRepositoryRoot(path.dirname(fileURLToPath(import.meta.url)));
  const expectedPaths = [
    'scripts/ai/healer/heal-flow.mjs',
    'scripts/ai/healer/submit-heal-candidate.mjs',
    'scripts/ai/healer/apply-heal-proposal.mjs',
    'scripts/ai/healer/lib/mobile-healer.mjs',
    'scripts/ai/healer/lib/mobile-heal-verification.mjs',
    'scripts/ai/healer/lib/heal-flow-policy.mjs',
    'scripts/ai/healer/lib/heal-run-store.mjs',
    'scripts/ai/healer/__tests__/healer.test.mjs',
    'scripts/ai/healer/__tests__/runtime-target-verdict.test.mjs'
  ];
  const legacyPaths = [
    'scripts/ai/heal-flow.mjs',
    'scripts/ai/submit-heal-candidate.mjs',
    'scripts/ai/apply-heal-proposal.mjs',
    'scripts/ai/lib/mobile-healer.mjs',
    'scripts/ai/lib/mobile-heal-verification.mjs',
    'scripts/ai/lib/heal-flow-policy.mjs',
    'scripts/ai/lib/heal-run-store.mjs',
    'scripts/ai/__tests__/healer.test.mjs',
    'scripts/ai/__tests__/runtime-target-verdict.test.mjs'
  ];

  for (const relativePath of expectedPaths) {
    assert.equal(fs.existsSync(path.join(repositoryRoot, relativePath)), true, `${relativePath} must exist`);
  }
  for (const relativePath of legacyPaths) {
    assert.equal(fs.existsSync(path.join(repositoryRoot, relativePath)), false, `${relativePath} must not exist`);
  }

  const packageJson = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts['ai:test:heal'], 'node scripts/ai/healer/heal-flow.mjs');
  assert.equal(packageJson.scripts['ai:test:heal:submit'], 'node scripts/ai/healer/submit-heal-candidate.mjs');
  assert.equal(packageJson.scripts['ai:test:heal:apply'], 'node scripts/ai/healer/apply-heal-proposal.mjs');
});

afterEach(() => {
  while (temporaryDirectories.length) fs.rmSync(temporaryDirectories.pop(), { recursive: true, force: true });
});

function temporaryRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-healer-test-'));
  temporaryDirectories.push(root);
  fs.mkdirSync(path.join(root, 'flows', 'regression'), { recursive: true });
  fs.mkdirSync(path.join(root, 'specs'), { recursive: true });
  return root;
}

const SPEC = `# Flow: Healer test

## Metadata

| Field | Value |
|---|---|
| Flow ID | healer-test |
| Spec Version | 1.0.0 |

## Acceptance Criteria

- AC-001: completing the action shows Done.
`;

function flow(specHash, selector = 'old_button') {
  return `appId: com.example.app
tags:
  - generated
---
# spec: specs/healer-test.md version:1.0.0 sha256:${specHash}
# AC-001: complete the action
- launchApp:
    clearState: true
- tapOn:
    id: "${selector}"
- assertVisible:
    text: "Done"
`;
}

function fixture() {
  const root = temporaryRoot();
  const specPath = path.join(root, 'specs', 'healer-test.md');
  fs.writeFileSync(specPath, SPEC);
  const specHash = specSha256(SPEC);
  const flowPath = path.join(root, 'flows', 'regression', 'healer-test.yaml');
  const original = flow(specHash);
  const candidate = flow(specHash, 'new_button');
  fs.writeFileSync(flowPath, original);
  const hierarchyDirectory = path.join(root, '.ai-runs', 'ui-discovery', 'test-run');
  fs.mkdirSync(hierarchyDirectory, { recursive: true });
  const hierarchy = {
    specPath: 'specs/healer-test.md',
    specSha256: specHash,
    source: 'maestro-hierarchy',
    selectorOwnership: 'framework',
    elements: [{ candidateSelectors: [{ maestro: 'id: "new_button"' }, { maestro: 'text: "Done"' }] }]
  };
  const hierarchyPath = path.join(hierarchyDirectory, 'selector-candidates.json');
  fs.writeFileSync(hierarchyPath, `${JSON.stringify(hierarchy)}\n`);
  return {
    root,
    specPath,
    flowPath,
    hierarchyPath,
    hierarchy,
    original,
    candidate,
    specHash
  };
}

function successfulVerification({ postGatePassed = true } = {}) {
  return {
    async verifyBaseline() {
      return {
        passed: false,
        stage: 'runtime-test',
        evidence: 'Element not found: old_button',
        checks: [{ kind: 'runtime', passed: false }]
      };
    },
    async verifyCandidate() {
      return { passed: true, stage: 'accepted', evidence: '', checks: [{ kind: 'runtime', passed: true }] };
    },
    async runPostGate() {
      return {
        passed: postGatePassed,
        stage: postGatePassed ? 'accepted' : 'runtime-test',
        evidence: postGatePassed ? '' : 'post gate failed',
        checks: [{ kind: 'runtime', passed: postGatePassed }]
      };
    }
  };
}

function provider(candidate) {
  return async () => ({ candidateSource: candidate, provider: 'fixture', model: 'fixture-v1', usage: null });
}

test('heal event stream is hash chained and artifact reads fail after tampering', () => {
  const root = temporaryRoot();
  const runId = createRunId();
  const store = createHealRunStore({ repoRoot: root, runId, create: true, now: () => '2026-08-04T00:00:00.000Z' });
  store.append('run.started', { kind: 'test' });
  store.append('run.closed', { status: 'done', reasonCodes: ['PASSED'] });
  assert.equal(store.loadVerified().state.status, 'done');

  const artifacts = createHealArtifactStore({ runDirectory: store.runDirectory });
  const reference = artifacts.write({ kind: 'candidate-source', mediaType: 'application/yaml', bytes: Buffer.from('abc') });
  fs.writeFileSync(path.join(store.runDirectory, reference.path), 'xyz');
  assert.throws(() => artifacts.read(reference), /integrity verification/);

  const lines = fs.readFileSync(store.eventsPath, 'utf8').trimEnd().split('\n');
  const event = JSON.parse(lines[1]);
  event.payload.status = 'tampered';
  lines[1] = JSON.stringify(event);
  fs.writeFileSync(store.eventsPath, `${lines.join('\n')}\n`);
  assert.throws(() => store.loadVerified(), /integrity verification/);
});

test('selector policy accepts one grounded action selector and rejects assertion or broad edits', () => {
  const fx = fixture();
  const hierarchy = validateHierarchyArtifact(fx.hierarchy, {
    specPath: 'specs/healer-test.md',
    specSha256: fx.specHash
  });
  const accepted = verifyHealCandidate({
    originalSource: fx.original,
    candidateSource: fx.candidate,
    classification: 'selector-drift',
    hierarchy
  });
  assert.equal(accepted.changedLine > 0, true);
  assert.deepEqual(accepted.candidateSelector, { key: 'id', value: 'new_button' });

  const assertionChanged = fx.original.replace('text: "Done"', 'text: "Something else"');
  assert.throws(() => verifyHealCandidate({
    originalSource: fx.original,
    candidateSource: assertionChanged,
    classification: 'selector-drift',
    hierarchy
  }), /ASSERTION_CHANGE_FORBIDDEN/);

  const broad = fx.candidate.replace('clearState: true', 'clearState: false');
  assert.throws(() => verifyHealCandidate({
    originalSource: fx.original,
    candidateSource: broad,
    classification: 'selector-drift',
    hierarchy
  }), /CHANGESET_TOO_BROAD/);
});

test('synchronization policy allows one bounded grounded extendedWaitUntil insertion', () => {
  const fx = fixture();
  const hierarchy = validateHierarchyArtifact(fx.hierarchy, {
    specPath: 'specs/healer-test.md',
    specSha256: fx.specHash
  });
  const inserted = fx.original.replace('- tapOn:\n', '- extendedWaitUntil:\n    visible:\n      id: "new_button"\n    timeout: 5000\n- tapOn:\n');
  const accepted = verifyHealCandidate({
    originalSource: fx.original,
    candidateSource: inserted,
    classification: 'synchronization',
    hierarchy
  });
  assert.equal(accepted.timeoutMs, 5000);

  const unbounded = inserted.replace('timeout: 5000', 'timeout: 60000');
  assert.throws(() => verifyHealCandidate({
    originalSource: fx.original,
    candidateSource: unbounded,
    classification: 'synchronization',
    hierarchy
  }), /between 1000 and 10000/);
});

test('proposal is immutable until apply, apply is verified and idempotent', async () => {
  const fx = fixture();
  const verification = successfulVerification();
  const proposal = await createMobileHealProposal({
    targetPath: 'flows/regression/healer-test.yaml',
    specPath: 'specs/healer-test.md',
    hierarchyPath: path.relative(fx.root, fx.hierarchyPath),
    repoRoot: fx.root,
    env: {},
    verification,
    provider: provider(fx.candidate)
  });
  assert.equal(proposal.status, 'proposal-ready');
  assert.equal(fs.readFileSync(fx.flowPath, 'utf8'), fx.original);
  assert.equal(fs.existsSync(proposal.diffPath), true);

  const applied = await applyMobileHealProposal({
    runId: proposal.runId,
    repoRoot: fx.root,
    env: {},
    verification
  });
  assert.equal(applied.status, 'applied');
  assert.equal(fs.readFileSync(fx.flowPath, 'utf8'), fx.candidate);

  const idempotent = await applyMobileHealProposal({
    runId: proposal.runId,
    repoRoot: fx.root,
    env: {},
    verification: {
      verifyCandidate: async () => { throw new Error('must not rerun'); },
      runPostGate: async () => { throw new Error('must not rerun'); }
    }
  });
  assert.equal(idempotent.status, 'applied');
});

test('failed post-apply gate rolls the target back to exact original bytes', async () => {
  const fx = fixture();
  const proposalVerification = successfulVerification();
  const proposal = await createMobileHealProposal({
    targetPath: 'flows/regression/healer-test.yaml',
    specPath: 'specs/healer-test.md',
    hierarchyPath: path.relative(fx.root, fx.hierarchyPath),
    repoRoot: fx.root,
    env: {},
    verification: proposalVerification,
    provider: provider(fx.candidate)
  });
  const result = await applyMobileHealProposal({
    runId: proposal.runId,
    repoRoot: fx.root,
    env: {},
    verification: successfulVerification({ postGatePassed: false })
  });
  assert.equal(result.status, 'rejected');
  assert.equal(fs.readFileSync(fx.flowPath, 'utf8'), fx.original);
});

test('apply does not overwrite a target changed after proposal creation', async () => {
  const fx = fixture();
  const verification = successfulVerification();
  const proposal = await createMobileHealProposal({
    targetPath: 'flows/regression/healer-test.yaml',
    specPath: 'specs/healer-test.md',
    hierarchyPath: path.relative(fx.root, fx.hierarchyPath),
    repoRoot: fx.root,
    env: {},
    verification,
    provider: provider(fx.candidate)
  });
  const userChange = fx.original.replace('clearState: true', 'clearState: false');
  fs.writeFileSync(fx.flowPath, userChange);
  const result = await applyMobileHealProposal({
    runId: proposal.runId,
    repoRoot: fx.root,
    env: {},
    verification
  });
  assert.equal(result.status, 'manual-resolution-required');
  assert.equal(fs.readFileSync(fx.flowPath, 'utf8'), userChange);
});

test('apply recovers when candidate bytes are already present after an interrupted replacement', async () => {
  const fx = fixture();
  const verification = successfulVerification();
  const proposal = await createMobileHealProposal({
    targetPath: 'flows/regression/healer-test.yaml',
    specPath: 'specs/healer-test.md',
    hierarchyPath: path.relative(fx.root, fx.hierarchyPath),
    repoRoot: fx.root,
    env: {},
    verification,
    provider: provider(fx.candidate)
  });
  fs.writeFileSync(fx.flowPath, fx.candidate);
  const result = await applyMobileHealProposal({
    runId: proposal.runId,
    repoRoot: fx.root,
    env: {},
    verification
  });
  assert.equal(result.status, 'applied');
  const state = createHealRunStore({ repoRoot: fx.root, runId: proposal.runId }).loadVerified().state;
  assert.equal(state.apply.status, 'verified');
  assert.equal(fs.readFileSync(fx.flowPath, 'utf8'), fx.candidate);
});

test('apply rejects spec drift without touching the target', async () => {
  const fx = fixture();
  const verification = successfulVerification();
  const proposal = await createMobileHealProposal({
    targetPath: 'flows/regression/healer-test.yaml',
    specPath: 'specs/healer-test.md',
    hierarchyPath: path.relative(fx.root, fx.hierarchyPath),
    repoRoot: fx.root,
    env: {},
    verification,
    provider: provider(fx.candidate)
  });
  fs.appendFileSync(fx.specPath, '\nContract changed.\n');
  await assert.rejects(() => applyMobileHealProposal({
    runId: proposal.runId,
    repoRoot: fx.root,
    env: {},
    verification
  }), /SOURCE_CONTRACT_CHANGED/);
  assert.equal(fs.readFileSync(fx.flowPath, 'utf8'), fx.original);
});

test('agent brain handoff uses a fixed candidate path and resumes verification by run ID', async () => {
  const fx = fixture();
  const verification = successfulVerification();
  const handoff = await createMobileHealProposal({
    targetPath: 'flows/regression/healer-test.yaml',
    specPath: 'specs/healer-test.md',
    hierarchyPath: path.relative(fx.root, fx.hierarchyPath),
    repoRoot: fx.root,
    env: { AI_BRAIN: 'agent' },
    verification
  });
  assert.equal(handoff.status, 'agent-action-required');
  assert.equal(path.basename(handoff.candidatePath), 'agent-candidate.yaml');
  assert.equal(fs.existsSync(handoff.handoffPath), true);
  assert.equal(fs.readFileSync(fx.flowPath, 'utf8'), fx.original);

  await assert.rejects(() => submitMobileHealAgentCandidate({
    runId: handoff.runId,
    repoRoot: fx.root,
    env: {},
    verification
  }), /AGENT_CANDIDATE_MISSING/);
  fs.writeFileSync(handoff.candidatePath, fx.candidate);
  const proposal = await submitMobileHealAgentCandidate({
    runId: handoff.runId,
    repoRoot: fx.root,
    env: {},
    verification
  });
  assert.equal(proposal.status, 'proposal-ready');
  assert.equal(fs.readFileSync(fx.flowPath, 'utf8'), fx.original);
});

test('already-green and missing-evidence paths do not invoke the provider or mutate target', async () => {
  const green = fixture();
  let providerCalls = 0;
  const greenResult = await createMobileHealProposal({
    targetPath: 'flows/regression/healer-test.yaml',
    specPath: 'specs/healer-test.md',
    repoRoot: green.root,
    env: {},
    verification: {
      async verifyBaseline() { return { passed: true, stage: 'accepted', evidence: '', checks: [] }; }
    },
    provider: async () => { providerCalls += 1; }
  });
  assert.equal(greenResult.status, 'already-green');
  assert.equal(providerCalls, 0);
  assert.equal(fs.readFileSync(green.flowPath, 'utf8'), green.original);

  const missing = fixture();
  const missingResult = await createMobileHealProposal({
    targetPath: 'flows/regression/healer-test.yaml',
    specPath: 'specs/healer-test.md',
    repoRoot: missing.root,
    env: {},
    verification: successfulVerification(),
    provider: async () => { providerCalls += 1; }
  });
  assert.equal(missingResult.status, 'manual-evidence-required');
  assert.equal(providerCalls, 0);
  assert.equal(fs.readFileSync(missing.flowPath, 'utf8'), missing.original);
});

test('failure triage and CLIs stay fail closed', () => {
  assert.equal(classifyMaestroFailure({ passed: false, stage: 'runtime-test', evidence: 'No matching element' }).classification, 'selector-drift');
  assert.equal(classifyMaestroFailure({ passed: false, stage: 'runtime-test', evidence: 'wait timed out' }).classification, 'synchronization');
  assert.equal(classifyMaestroFailure({ passed: false, stage: 'runtime-test', evidence: 'HTTP 401 unauthorized' }).repairable, false);
  assert.throws(() => parseHealArgs(['--apply']), /not accepted/);
  assert.throws(() => parseApplyArgs(['--flow', 'x']), /only by immutable run ID/);
  assert.throws(() => parseSubmitArgs(['--candidate', 'x']), /path is fixed/);
  assert.equal(parseApplyArgs(['--run', createRunId()]).runId.length, 36);
});

test('real mobile heal verification accepts a staged logical target but rejects nonzero Maestro exit', async () => {
  const directory = temporaryRoot();
  const specPath = path.join(directory, 'specs', 'real-verifier.md');
  const targetPath = path.join(directory, 'flows', 'regression', 'real-verifier.yaml');
  const stagedPath = path.join(directory, 'flows', 'regression', '.real-verifier.candidate.yaml');
  const spec = `# Flow: Real verifier\n\n## Metadata\n\n| Field | Value |\n| --- | --- |\n| Flow ID | REAL-1 |\n| Spec Version | 1.0.0 |\n| App Id | com.example.app |\n| Target Flow File | ${targetPath} |\n| Tags | generated |\n\n## Stability Requirements\n\n| Field | Value |\n| --- | --- |\n| Allowed Retries | 0 |\n\n## Acceptance Criteria\n- AC-001: Done is visible.\n\n## Data Cases as JSON\n\`\`\`json\n[{ "caseId": "DC-001", "expected": { "result": "Done", "salient": "Done" } }]\n\`\`\`\n`;
  fs.writeFileSync(specPath, spec);
  const headerPath = path.relative(process.cwd(), specPath);
  const source = `appId: com.example.app\ntags: [generated]\n---\n# spec: ${headerPath} version:1.0.0 sha256:${specSha256(spec)}\n# AC-001: final outcome\n- assertVisible:\n    text: "Done"\n`;
  fs.writeFileSync(stagedPath, source);

  const verifierFor = (status) => createMobileHealVerification({
    env: { GATE_FRESH_INSTALL: 'false' },
    repoRoot: directory,
    booted: () => true,
    execute: (_env, executedPath, { reportPath, runDir }) => {
      const physicalTarget = path.relative(directory, executedPath).split(path.sep).join('/');
      fs.writeFileSync(reportPath, `<testsuites><testsuite tests="1"><testcase name="candidate" file="${physicalTarget}" status="SUCCESS"/></testsuite></testsuites>`);
      return { status, debugDir: runDir };
    }
  });

  const context = {
    source,
    flowPath: stagedPath,
    expectedTargetPath: targetPath,
    specPath,
    repeatCount: 1
  };
  const failed = await verifierFor(7).verifyCandidate(context);
  assert.equal(failed.passed, false);
  assert.equal(failed.checks.at(-1).report.maestroExitCode, 7);

  const passed = await verifierFor(0).verifyCandidate(context);
  assert.equal(passed.passed, true);
});
