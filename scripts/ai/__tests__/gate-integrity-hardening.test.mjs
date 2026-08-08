import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { assertCanonicalRegularFile } from '../lib/canonical-artifact.mjs';
import {
  assertExecutionInputsUnchanged,
  assertGatePreflight,
  captureExecutionInputs,
  executionDependencyPaths,
  formatRedactedGateDiagnostic,
  formatRedactedReviewDiagnostics
} from '../generated-flow-gate.mjs';

function fixtureRoot() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gate-integrity-hardening-'));
  mkdirSync(path.join(root, 'specs'), { recursive: true });
  mkdirSync(path.join(root, 'flows', '_screens'), { recursive: true });
  mkdirSync(path.join(root, 'docs', 'ai-testing'), { recursive: true });
  mkdirSync(path.join(root, '.ai-runs', 'run'), { recursive: true });
  return root;
}

test('canonical artifact boundary accepts required repo files and rejects symlink escape/non-files', () => {
  const root = fixtureRoot();
  const specPath = path.join(root, 'specs', 'example.md');
  writeFileSync(specPath, '# Flow: Example\n');
  const canonical = assertCanonicalRegularFile({
    artifactPath: 'specs/example.md', repoRoot: root, requiredArea: 'specs', label: 'spec'
  });
  assert.equal(canonical.path, realpathSync(specPath));
  assert.equal(canonical.relativePath, 'specs/example.md');

  const outside = path.join(path.dirname(root), `${path.basename(root)}-outside.yaml`);
  writeFileSync(outside, 'appId: escaped\n');
  symlinkSync(outside, path.join(root, 'flows', 'escaped.yaml'));
  assert.throws(() => assertCanonicalRegularFile({
    artifactPath: 'flows/escaped.yaml', repoRoot: root, requiredArea: 'flows', label: 'target'
  }), /canonical.*allowed|escapes/i);
  assert.throws(() => assertCanonicalRegularFile({
    artifactPath: 'flows/_screens', repoRoot: root, requiredArea: 'flows', label: 'target'
  }), /regular file/i);
});

test('standalone fresh gate preflight accepts canonical spec/target without a generation manifest', () => {
  const root = fixtureRoot();
  writeFileSync(path.join(root, 'specs', 'example.md'), '# Flow: Example\n');
  writeFileSync(path.join(root, 'flows', 'example.yaml'), 'appId: example.app\n---\n- assertVisible: Welcome\n');

  const preflight = assertGatePreflight({
    args: { spec: 'specs/example.md', test: 'flows/example.yaml' },
    env: { GATE_FRESH_INSTALL: 'true' },
    repoRoot: root
  });
  assert.equal(preflight.specPath, realpathSync(path.join(root, 'specs', 'example.md')));
  assert.equal(preflight.flowPath, realpathSync(path.join(root, 'flows', 'example.yaml')));
  assert.equal(preflight.generationBinding, null);
  assert.equal(preflight.generationManifestPath, null);
});

test('review diagnostics are redacted before persistence', () => {
  const diagnostic = formatRedactedReviewDiagnostics([
    { severity: 'error', message: 'password="provider-password" user@example.com' }
  ]);
  assert.doesNotMatch(diagnostic, /provider-password|user@example\.com/);
  assert.match(diagnostic, /\[REDACTED\]|REDACTED_EMAIL/);

  const parserDiagnostic = formatRedactedGateDiagnostic(
    'YAML parse failed near password=provider-password for user@example.com'
  );
  assert.doesNotMatch(parserDiagnostic, /provider-password|user@example\.com/);
});

test('execution input seal rejects target, external dependency, and selector-authority mutation', () => {
  const root = fixtureRoot();
  const target = path.join(root, 'flows', 'example.yaml');
  const child = path.join(root, 'flows', '_screens', 'child.yaml');
  writeFileSync(target, 'appId: example.app\n---\n- runFlow: _screens/child.yaml\n');
  writeFileSync(child, 'appId: example.app\n---\n- assertVisible: Welcome\n');

  const targetSnapshot = captureExecutionInputs({
    targetPath: target, dependencyPaths: [child], repoRoot: root
  });
  assert.equal(assertExecutionInputsUnchanged(targetSnapshot).files.length, 2);
  writeFileSync(target, 'appId: example.app\n---\n- assertVisible: Changed\n');
  assert.throws(() => assertExecutionInputsUnchanged(targetSnapshot), /changed after static verification/i);

  writeFileSync(target, 'appId: example.app\n---\n- runFlow: _screens/child.yaml\n');
  const dependencySnapshot = captureExecutionInputs({
    targetPath: target, dependencyPaths: [child], repoRoot: root
  });
  writeFileSync(child, 'appId: example.app\n---\n- assertVisible: Mutated\n');
  assert.throws(() => assertExecutionInputsUnchanged(dependencySnapshot), /changed after static verification/i);

  const knowledge = path.join(root, 'docs', 'ai-testing', 'app-knowledge.md');
  writeFileSync(knowledge, 'Approved label "Welcome".\n');
  const knowledgeSnapshot = captureExecutionInputs({
    targetPath: target,
    dependencyPaths: [knowledge],
    expectedDependencyDigests: [{
      path: knowledge,
      requiredArea: 'docs/ai-testing',
      sha256: createHash('sha256').update('Approved label "Welcome".\n').digest('hex')
    }],
    repoRoot: root
  });
  assert.equal(assertExecutionInputsUnchanged(knowledgeSnapshot).files.length, 2);
  writeFileSync(knowledge, 'Approved label "Changed".\n');
  assert.throws(() => assertExecutionInputsUnchanged(knowledgeSnapshot), /changed after static verification/i);
});

test('execution dependencies include canonical deduplicated runScripts and reject invalid or mutated JS', (t) => {
  const root = fixtureRoot();
  const regression = path.join(root, 'flows', 'regression');
  const scripts = path.join(root, 'flows', '_scripts');
  mkdirSync(regression, { recursive: true });
  mkdirSync(scripts, { recursive: true });
  const target = path.join(regression, 'main.yaml');
  const child = path.join(root, 'flows', '_screens', 'child.yaml');
  const sharedScript = path.join(scripts, 'shared.js');
  writeFileSync(sharedScript, 'output.result = true;\n');
  writeFileSync(child, `appId: example.app
---
- runScript: ../_scripts/shared.js
`);
  const source = `appId: example.app
---
- runScript: ../_scripts/shared.js
- runFlow:
    commands:
      - runScript: ../_scripts/./shared.js
- runFlow: ../_screens/child.yaml
`;
  writeFileSync(target, source);

  const dependencies = executionDependencyPaths(source, target, root);
  assert.deepEqual(dependencies.sort(), [realpathSync(child), realpathSync(sharedScript)].sort());
  const snapshot = captureExecutionInputs({ targetPath: target, dependencyPaths: dependencies, repoRoot: root });
  writeFileSync(sharedScript, 'output.result = false;\n');
  assert.throws(() => assertExecutionInputsUnchanged(snapshot), /shared\.js changed after static verification/i);

  const outside = path.join(root, 'outside.js');
  writeFileSync(outside, 'output.result = true;\n');
  const link = path.join(scripts, 'link.js');
  try {
    symlinkSync(outside, link);
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('symlink creation is unavailable on this platform');
      return;
    }
    throw error;
  }
  const escaping = source.replaceAll('../_scripts/shared.js', '../_scripts/link.js')
    .replace('../_scripts/./shared.js', '../_scripts/link.js');
  writeFileSync(target, escaping);
  assert.throws(() => executionDependencyPaths(escaping, target, root), /runScript.*canonical target escapes/i);

  const missing = escaping.replaceAll('../_scripts/link.js', '../_scripts/missing.js');
  writeFileSync(target, missing);
  assert.throws(() => executionDependencyPaths(missing, target, root), /runScript.*does not resolve/i);
});

test('booking execution dependencies seal every business runScript', () => {
  const flowPath = path.resolve('flows/regression/pb-book-session.yaml');
  const dependencies = executionDependencyPaths(readFileSync(flowPath, 'utf8'), flowPath);
  const scriptNames = new Set(dependencies.filter((file) => file.endsWith('.js')).map((file) => path.basename(file)));

  assert.deepEqual([...scriptNames].sort(), [
    'add-balance.js',
    'assign-chat.js',
    'require-test-phone.js',
    'save-booked-time.js'
  ]);
});
