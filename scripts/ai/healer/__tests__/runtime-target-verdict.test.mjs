import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import * as gate from '../../generated-flow-gate.mjs';
import { createMobileHealVerification } from '../lib/mobile-heal-verification.mjs';
import { specSha256 } from '../../lib/spec-parser.mjs';

function junit(file) {
  return `<testsuites><testsuite tests="1"><testcase name="flow" file="${file}" status="SUCCESS"/></testsuite></testsuites>`;
}

function slashRelative(root, filePath) {
  return path.relative(root, path.resolve(filePath)).split(path.sep).join('/');
}

function verifierFixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-target-verdict-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const specPath = path.join(root, 'specs', 'logical.md');
  const logicalTarget = 'flows/regression/logical.yaml';
  const targetPath = path.join(root, logicalTarget);
  const candidatePath = path.join(root, 'flows', 'regression', '.logical.yaml.candidate.yaml');
  fs.mkdirSync(path.dirname(specPath), { recursive: true });
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const spec = `# Flow: Runtime target fixture

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | RUNTIME-TARGET-001 |
| Spec Version | 1.0.0 |
| App Id | com.example.app |
| Target Flow File | ${logicalTarget} |
| Tags | generated |

## Stability Requirements

| Field | Value |
| --- | --- |
| Allowed Retries | 0 |

## Acceptance Criteria
- AC-001: Done is visible.

## Data Cases as JSON
\`\`\`json
[]
\`\`\`
`;
  fs.writeFileSync(specPath, spec);
  const headerPath = slashRelative(process.cwd(), specPath);
  const source = `appId: com.example.app
tags: [generated]
---
# spec: ${headerPath} version:1.0.0 sha256:${specSha256(spec)}
# AC-001: final outcome
- assertVisible:
    text: "Done"
`;
  fs.writeFileSync(candidatePath, source);
  fs.writeFileSync(targetPath, source);
  return { root, specPath, logicalTarget, targetPath, candidatePath, source };
}

function verifierFor({ root, reportFile }) {
  return createMobileHealVerification({
    env: { GATE_FRESH_INSTALL: 'false' },
    repoRoot: root,
    booted: () => true,
    execute: (_env, _executedPath, { reportPath, runDir }) => {
      fs.writeFileSync(reportPath, junit(reportFile));
      return { status: 0, debugDir: runDir };
    }
  });
}

test('production runtime verdict rejects a same-basename report from another directory', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'production-target-verdict-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flowPath = path.join(root, 'flows', 'regression', 'same.yaml');
  const wrongFile = 'flows/smoke/same.yaml';

  assert.equal(typeof gate.verifyPhysicalMaestroGateResult, 'function');
  if (typeof gate.verifyPhysicalMaestroGateResult !== 'function') return;
  const result = gate.verifyPhysicalMaestroGateResult(0, junit(wrongFile), flowPath, { repoRoot: root });
  assert.equal(result.ok, false);
  assert.match(result.junit.reason, /did not match target path/i);
});

test('mobile healer candidate uses its physical path while retaining the logical spec target', async (t) => {
  const fixture = verifierFixture(t);
  const context = {
    source: fixture.source,
    flowPath: fixture.candidatePath,
    expectedTargetPath: fixture.logicalTarget,
    specPath: fixture.specPath,
    repeatCount: 1
  };
  const sameBasenameWrongDirectory = `flows/archive/${path.basename(fixture.candidatePath)}`;
  const rejected = await verifierFor({ root: fixture.root, reportFile: sameBasenameWrongDirectory }).verifyCandidate(context);
  assert.equal(rejected.passed, false);
  assert.equal(rejected.stage, 'runtime-test');
  assert.equal(rejected.checks[0].passed, true, 'logical-target static review must still accept the staged candidate');
  assert.match(rejected.checks.at(-1).report.verdict.reason, /did not match target path/i);

  const accepted = await verifierFor({
    root: fixture.root,
    reportFile: slashRelative(fixture.root, fixture.candidatePath)
  }).verifyCandidate(context);
  assert.equal(accepted.passed, true);
});

test('mobile healer baseline requires the exact published physical path', async (t) => {
  const fixture = verifierFixture(t);
  const result = await verifierFor({
    root: fixture.root,
    reportFile: `flows/archive/${path.basename(fixture.targetPath)}`
  }).verifyBaseline({
    source: fixture.source,
    flowPath: fixture.targetPath,
    expectedTargetPath: fixture.logicalTarget,
    specPath: fixture.specPath
  });
  assert.equal(result.passed, false);
  assert.equal(result.stage, 'runtime-test');
  assert.match(result.checks.at(-1).report.verdict.reason, /did not match target path/i);
});

test('mobile healer post-apply gate requires the exact published physical path', async (t) => {
  const fixture = verifierFixture(t);
  const context = {
    source: fixture.source,
    flowPath: fixture.targetPath,
    expectedTargetPath: fixture.logicalTarget,
    specPath: fixture.specPath,
    repeatCount: 1
  };
  const rejected = await verifierFor({
    root: fixture.root,
    reportFile: `flows/archive/${path.basename(fixture.targetPath)}`
  }).runPostGate(context);
  assert.equal(rejected.passed, false);
  assert.equal(rejected.stage, 'runtime-test');
  assert.match(rejected.checks.at(-1).report.verdict.reason, /did not match target path/i);

  const accepted = await verifierFor({
    root: fixture.root,
    reportFile: slashRelative(fixture.root, fixture.targetPath)
  }).runPostGate(context);
  assert.equal(accepted.passed, true);
});
