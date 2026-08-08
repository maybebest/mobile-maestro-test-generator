import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  classifyInstalledStateQuery,
  freshInstall,
  resolveAppIdentity
} from '../../device/device-lib.mjs';
import {
  assertAdjacentGenerationManifest,
  assertCompleteDeviceIdentity,
  assertSuccessfulGateSummary,
  e2e,
  runNodeProcess,
  up
} from '../../orchestrate.mjs';
import { assertGenerationManifestIntegrity, requiresGenerationManifest } from '../generated-flow-gate.mjs';
import { validateSelectorProvenance } from '../lib/selector-provenance.mjs';
import { specSha256 } from '../lib/spec-parser.mjs';

function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

function emitChild(stdoutChunks, stderrChunks = []) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  queueMicrotask(() => {
    for (const chunk of stdoutChunks) child.stdout.emit('data', Buffer.from(chunk));
    for (const chunk of stderrChunks) child.stderr.emit('data', Buffer.from(chunk));
    child.emit('close', 0, null);
  });
  return child;
}

test('identity is resolved before boot, rejects a declared app/APK mismatch, and fresh install fails closed on uninstall', async () => {
  assert.throws(() => resolveAppIdentity({}, {
    declaredAppId: 'com.spec.app',
    resolveApk: () => path.join(process.cwd(), 'app.apk'),
    detectAppId: () => 'com.other.app',
    hashApk: () => 'a'.repeat(64),
    serial: 'emulator-5556'
  }), /APK_IDENTITY/);

  const calls = [];
  assert.throws(() => freshInstall({}, '/tmp/exact.apk', {
    appId: 'com.spec.app',
    isInstalled: () => true,
    uninstall: () => ({ ok: false, stderr: 'transport closed' }),
    install: () => { calls.push('install'); }
  }), /uninstall/i);
  assert.deepEqual(calls, []);

  const installCalls = [];
  assert.deepEqual(freshInstall({}, '/tmp/exact.apk', {
    appId: 'com.spec.app',
    isInstalled: () => true,
    uninstall: () => { installCalls.push('uninstall'); return { ok: true, stdout: 'Success\n' }; },
    install: () => { installCalls.push('install'); return { installed: true }; }
  }), { appId: 'com.spec.app', uninstalled: true, installed: true });
  assert.deepEqual(installCalls, ['uninstall', 'install']);
  assert.throws(() => freshInstall({}, '/tmp/exact.apk', {
    appId: 'com.spec.app',
    isInstalled: () => false,
    install: () => ({ installed: false })
  }), /did not prove a successful installation/i);

  const order = [];
  const identity = await up({}, { fresh: true, declaredAppId: 'com.spec.app' }, {
    resolveAppIdentity: () => {
      order.push('identity');
      return {
        appId: 'com.spec.app', apkPath: '/tmp/exact.apk', apkSha256: 'a'.repeat(64), deviceSerial: 'emulator-5556'
      };
    },
    startEmulator: async () => { order.push('boot'); return { reused: false, serial: 'emulator-5556' }; },
    freshInstall: (_env, apk, options) => {
      order.push(`install:${apk}`);
      assert.equal(options.appId, 'com.spec.app');
      return { appId: 'com.spec.app', uninstalled: false, installed: true };
    },
    detectLaunchActivity: () => undefined,
    persistAppId: () => undefined
  });
  assert.deepEqual(order, ['identity', 'boot', 'install:/tmp/exact.apk']);
  assert.deepEqual(identity, {
    appId: 'com.spec.app', apkPath: '/tmp/exact.apk', apkSha256: 'a'.repeat(64), deviceSerial: 'emulator-5556',
    fresh: true, boot: { reused: false, serial: 'emulator-5556' },
    install: {
      fresh: true,
      appId: 'com.spec.app',
      apkPath: '/tmp/exact.apk',
      result: { appId: 'com.spec.app', uninstalled: false, installed: true }
    }
  });
});

test('installed-state query is fail-closed and fresh install never continues after query failure', () => {
  assert.equal(classifyInstalledStateQuery({ ok: true, stdout: '', stderr: '' }, 'com.spec.app'), false);
  assert.equal(
    classifyInstalledStateQuery({ ok: true, stdout: 'package:/data/app/com.spec.app/base.apk\n', stderr: '' }, 'com.spec.app'),
    true
  );
  assert.throws(
    () => classifyInstalledStateQuery({ ok: false, stdout: '', stderr: 'transport closed' }, 'com.spec.app'),
    /installed-state query.*transport closed/i
  );
  assert.throws(
    () => classifyInstalledStateQuery({ ok: 1, stdout: '', stderr: '' }, 'com.spec.app'),
    /installed-state query/i
  );
  assert.throws(
    () => classifyInstalledStateQuery({ ok: true, stdout: 'unexpected success\n', stderr: '' }, 'com.spec.app'),
    /unexpected output/i
  );

  const calls = [];
  assert.throws(() => freshInstall({}, '/tmp/exact.apk', {
    appId: 'com.spec.app',
    isInstalled: () => { throw new Error('installed-state query failed: transport closed'); },
    uninstall: () => calls.push('uninstall'),
    install: () => calls.push('install')
  }), /installed-state query failed/);
  assert.deepEqual(calls, []);
});

test('generation manifest integrity rejects task, UI, target, app/APK/device, and failed-generation tampering before execution', (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'generation-integrity-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(path.join(root, 'specs'), { recursive: true });
  mkdirSync(path.join(root, 'flows'), { recursive: true });
  mkdirSync(path.join(root, '.ai-runs', 'run'), { recursive: true });
  const specPath = path.join(root, 'specs', 'example.md');
  const targetPath = path.join(root, 'flows', 'example.yaml');
  const taskPath = path.join(root, '.ai-runs', 'run', 'generation-task.md');
  const artifactPath = path.join(root, '.ai-runs', 'run', 'selector-candidates.json');
  const apkPath = path.join(root, 'app.apk');
  const spec = `# Flow: Integrity fixture\n\n## Metadata\n\n| Field | Value |\n| --- | --- |\n| Spec Version | 1.0.0 |\n| App Id | com.example.app |\n| Target Flow File | flows/example.yaml |\n`;
  const target = 'appId: com.example.app\n---\n- assertVisible: Welcome\n';
  const artifact = {
    specPath: 'specs/example.md', specSha256: specSha256(spec), appId: 'com.example.app', apkSha256: sha('apk'),
    deviceSerial: 'emulator-5556', elements: [{ candidateSelectors: [{ selector: { text: 'Welcome' } }] }]
  };
  writeFileSync(specPath, spec);
  writeFileSync(targetPath, target);
  writeFileSync(taskPath, 'generation task');
  writeFileSync(artifactPath, JSON.stringify(artifact));
  writeFileSync(apkPath, 'apk');
  const manifestPath = path.join(root, '.ai-runs', 'run', 'manifest.json');
  const manifest = {
    schemaVersion: 2, specPath: 'specs/example.md', specSha256: specSha256(spec), specVersion: '1.0.0',
    target: 'flows/example.yaml', appId: 'com.example.app', apkPath, apkSha256: sha('apk'), deviceSerial: 'emulator-5556',
    uiArtifact: '.ai-runs/run/selector-candidates.json', uiArtifactSha256: sha(JSON.stringify(artifact)),
    taskPath: '.ai-runs/run/generation-task.md', taskSha256: sha('generation task'),
    generation: { status: 'passed', targetPath: 'flows/example.yaml', targetSha256: sha(target) }
  };
  writeFileSync(manifestPath, JSON.stringify(manifest));
  const options = { manifestPath, specPath, flowPath: targetPath, repoRoot: root, env: { EMULATOR_SERIAL: 'emulator-5556' }, resolveApk: () => apkPath, hashApk: () => sha('apk') };
  assert.equal(assertGenerationManifestIntegrity(options).appId, 'com.example.app');

  for (const mutation of [
    (value) => ({ ...value, appId: 'com.other.app' }),
    (value) => ({ ...value, apkSha256: '0'.repeat(64) }),
    (value) => ({ ...value, deviceSerial: 'other-device' }),
    (value) => ({ ...value, taskSha256: '0'.repeat(64) }),
    (value) => ({ ...value, uiArtifactSha256: '0'.repeat(64) }),
    (value) => ({ ...value, generation: { ...value.generation, targetSha256: '0'.repeat(64) } }),
    (value) => ({ ...value, generation: { status: 'failed', targetSha256: null } })
  ]) {
    writeFileSync(manifestPath, JSON.stringify(mutation(manifest)));
    assert.throws(() => assertGenerationManifestIntegrity(options), /GENERATION_MANIFEST/);
  }
});

test('e2e rejects discovery/device identity drift before task creation and forwards one exact bound manifest to the reuse gate', async (t) => {
  const outputPath = path.join(mkdtempSync(path.join(os.tmpdir(), 'e2e-integrity-')), 'pipeline.json');
  t.after(() => rmSync(path.dirname(outputPath), { recursive: true, force: true }));
  const specPath = 'specs/integrity-fixture.md';
  const spec = `# Flow: E2E integrity\n\n## Metadata\n\n| Field | Value |\n| --- | --- |\n| App Id | com.example.app |\n| Spec Version | 1.0.0 |\n| Target Flow File | flows/example.yaml |\n`;
  const identity = {
    appId: 'com.example.app', apkPath: '/tmp/example.apk', apkSha256: 'a'.repeat(64), deviceSerial: 'emulator-5556',
    fresh: true,
    boot: { reused: false, serial: 'emulator-5556' },
    install: {
      fresh: true, appId: 'com.example.app', apkPath: '/tmp/example.apk',
      result: { appId: 'com.example.app', uninstalled: false, installed: true }
    }
  };
  const artifact = {
    specPath, specSha256: specSha256(spec), appId: identity.appId, apkSha256: identity.apkSha256,
    deviceSerial: identity.deviceSerial, attempts: 1, elements: []
  };
  let taskCalled = false;
  await assert.rejects(() => e2e({}, { spec: specPath, keepEmulator: true }, {
    existsSpec: () => true,
    createRunId: () => 'identity-drift',
    pipelineOutputPath: () => outputPath,
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot' });
      options.onProgress({ operation: 'install' });
      return identity;
    },
    readFile: (file) => String(file).endsWith('selector-candidates.json')
      ? JSON.stringify({ ...artifact, deviceSerial: 'wrong-device' })
      : spec,
    runNode: (script) => {
      if (script.endsWith('ui-discover.mjs')) return { status: 0, stdout: 'Artifact: .ai-runs/ui-discovery/run/selector-candidates.json\n' };
      if (script.endsWith('create-generation-task.mjs')) taskCalled = true;
      return { status: 0, stdout: '' };
    }
  }), /ARTIFACT_IDENTITY/);
  assert.equal(taskCalled, false);

  const calls = [];
  const successOutput = path.join(mkdtempSync(path.join(os.tmpdir(), 'e2e-integrity-success-')), 'pipeline.json');
  t.after(() => rmSync(path.dirname(successOutput), { recursive: true, force: true }));
  const gateSummary = {
    schemaVersion: 1,
    status: 'passed',
    testPath: 'flows/example.yaml',
    evidencePath: '.android-runs/gate',
    summaryPath: '.android-runs/gate/gate-summary.json',
    counters: { reviewCount: 1, maestroRuns: 1 },
    maestroExitCode: 0,
    junit: { ok: true, total: 1, passed: 1, failed: 0, errors: 0, skipped: 0 }
  };
  await e2e({}, { spec: specPath, keepEmulator: true }, {
    existsSpec: () => true,
    createRunId: () => 'identity-success',
    pipelineOutputPath: () => successOutput,
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot' });
      options.onProgress({ operation: 'install' });
      return identity;
    },
    readFile: (file) => {
      if (String(file).endsWith('selector-candidates.json')) return JSON.stringify(artifact);
      if (String(file).endsWith('gate-summary.json')) return JSON.stringify(gateSummary);
      return spec;
    },
    runNode: (script, args) => {
      calls.push({ script, args });
      if (script.endsWith('ui-discover.mjs')) return { status: 0, stdout: 'Artifact: .ai-runs/ui-discovery/run/selector-candidates.json\n' };
      if (script.endsWith('create-generation-task.mjs')) return { status: 0, stdout: 'Generation task: .ai-runs/run/generation-task.md\nGeneration manifest: .ai-runs/run/manifest.json\nTarget flow: flows/example.yaml\n' };
      if (script.endsWith('generated-flow-gate.mjs')) {
        return { status: 0, stdout: 'Gate summary: .android-runs/gate/gate-summary.json\nEvidence: .android-runs/gate\n' };
      }
      return { status: 0, stdout: '' };
    }
  });
  const taskCall = calls.find((call) => call.script.endsWith('create-generation-task.mjs'));
  assert.deepEqual(taskCall.args, [
    specPath, '--ui-artifact', '.ai-runs/ui-discovery/run/selector-candidates.json',
    '--app-id', identity.appId, '--apk-path', identity.apkPath, '--device-serial', identity.deviceSerial
  ]);
  const gateCall = calls.find((call) => call.script.endsWith('generated-flow-gate.mjs'));
  assert.deepEqual(gateCall.args, [
    '--spec', specPath, '--test', 'flows/example.yaml', '--generation-manifest', '.ai-runs/run/manifest.json'
  ]);
});

test('E2E identity, adjacent generation manifest, and successful gate summary are complete fail-closed contracts', () => {
  const completeIdentity = {
    appId: 'com.example.app',
    apkPath: '/tmp/example.apk',
    apkSha256: 'a'.repeat(64),
    deviceSerial: 'emulator-5556',
    fresh: true,
    boot: { reused: true, serial: 'emulator-5556' },
    install: {
      fresh: true,
      appId: 'com.example.app',
      apkPath: '/tmp/example.apk',
      result: { appId: 'com.example.app', uninstalled: true, installed: true }
    }
  };
  assert.deepEqual(assertCompleteDeviceIdentity(completeIdentity), completeIdentity);
  for (const field of ['appId', 'apkPath', 'apkSha256', 'deviceSerial', 'boot', 'install']) {
    assert.throws(() => assertCompleteDeviceIdentity({ ...completeIdentity, [field]: undefined }), /DEVICE_IDENTITY/);
  }
  for (const result of [
    { uninstalled: true, installed: true },
    { appId: 'com.example.app', installed: true },
    { appId: 'com.other.app', uninstalled: true, installed: true },
    { appId: 'com.example.app', uninstalled: true, installed: false }
  ]) {
    assert.throws(() => assertCompleteDeviceIdentity({
      ...completeIdentity,
      install: { ...completeIdentity.install, result }
    }), /DEVICE_IDENTITY/);
  }

  assert.equal(
    assertAdjacentGenerationManifest('.ai-runs/run/generation-task.md', '.ai-runs/run/manifest.json'),
    '.ai-runs/run/manifest.json'
  );
  assert.throws(
    () => assertAdjacentGenerationManifest('.ai-runs/run/generation-task.md', '.ai-runs/custom/manifest.json'),
    /adjacent/i
  );
  assert.throws(
    () => assertAdjacentGenerationManifest('.ai-runs/run/generation-task.md', undefined),
    /Generation manifest/i
  );

  const summary = {
    schemaVersion: 1,
    status: 'passed',
    testPath: 'flows/example.yaml',
    evidencePath: '.android-runs/gate-1',
    summaryPath: '.android-runs/gate-1/gate-summary.json',
    counters: { reviewCount: 1, maestroRuns: 1 },
    maestroExitCode: 0,
    junit: { ok: true, total: 1, passed: 1, failed: 0, errors: 0, skipped: 0 }
  };
  assert.equal(assertSuccessfulGateSummary({
    childResult: { status: 0 },
    summary,
    emittedSummaryPath: summary.summaryPath,
    emittedEvidencePath: summary.evidencePath,
    targetPath: summary.testPath
  }).status, 'passed');
  assert.throws(() => assertSuccessfulGateSummary({
    childResult: { status: 0 }, summary: null, emittedSummaryPath: undefined,
    emittedEvidencePath: summary.evidencePath, targetPath: summary.testPath
  }), /Gate summary/i);
  assert.throws(() => assertSuccessfulGateSummary({
    childResult: { status: 0 }, summary: { ...summary, status: 'failed' }, emittedSummaryPath: summary.summaryPath,
    emittedEvidencePath: summary.evidencePath, targetPath: summary.testPath
  }), /status.*passed/i);
  assert.throws(() => assertSuccessfulGateSummary({
    childResult: { status: 0 }, summary: { ...summary, junit: { ...summary.junit, ok: false } }, emittedSummaryPath: summary.summaryPath,
    emittedEvidencePath: summary.evidencePath, targetPath: summary.testPath
  }), /JUnit/i);
  for (const invalid of [
    { ...summary, schemaVersion: 2 },
    { ...summary, testPath: 'flows/other.yaml' },
    { ...summary, evidencePath: '.android-runs/other' },
    { ...summary, maestroExitCode: 1 },
    { ...summary, counters: { reviewCount: 2, maestroRuns: 1 } },
    { ...summary, junit: { ...summary.junit, total: 2, passed: 1 } }
  ]) {
    assert.throws(() => assertSuccessfulGateSummary({
      childResult: { status: 0 },
      summary: invalid,
      emittedSummaryPath: summary.summaryPath,
      emittedEvidencePath: summary.evidencePath,
      targetPath: summary.testPath
    }));
  }
});

test('E2E stops before generation when the task omits or redirects its emitted manifest', async (t) => {
  const specPath = 'specs/integrity-fixture.md';
  const spec = `# Flow: E2E manifest contract

## Metadata

| Field | Value |
| --- | --- |
| App Id | com.example.app |
| Spec Version | 1.0.0 |
| Target Flow File | flows/example.yaml |
`;
  const identity = {
    appId: 'com.example.app', apkPath: '/tmp/example.apk', apkSha256: 'a'.repeat(64), deviceSerial: 'emulator-5556',
    fresh: true,
    boot: { reused: false, serial: 'emulator-5556' },
    install: {
      fresh: true, appId: 'com.example.app', apkPath: '/tmp/example.apk',
      result: { appId: 'com.example.app', uninstalled: false, installed: true }
    }
  };
  const artifact = {
    specPath,
    specSha256: specSha256(spec),
    appId: identity.appId,
    apkSha256: identity.apkSha256,
    deviceSerial: identity.deviceSerial,
    attempts: 1,
    elements: []
  };
  const cases = [
    {
      name: 'missing',
      taskOutput: 'Generation task: .ai-runs/run/generation-task.md\nTarget flow: flows/example.yaml\n',
      expected: /Generation manifest evidence path/
    },
    {
      name: 'redirected',
      taskOutput: 'Generation task: .ai-runs/run/generation-task.md\nGeneration manifest: .ai-runs/other/manifest.json\nTarget flow: flows/example.yaml\n',
      expected: /adjacent/i
    }
  ];

  for (const scenario of cases) {
    const directory = mkdtempSync(path.join(os.tmpdir(), `e2e-manifest-${scenario.name}-`));
    t.after(() => rmSync(directory, { recursive: true, force: true }));
    let generationCalled = false;
    await assert.rejects(() => e2e({}, { spec: specPath, keepEmulator: true }, {
      existsSpec: () => true,
      createRunId: () => scenario.name,
      pipelineOutputPath: () => path.join(directory, 'pipeline.json'),
      up: async (_env, options) => {
        options.onProgress({ operation: 'boot' });
        options.onProgress({ operation: 'install' });
        return identity;
      },
      readFile: (file) => String(file).endsWith('selector-candidates.json') ? JSON.stringify(artifact) : spec,
      runNode: (script) => {
        if (script.endsWith('ui-discover.mjs')) {
          return { status: 0, stdout: 'Artifact: .ai-runs/ui-discovery/run/selector-candidates.json\n' };
        }
        if (script.endsWith('create-generation-task.mjs')) return { status: 0, stdout: scenario.taskOutput };
        if (script.endsWith('ai-generate.mjs')) generationCalled = true;
        return { status: 0, stdout: '' };
      }
    }), scenario.expected);
    assert.equal(generationCalled, false);
  }
});

test('selector provenance accepts bound live/spec/repository evidence but rejects invented semantic and coordinate selectors without treating input as a selector', () => {
  const artifact = {
    elements: [{ candidateSelectors: [{ selector: { id: 'continue_button' } }, { selector: { text: 'Continue' } }] }]
  };
  const spec = 'Selector Hints: text: "Welcome"\n# selector-policy:exception icon-only point 50%,94%';
  const grounded = `- tapOn:\n    id: continue_button\n- assertVisible:\n    text: Welcome\n- inputText: invented input that is not a selector\n`;
  assert.deepEqual(validateSelectorProvenance({ flowText: grounded, specContent: spec, uiArtifact: artifact, appId: 'com.example.app' }), []);

  const invented = `- tapOn:\n    text: Imaginary control\n# selector-policy:exception documented nowhere\n- tapOn:\n    point: "12%,34%"\n`;
  const errors = validateSelectorProvenance({ flowText: invented, specContent: spec, uiArtifact: artifact, appId: 'com.example.app' });
  assert.ok(errors.some((error) => /Imaginary control/.test(error)));
  assert.ok(errors.some((error) => /12%,34%/.test(error)));

  const repositoryGrounded = `# selector-policy:exception PsychicBook landing arrow is icon-only\n- tapOn:\n    point: "50%,94%"\n`;
  assert.deepEqual(validateSelectorProvenance({ flowText: repositoryGrounded, specContent: '', uiArtifact: { elements: [] }, appId: 'net.psychicbook.app' }), []);
});

test('child capture streams live output while bounding UTF-8 retention to head and tail evidence', async () => {
  const streamed = [];
  const result = await runNodeProcess('scripts/fake.mjs', [], {
    spawnImpl: () => emitChild([
      'Gate summary: .android-runs/gate/gate-summary.json\n',
      'x'.repeat(20_000),
      'Evidence: .android-runs/gate\n'
    ]),
    stdout: { write: (chunk) => streamed.push(String(chunk)) },
    stderr: { write: () => undefined },
    maxCaptureBytes: 256
  });
  assert.ok(Buffer.byteLength(result.stdout, 'utf8') <= 256);
  assert.match(result.stdout, /Gate summary:/);
  assert.match(result.stdout, /Evidence:/);
  assert.equal(streamed.length, 3);
});

test('child capture bounds multibyte spawn errors and honors destination backpressure', async () => {
  const multibyte = await runNodeProcess('scripts/fake.mjs', [], {
    spawnImpl: () => emitChild(['Gate summary: start\n', '🙂'.repeat(200), 'Evidence: end\n']),
    stdout: { write: () => true },
    stderr: { write: () => true },
    maxCaptureBytes: 160
  });
  assert.ok(Buffer.byteLength(multibyte.stdout, 'utf8') <= 160);
  assert.doesNotMatch(multibyte.stdout, /�/);
  assert.match(multibyte.stdout, /Gate summary:/);
  assert.match(multibyte.stdout, /Evidence:/);

  const spawnError = new EventEmitter();
  spawnError.stdout = new EventEmitter();
  spawnError.stderr = new EventEmitter();
  const spawnFailure = runNodeProcess('scripts/fake.mjs', [], {
    spawnImpl: () => {
      queueMicrotask(() => {
        spawnError.stderr.emit('data', Buffer.from(`stderr-head\n${'x'.repeat(500)}`));
        spawnError.emit('error', new Error(`spawn-error-tail-${'🙂'.repeat(5)}`));
      });
      return spawnError;
    },
    stdout: { write: () => true },
    stderr: { write: () => true },
    maxCaptureBytes: 160
  });
  const failed = await spawnFailure;
  assert.equal(failed.status, 1);
  assert.ok(Buffer.byteLength(failed.stderr, 'utf8') <= 160);
  assert.doesNotMatch(failed.stderr, /�/);
  assert.match(failed.stderr, /spawn-error-tail/);

  const source = new EventEmitter();
  source.pauseCount = 0;
  source.resumeCount = 0;
  source.pause = () => { source.pauseCount += 1; };
  source.resume = () => { source.resumeCount += 1; };
  const child = new EventEmitter();
  child.stdout = source;
  child.stderr = new EventEmitter();
  const destination = new EventEmitter();
  destination.write = () => {
    queueMicrotask(() => destination.emit('drain'));
    return false;
  };
  const backpressured = runNodeProcess('scripts/fake.mjs', [], {
    spawnImpl: () => {
      queueMicrotask(() => {
        source.emit('data', Buffer.from('flow output'));
        child.emit('close', 0, null);
      });
      return child;
    },
    stdout: destination,
    stderr: { write: () => true }
  });
  await backpressured;
  assert.equal(source.pauseCount, 1);
  assert.equal(source.resumeCount, 1);
});

test('standalone fresh-install gates remain manifest-optional while pipeline reuse requires the bound manifest', () => {
  assert.equal(requiresGenerationManifest({}), false);
  assert.equal(requiresGenerationManifest({ GATE_FRESH_INSTALL: 'true' }), false);
  assert.equal(requiresGenerationManifest({ GATE_FRESH_INSTALL: 'false' }), true);
  assert.equal(requiresGenerationManifest({}, { generationManifest: '.ai-runs/run/manifest.json' }), true);
});
