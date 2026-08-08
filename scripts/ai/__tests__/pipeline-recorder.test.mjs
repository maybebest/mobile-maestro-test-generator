// Hermetic contracts for e2e pipeline evidence and orchestration. No emulator.

import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';

import { createPipelineRecorder } from '../lib/pipeline-recorder.mjs';
import { e2e, parseArgs, runNodeProcess, up } from '../../orchestrate.mjs';

function completeDeviceIdentity() {
  return {
    appId: 'example.app',
    apkPath: '/tmp/example.apk',
    apkSha256: 'a'.repeat(64),
    deviceSerial: 'emulator-5554',
    fresh: true,
    boot: { reused: false, serial: 'emulator-5554' },
    install: {
      fresh: true,
      appId: 'example.app',
      apkPath: '/tmp/example.apk',
      result: { appId: 'example.app', uninstalled: false, installed: true }
    }
  };
}

function passingGateSummary(targetPath, evidencePath) {
  return {
    schemaVersion: 1,
    status: 'passed',
    testPath: targetPath,
    evidencePath,
    summaryPath: `${evidencePath}/gate-summary.json`,
    counters: { reviewCount: 1, maestroRuns: 1 },
    maestroExitCode: 0,
    junit: { ok: true, total: 1, passed: 1, failed: 0, errors: 0, skipped: 0 }
  };
}

test('pipeline recorder persists ordered timings, counters, bounded first failure, and atomic JSON', () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'pipeline-recorder-'));
  const outputPath = path.join(directory, 'pipeline.json');
  let clock = 0;
  const recorder = createPipelineRecorder({
    runId: 'run-123',
    specPath: 'specs/example.md',
    outputPath,
    now: () => new Date(clock)
  });

  recorder.startStage('validation');
  clock = 125;
  recorder.finishStage('validation', { validatedSpec: 'specs/example.md' });
  recorder.increment('bootCount');
  recorder.increment('maestroRuns', 2);
  recorder.startStage('device');
  clock = 500;
  recorder.failStage('device', new Error('x'.repeat(800)), { operation: 'up' });
  recorder.startStage('discovery');
  clock = 650;
  recorder.failStage('discovery', new Error('later failure'));
  clock = 700;
  recorder.write('failed');

  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.runId, 'run-123');
  assert.equal(manifest.specPath, 'specs/example.md');
  assert.equal(manifest.status, 'failed');
  assert.equal(manifest.failureStage, 'device');
  assert.equal(manifest.durationMs, 700);
  assert.deepEqual(manifest.stages.map((stage) => stage.name), ['validation', 'device', 'discovery']);
  assert.equal(manifest.stages[0].elapsedMs, 125);
  assert.equal(manifest.stages[1].elapsedMs, 375);
  assert.equal(manifest.stages[2].elapsedMs, 150);
  assert.equal(Buffer.byteLength(manifest.stages[1].reason, 'utf8'), 500);
  assert.deepEqual(manifest.counters, {
    bootCount: 1,
    installCount: 0,
    discoveryAttempts: 0,
    generationAttempts: 0,
    reviewCount: 0,
    gateCount: 0,
    maestroRuns: 2
  });
  assert.equal(readdirSync(directory).some((name) => name.includes('.tmp')), false);
});

test('recorder commits state only after persistence and every failed transition is retryable', () => {
  const persisted = [];
  let failNext = false;
  let clock = 0;
  const recorder = createPipelineRecorder({
    runId: 'transactional-run',
    specPath: 'specs/example.md',
    outputPath: '/virtual/pipeline.json',
    now: () => new Date(clock),
    writeFile: (_outputPath, content) => {
      if (failNext) {
        failNext = false;
        throw new Error('durability unavailable');
      }
      persisted.push(JSON.parse(content));
    }
  });

  recorder.write('running');
  failNext = true;
  assert.throws(() => recorder.startStage('validation'), /durability unavailable/);
  recorder.startStage('validation');
  failNext = true;
  assert.throws(() => recorder.increment('bootCount'), /durability unavailable/);
  recorder.increment('bootCount');
  clock = 25;
  failNext = true;
  assert.throws(() => recorder.finishStage('validation'), /durability unavailable/);
  recorder.finishStage('validation');
  failNext = true;
  assert.throws(() => recorder.recordCleanup({ outcome: 'kept', reason: 'x'.repeat(800) }), /durability unavailable/);
  recorder.recordCleanup({ outcome: 'kept', reason: 'x'.repeat(800) });
  clock = 50;
  failNext = true;
  assert.throws(() => recorder.write('passed'), /durability unavailable/);
  const terminal = recorder.write('passed');

  assert.equal(terminal.stages.length, 1);
  assert.equal(terminal.stages[0].status, 'passed');
  assert.equal(terminal.counters.bootCount, 1);
  assert.equal(Buffer.byteLength(terminal.cleanup.reason, 'utf8'), 500);
  assert.equal(persisted.at(-1).durationMs, 50);
});

test('recorder rejects a passed terminal status after any preserved failure', () => {
  const writes = [];
  const recorder = createPipelineRecorder({
    runId: 'failed-run',
    specPath: 'specs/example.md',
    outputPath: '/virtual/pipeline.json',
    now: () => new Date(0),
    writeFile: (_path, content) => writes.push(JSON.parse(content))
  });
  recorder.startStage('validation');
  recorder.failStage('validation', new Error('invalid spec'));

  assert.throws(() => recorder.write('passed'), /cannot.*passed/i);
  assert.equal(recorder.snapshot().status, 'running');
  assert.equal(writes.at(-1).failureStage, 'validation');
});

test('recorder rejects failed terminalization without a cause and cannot reopen terminal records', () => {
  const outputPath = path.join(mkdtempSync(path.join(os.tmpdir(), 'terminal-invariants-')), 'pipeline.json');
  const recorder = createPipelineRecorder({
    runId: 'terminal-invariants', specPath: 'specs/example.md', outputPath, now: () => new Date(10)
  });
  recorder.write('running');
  assert.throws(() => recorder.write('failed'), /failureStage.*failureReason/i);

  recorder.startStage('validation');
  recorder.finishStage('validation');
  recorder.recordCleanup({ outcome: 'kept', reason: '--keep-emulator' });
  recorder.write('passed');
  for (const mutation of [
    () => recorder.startStage('device'),
    () => recorder.increment('bootCount'),
    () => recorder.recordCleanup({ outcome: 'stopped' }),
    () => recorder.write('running'),
    () => recorder.write('passed'),
    () => recorder.failStage('validation', new Error('late failure'))
  ]) {
    assert.throws(mutation, /terminal/i);
  }

  const failed = createPipelineRecorder({
    runId: 'failed-terminal',
    specPath: 'specs/example.md',
    outputPath: path.join(mkdtempSync(path.join(os.tmpdir(), 'failed-terminal-')), 'pipeline.json'),
    now: () => new Date(20)
  });
  failed.startStage('validation');
  failed.failStage('validation', new Error('invalid'));
  failed.write('failed');
  assert.throws(() => failed.finishStage('validation'), /terminal/i);
  assert.throws(() => failed.write('failed'), /terminal/i);
  assert.equal(failed.snapshot().failureStage, 'validation');
});

test('captured child runner streams and retains stdout and stderr with shell disabled', async () => {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  const streamed = { stdout: '', stderr: '' };
  let spawnCall;
  const resultPromise = runNodeProcess('scripts/fake.mjs', ['--flag'], {
    capture: true,
    spawnImpl: (file, args, options) => {
      spawnCall = { file, args, options };
      queueMicrotask(() => {
        child.stdout.end('out-line\n');
        child.stderr.end('err-line\n');
        child.emit('close', 7, null);
      });
      return child;
    },
    stdout: { write: (chunk) => { streamed.stdout += String(chunk); } },
    stderr: { write: (chunk) => { streamed.stderr += String(chunk); } }
  });

  const result = await resultPromise;
  assert.equal(spawnCall.file, 'node');
  assert.equal(spawnCall.options.shell, false);
  assert.equal(result.status, 7);
  assert.equal(result.stdout, 'out-line\n');
  assert.equal(result.stderr, 'err-line\n');
  assert.deepEqual(streamed, { stdout: 'out-line\n', stderr: 'err-line\n' });
});

test('up reports completed boot/install operations before later identity persistence fails', async () => {
  const operations = [];
  await assert.rejects(() => up({}, {
    fresh: true,
    onProgress: ({ operation }) => operations.push(operation)
  }, {
    resolveAppIdentity: () => ({
      appId: 'example.app', apkPath: '/tmp/example.apk', apkSha256: 'a'.repeat(64), deviceSerial: 'emulator-5554'
    }),
    startEmulator: async () => ({ reused: false }),
    freshInstall: () => ({ appId: 'example.app' }),
    detectLaunchActivity: () => undefined,
    persistAppId: () => { throw new Error('identity failed'); }
  }), /identity failed/);
  assert.deepEqual(operations, ['boot', 'install']);
});

test('e2e orders stages without review, validates before fresh up, and links evidence', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-orchestration-'));
  const outputPath = path.join(directory, 'pipeline.json');
  const childCalls = [];

  const result = await e2e({ APP_ID: 'example.app' }, {
    spec: 'specs/example.md', keepEmulator: true, brain: 'codex'
  }, {
    existsSpec: () => true,
    createRunId: () => 'e2e-test-run',
    createPipelineRecorder: (options) => {
      assert.equal(options.outputPath, outputPath);
      return createPipelineRecorder({ ...options, now: () => new Date(1_000) });
    },
    pipelineOutputPath: () => outputPath,
    assertDiscoveryIdentity: () => undefined,
    up: async (_env, options) => {
      assert.equal(options.fresh, true);
      options.onProgress({ operation: 'boot', reused: false });
      options.onProgress({ operation: 'install', fresh: true });
      return completeDeviceIdentity();
    },
    runNode: (script, args, options = {}) => {
      childCalls.push({ script, args, options });
      if (script.endsWith('ui-discover.mjs')) {
        return { status: 0, stdout: 'Artifact: .ai-runs/ui-discovery/run/selector-candidates.json\n' };
      }
      if (script.endsWith('create-generation-task.mjs')) {
        return {
          status: 0,
          stdout: 'Generation task: .ai-runs/run/generation-task.md\nGeneration manifest: .ai-runs/run/manifest.json\nTarget flow: flows/regression/example.yaml\nUI evidence: .ai-runs/ui-discovery/run/selector-candidates.json\n'
        };
      }
      if (script.endsWith('generated-flow-gate.mjs')) {
        return {
          status: 0,
          stdout: 'Gate summary: .android-runs/gate-example/gate-summary.json\nEvidence: .android-runs/gate-example\n',
          stderr: ''
        };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    readFile: (file) => {
      if (String(file).endsWith('specs/example.md')) {
        return `# Flow: Example

## Metadata

| Field | Value |
| --- | --- |
| Initial Screen | landing |
`;
      }
      return String(file).endsWith('gate-summary.json')
        ? JSON.stringify(passingGateSummary('flows/regression/example.yaml', '.android-runs/gate-example'))
        : JSON.stringify({ attempts: 3 });
    }
  });

  assert.equal(result.pipelinePath, outputPath);
  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.status, 'passed');
  assert.deepEqual(manifest.stages.map((stage) => stage.name), ['validation', 'device', 'discovery', 'task', 'generation', 'gate']);
  assert.equal(manifest.stages.some((stage) => stage.name === 'review'), false);
  assert.deepEqual(manifest.evidence, {
    discovery: '.ai-runs/ui-discovery/run/selector-candidates.json',
    task: '.ai-runs/run/generation-task.md',
    target: 'flows/regression/example.yaml',
    gate: '.android-runs/gate-example'
  });
  assert.deepEqual(manifest.counters, {
    bootCount: 1, installCount: 1, discoveryAttempts: 3,
    generationAttempts: 1, gateCount: 1, reviewCount: 1, maestroRuns: 1
  });
  assert.equal(childCalls.some((call) => call.script.endsWith('review-generated-flow.mjs')), false);
  assert.deepEqual(childCalls[0].args, ['specs/example.md']);
  assert.deepEqual(childCalls.find((call) => call.script.endsWith('ui-discover.mjs')).args, [
    '--spec', 'specs/example.md', '--screen', 'landing'
  ]);
  assert.deepEqual(childCalls.find((call) => call.script.endsWith('create-generation-task.mjs')).args, [
    'specs/example.md', '--ui-artifact', '.ai-runs/ui-discovery/run/selector-candidates.json',
    '--app-id', 'example.app', '--apk-path', '/tmp/example.apk', '--device-serial', 'emulator-5554'
  ]);
  assert.deepEqual(childCalls.find((call) => call.script.endsWith('ai-generate.mjs')).args, [
    '.ai-runs/run/generation-task.md', '--out', 'flows/regression/example.yaml', '--brain', 'codex'
  ]);
  const gateCall = childCalls.find((call) => call.script.endsWith('generated-flow-gate.mjs'));
  assert.equal(gateCall.options.env.GATE_FRESH_INSTALL, 'false');
});

test('e2e records validation failure before any device action and preserves keep-emulator cleanup', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-validation-failure-'));
  const outputPath = path.join(directory, 'pipeline.json');
  let upCalled = false;

  await assert.rejects(() => e2e({}, { spec: 'specs/missing.md', keepEmulator: true }, {
    existsSpec: () => false,
    createRunId: () => 'failed-e2e-run',
    pipelineOutputPath: () => outputPath,
    assertDiscoveryIdentity: () => undefined,
    up: async () => { upCalled = true; },
    runNode: () => { throw new Error('child must not run'); }
  }), /Spec not found/);

  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(upCalled, false);
  assert.equal(manifest.status, 'failed');
  assert.equal(manifest.failureStage, 'validation');
  assert.deepEqual(manifest.stages.map((stage) => stage.name), ['validation']);
  assert.deepEqual(manifest.cleanup, { outcome: 'kept', reason: '--keep-emulator' });
  assert.deepEqual(manifest.counters, {
    bootCount: 0,
    installCount: 0,
    discoveryAttempts: 0,
    generationAttempts: 0,
    reviewCount: 0,
    gateCount: 0,
    maestroRuns: 0
  });
});

test('e2e records discovery attempts reported by a failed discovery child', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-discovery-failure-'));
  const outputPath = path.join(directory, 'pipeline.json');

  await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator: true }, {
    existsSpec: () => true,
    createRunId: () => 'discovery-failure-run',
    pipelineOutputPath: () => outputPath,
    readFile: () => `# Flow: Example

## Metadata

| Field | Value |
| --- | --- |
| Initial Screen | landing |
`,
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot' });
      options.onProgress({ operation: 'install' });
      return completeDeviceIdentity();
    },
    runNode: (script) => script.endsWith('ui-discover.mjs')
      ? {
          status: 1,
          stdout: '',
          stderr: 'UI_DISCOVERY_METRICS {"captureAttempts":6}\nUI discovery failed: STATE_MISMATCH: expected screen landing, observed unknown; attempts: 99; durationMs: 41881.'
        }
      : { status: 0, stdout: '', stderr: '' }
  }), /UI discovery failed/);

  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.failureStage, 'discovery');
  assert.equal(manifest.counters.discoveryAttempts, 6);
  assert.equal(manifest.stages.at(-1).details.attempts, 6);
});

test('e2e does not count foreground polls as hierarchy capture attempts', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-discovery-foreground-failure-'));
  const outputPath = path.join(directory, 'pipeline.json');

  await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator: true }, {
    existsSpec: () => true,
    createRunId: () => 'discovery-foreground-failure-run',
    pipelineOutputPath: () => outputPath,
    readFile: () => '# Flow: Example\n',
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot' });
      options.onProgress({ operation: 'install' });
      return completeDeviceIdentity();
    },
    runNode: (script) => script.endsWith('ui-discover.mjs')
      ? {
          status: 1,
          stdout: '',
          stderr: 'UI_DISCOVERY_METRICS {"captureAttempts":0}\nUI discovery failed: STATE_MISMATCH: foreground package; attempts: 6.'
        }
      : { status: 0, stdout: '', stderr: '' }
  }), /UI discovery failed/);

  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.counters.discoveryAttempts, 0);
  assert.equal(manifest.stages.at(-1).details.attempts, 0);
});

test('e2e records an attempted hierarchy capture when the hierarchy command throws', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-discovery-hierarchy-failure-'));
  const outputPath = path.join(directory, 'pipeline.json');

  await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator: true }, {
    existsSpec: () => true,
    createRunId: () => 'discovery-hierarchy-failure-run',
    pipelineOutputPath: () => outputPath,
    readFile: () => '# Flow: Example\n',
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot' });
      options.onProgress({ operation: 'install' });
      return completeDeviceIdentity();
    },
    runNode: (script) => script.endsWith('ui-discover.mjs')
      ? {
          status: 1,
          stdout: '',
          stderr: 'UI_DISCOVERY_METRICS {"captureAttempts":1}\nUI discovery failed: maestro hierarchy failed.'
        }
      : { status: 0, stdout: '', stderr: '' }
  }), /UI discovery failed/);

  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.counters.discoveryAttempts, 1);
  assert.equal(manifest.stages.at(-1).details.attempts, 1);
});

test('e2e retains successful discovery attempt evidence when artifact identity validation fails', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-discovery-identity-failure-'));
  const outputPath = path.join(directory, 'pipeline.json');

  await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator: true }, {
    existsSpec: () => true,
    createRunId: () => 'discovery-identity-failure-run',
    pipelineOutputPath: () => outputPath,
    assertDiscoveryIdentity: () => { throw new Error('ARTIFACT_IDENTITY: wrong APK'); },
    readFile: (file) => String(file).endsWith('specs/example.md')
      ? '# Flow: Example\n'
      : JSON.stringify({ attempts: 3 }),
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot' });
      options.onProgress({ operation: 'install' });
      return completeDeviceIdentity();
    },
    runNode: (script) => script.endsWith('ui-discover.mjs')
      ? {
          status: 0,
          stdout: 'UI_DISCOVERY_METRICS {"captureAttempts":3}\nArtifact: .ai-runs/discovery.json\n',
          stderr: ''
        }
      : { status: 0, stdout: '', stderr: '' }
  }), /ARTIFACT_IDENTITY/);

  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.counters.discoveryAttempts, 3);
  assert.equal(manifest.stages.at(-1).details.attempts, 3);
});

test('pipeline manifest stores only bounded redacted child diagnostics', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-redaction-'));
  const outputPath = path.join(directory, 'pipeline.json');
  const rawJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.rawJwtSignature123';
  const secretOutput = [
    'email=user@example.com',
    'phone=+380 67 123 45 67',
    'token=super-secret-token',
    'Authorization: Bearer abc.def.ghi',
    '{"token":"json-token-secret","access_token" : "json-access-secret","refresh_token": "json-refresh-secret","api_key" : "json-api-secret"}',
    'Authorization: Basic dXNlcjpwYXNz',
    'password=provider-password client_secret="provider-client-secret" Cookie: provider-cookie',
    'session_id=provider-session otp=provider-otp code="provider-code"',
    `token=Bearer bearer-tail-secret auth_token=Basic basic-tail-secret jwt=${rawJwt}`,
    'HTTPS_PROXY=https://proxy-user:proxy-password@proxy.example.test:8443',
    'sk-proj-provider-secret sk-ant-provider-secret AIzaSyProviderKey012345678901234567890 xoxb-provider-secret ghp_providerSecret',
    'userId=123e4567-e89b-12d3-a456-426614174000',
    'x'.repeat(5_000)
  ].join('\n');

  await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator: true }, {
    existsSpec: () => true,
    createRunId: () => 'redaction-run',
    pipelineOutputPath: () => outputPath,
    runNode: () => ({ status: 9, stdout: secretOutput, stderr: secretOutput, signal: 'SIGTERM', error: { code: 'EPIPE' } })
  }), /Spec validation failed/);

  const text = readFileSync(outputPath, 'utf8');
  const secrets = [
    'user@example.com', '+380 67 123 45 67', 'super-secret-token', 'abc.def.ghi',
    'json-token-secret', 'json-access-secret', 'json-refresh-secret', 'json-api-secret',
    'dXNlcjpwYXNz', 'provider-password', 'provider-client-secret', 'provider-cookie',
    'provider-session', 'provider-otp', 'provider-code', 'sk-proj-provider-secret',
    'sk-ant-provider-secret', 'AIzaSyProviderKey012345678901234567890', 'xoxb-provider-secret',
    'ghp_providerSecret', 'bearer-tail-secret', 'basic-tail-secret', rawJwt, 'proxy-password',
    '123e4567-e89b-12d3-a456-426614174000'
  ];
  assert.deepEqual(secrets.filter((secret) => text.includes(secret)), [], 'manifest leaked child diagnostics');
  const manifest = JSON.parse(text);
  const details = manifest.stages[0].details;
  assert.equal(Object.hasOwn(details, 'stdout'), false);
  assert.equal(Object.hasOwn(details, 'stderr'), false);
  assert.equal(details.exitStatus, 9);
  assert.equal(details.signal, 'SIGTERM');
  assert.equal(details.errorCode, 'EPIPE');
  assert.ok(details.stdoutDiagnostic.length <= 2_000);
  assert.ok(details.stderrDiagnostic.length <= 2_000);
});

test('e2e measures completed boot/install boundaries even when later device setup fails', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-device-failure-'));
  const outputPath = path.join(directory, 'pipeline.json');

  await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator: true }, {
    existsSpec: () => true,
    createRunId: () => 'device-failure-run',
    pipelineOutputPath: () => outputPath,
    readFile: () => JSON.stringify({}),
    runNode: () => ({ status: 0, stdout: '', stderr: '' }),
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot', reused: false });
      options.onProgress({ operation: 'install', fresh: true });
      throw new Error('app identity failed');
    }
  }), /app identity failed/);

  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.failureStage, 'device');
  assert.equal(manifest.counters.bootCount, 1);
  assert.equal(manifest.counters.installCount, 1);
});

test('failed gate records its evidence and counts only work reported by the gate summary', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-gate-failure-'));
  const outputPath = path.join(directory, 'pipeline.json');
  let discoveryArgs;

  await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator: true }, {
    existsSpec: () => true,
    createRunId: () => 'gate-failure-run',
    pipelineOutputPath: () => outputPath,
    assertDiscoveryIdentity: () => undefined,
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot' });
      options.onProgress({ operation: 'install' });
      return completeDeviceIdentity();
    },
    runNode: (script, args) => {
      if (script.endsWith('ui-discover.mjs')) {
        discoveryArgs = args;
        return { status: 0, stdout: 'Artifact: .ai-runs/discovery.json\n', stderr: '' };
      }
      if (script.endsWith('create-generation-task.mjs')) return { status: 0, stdout: 'Generation task: .ai-runs/task.md\nGeneration manifest: .ai-runs/manifest.json\nTarget flow: flows/example.yaml\n', stderr: '' };
      if (script.endsWith('generated-flow-gate.mjs')) {
        return {
          status: 1,
          stdout: 'Gate summary: .android-runs/gate-failed/gate-summary.json\n',
          stderr: 'Evidence: .android-runs/gate-failed\nreview failed\n'
        };
      }
      return { status: 0, stdout: '', stderr: '' };
    },
    readFile: (file) => String(file).endsWith('gate-summary.json')
      ? JSON.stringify({ counters: { reviewCount: 1, maestroRuns: 0 }, evidencePath: '.android-runs/gate-failed' })
      : JSON.stringify({ attempts: 1 })
  }), /Execution gate failed/);

  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.failureStage, 'gate');
  assert.equal(manifest.evidence.gate, '.android-runs/gate-failed');
  assert.equal(manifest.counters.gateCount, 1);
  assert.equal(manifest.counters.reviewCount, 1);
  assert.equal(manifest.counters.maestroRuns ?? 0, 0);
  assert.match(manifest.stages.at(-1).details.stderrDiagnostic, /review failed/);
  assert.deepEqual(discoveryArgs, ['--spec', 'specs/example.md']);
});

test('nonzero gate remains primary and retains output evidence when summary enrichment fails', async () => {
  for (const enrichmentFailure of ['unreadable-summary', 'counter-write']) {
    const directory = mkdtempSync(path.join(os.tmpdir(), `e2e-gate-primary-${enrichmentFailure}-`));
    const outputPath = path.join(directory, 'pipeline.json');
    const diagnostics = [];
    const actualRecorder = createPipelineRecorder({
      runId: enrichmentFailure, specPath: 'specs/example.md', outputPath, now: () => new Date(0)
    });
    const recorder = enrichmentFailure === 'counter-write'
      ? {
          ...actualRecorder,
          increment(name, amount) {
            if (name === 'reviewCount') throw new Error('counter evidence unavailable');
            return actualRecorder.increment(name, amount);
          }
        }
      : actualRecorder;

    await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator: true }, {
      existsSpec: () => true,
      createRunId: () => enrichmentFailure,
      pipelineOutputPath: () => outputPath,
      assertDiscoveryIdentity: () => undefined,
      createPipelineRecorder: () => recorder,
      reportError: (message) => diagnostics.push(message),
      up: async (_env, options) => {
        options.onProgress({ operation: 'boot' });
        options.onProgress({ operation: 'install' });
        return completeDeviceIdentity();
      },
      runNode: (script) => {
        if (script.endsWith('ui-discover.mjs')) return { status: 0, stdout: 'Artifact: .ai-runs/discovery.json\n', stderr: '' };
        if (script.endsWith('create-generation-task.mjs')) return { status: 0, stdout: 'Generation task: .ai-runs/task.md\nGeneration manifest: .ai-runs/manifest.json\nTarget flow: flows/example.yaml\n', stderr: '' };
        if (script.endsWith('generated-flow-gate.mjs')) {
          return {
            status: 7,
            stdout: 'Gate summary: .android-runs/gate-primary/gate-summary.json\n',
            stderr: 'Evidence: .android-runs/gate-primary\nreview failed\n'
          };
        }
        return { status: 0, stdout: '', stderr: '' };
      },
      readFile: (file) => {
        if (!String(file).endsWith('gate-summary.json')) return JSON.stringify({ attempts: 1 });
        if (enrichmentFailure === 'unreadable-summary') throw new Error('summary unreadable');
        return JSON.stringify({ status: 'failed', counters: { reviewCount: 1, maestroRuns: 0 } });
      }
    }), (error) => {
      assert.match(error.message, /Execution gate failed \(exit 7\)/);
      assert.equal(error.childResult.status, 7);
      return true;
    });

    const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
    assert.equal(manifest.failureStage, 'gate');
    assert.equal(manifest.failureReason, 'Execution gate failed (exit 7).');
    assert.equal(manifest.evidence.gate, '.android-runs/gate-primary');
    assert.ok(diagnostics.some((message) => /enrichment/i.test(message)));
  }
});

test('e2e records cleanup as the terminal failure without hiding a completed pipeline', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-cleanup-failure-'));
  const outputPath = path.join(directory, 'pipeline.json');

  await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator: false }, {
    existsSpec: () => true,
    createRunId: () => 'cleanup-e2e-run',
    pipelineOutputPath: () => outputPath,
    assertDiscoveryIdentity: () => undefined,
    readFile: (file) => String(file).endsWith('gate-summary.json')
      ? JSON.stringify(passingGateSummary('flows/example.yaml', '.android-runs/gate-example'))
      : JSON.stringify({}),
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot' });
      options.onProgress({ operation: 'install' });
      return completeDeviceIdentity();
    },
    stopEmulator: () => { throw new Error('stop failed'); },
    runNode: (script) => {
      if (script.endsWith('ui-discover.mjs')) return { status: 0, stdout: 'Artifact: .ai-runs/discovery.json\n' };
      if (script.endsWith('create-generation-task.mjs')) return { status: 0, stdout: 'Generation task: .ai-runs/task.md\nGeneration manifest: .ai-runs/manifest.json\nTarget flow: flows/example.yaml\n' };
      if (script.endsWith('generated-flow-gate.mjs')) return { status: 0, stdout: 'Gate summary: .android-runs/gate-example/gate-summary.json\nEvidence: .android-runs/gate-example\n' };
      return { status: 0, stdout: '' };
    }
  }), /stop failed/);

  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.status, 'failed');
  assert.equal(manifest.failureStage, 'cleanup');
  assert.match(manifest.cleanup.reason, /stop failed/);
});

test('cleanup evidence failures never mask a primary error for keep or stop cleanup', async () => {
  for (const keepEmulator of [true, false]) {
    const actual = createPipelineRecorder({
      runId: `cleanup-evidence-${keepEmulator}`,
      specPath: 'specs/example.md',
      outputPath: path.join(mkdtempSync(path.join(os.tmpdir(), 'cleanup-evidence-')), 'pipeline.json'),
      now: () => new Date(0)
    });
    const recorder = { ...actual, recordCleanup: () => { throw new Error('cleanup evidence unavailable'); } };
    await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator }, {
      existsSpec: () => true,
      createRunId: () => 'cleanup-evidence-run',
      pipelineOutputPath: () => actual.outputPath,
      createPipelineRecorder: () => recorder,
      stopEmulator: () => ({ stopped: true }),
      runNode: () => ({ status: 9, stdout: 'validation out', stderr: 'validation err' })
    }), (error) => {
      assert.match(error.message, /Spec validation failed/);
      assert.doesNotMatch(error.message, /cleanup evidence unavailable/);
      return true;
    });
  }
});

test('terminal recorder write failures never mask a primary error for keep or stop cleanup', async () => {
  for (const keepEmulator of [true, false]) {
    const actual = createPipelineRecorder({
      runId: `terminal-evidence-${keepEmulator}`,
      specPath: 'specs/example.md',
      outputPath: path.join(mkdtempSync(path.join(os.tmpdir(), 'terminal-evidence-')), 'pipeline.json'),
      now: () => new Date(0)
    });
    const recorder = {
      ...actual,
      write(status) {
        if (status === 'failed') throw new Error('terminal evidence unavailable');
        return actual.write(status);
      }
    };
    await assert.rejects(() => e2e({}, { spec: 'specs/example.md', keepEmulator }, {
      existsSpec: () => true,
      createRunId: () => 'terminal-evidence-run',
      pipelineOutputPath: () => actual.outputPath,
      createPipelineRecorder: () => recorder,
      stopEmulator: () => ({ stopped: true }),
      runNode: () => ({ status: 9, stdout: 'validation out', stderr: 'validation err' })
    }), (error) => {
      assert.match(error.message, /Spec validation failed/);
      assert.doesNotMatch(error.message, /terminal evidence unavailable/);
      return true;
    });
  }
});

test('pipeline terminal duration includes cleanup and the initial manifest exists before printing', async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'e2e-duration-'));
  const outputPath = path.join(directory, 'pipeline.json');
  const events = [];
  let clock = 0;

  const result = await e2e({}, { spec: 'specs/example.md', keepEmulator: false }, {
    existsSpec: () => true,
    createRunId: () => 'duration-run',
    pipelineOutputPath: () => outputPath,
    createPipelineRecorder: (options) => createPipelineRecorder({ ...options, now: () => new Date(clock) }),
    assertDiscoveryIdentity: () => undefined,
    print: (message) => {
      events.push(message);
      if (events.length === 1) {
        assert.match(message, /Pipeline evidence:/);
        assert.equal(existsSync(outputPath), true);
        assert.equal(JSON.parse(readFileSync(outputPath, 'utf8')).stages.length, 0);
      }
    },
    up: async (_env, options) => {
      options.onProgress({ operation: 'boot' });
      options.onProgress({ operation: 'install' });
      return completeDeviceIdentity();
    },
    stopEmulator: () => { clock = 250; return { stopped: true }; },
    runNode: (script) => {
      if (script.endsWith('ui-discover.mjs')) return { status: 0, stdout: 'Artifact: .ai-runs/discovery.json\n', stderr: '' };
      if (script.endsWith('create-generation-task.mjs')) return { status: 0, stdout: 'Generation task: .ai-runs/task.md\nGeneration manifest: .ai-runs/manifest.json\nTarget flow: flows/example.yaml\n', stderr: '' };
      if (script.endsWith('generated-flow-gate.mjs')) return { status: 0, stdout: 'Gate summary: .android-runs/gate/gate-summary.json\nEvidence: .android-runs/gate\n', stderr: '' };
      return { status: 0, stdout: '', stderr: '' };
    },
    readFile: (file) => String(file).endsWith('gate-summary.json')
      ? JSON.stringify(passingGateSummary('flows/example.yaml', '.android-runs/gate'))
      : JSON.stringify({ attempts: 1 })
  });

  assert.equal(result.pipelinePath, outputPath);
  assert.match(events[0], /Pipeline evidence:/);
  assert.match(events[1], /End-to-end pipeline succeeded/);
  const manifest = JSON.parse(readFileSync(outputPath, 'utf8'));
  assert.equal(manifest.durationMs, 250);
  assert.deepEqual(manifest.cleanup, { outcome: 'stopped' });
});

test('gate reporter emits machine-readable reached stages, measured counters, and junit failure counts', async () => {
  const { createGateReporter } = await import('../generated-flow-gate.mjs');
  assert.equal(typeof createGateReporter, 'function');
  const directory = mkdtempSync(path.join(os.tmpdir(), 'gate-reporter-'));
  const reporter = createGateReporter({ gateDir: directory, testPath: 'flows/example.yaml', now: () => new Date(10) });
  reporter.reach('lint');
  reporter.reach('review', { reviewCount: 1 });
  reporter.reach('maestro', { maestroRuns: 1 });
  reporter.recordMaestroExitCode(7);
  reporter.fail('junit', new Error('one failure'), { total: 2, passed: 1, failed: 1, skipped: 0 });

  const summary = JSON.parse(readFileSync(path.join(directory, 'gate-summary.json'), 'utf8'));
  assert.equal(summary.status, 'failed');
  assert.deepEqual(summary.reachedStages, ['lint', 'review', 'maestro', 'junit']);
  assert.deepEqual(summary.counters, { reviewCount: 1, maestroRuns: 1 });
  assert.deepEqual(summary.junit, { total: 2, passed: 1, failed: 1, skipped: 0 });
  assert.equal(summary.maestroExitCode, 7);
  assert.equal(summary.evidencePath, path.relative(path.resolve('.'), directory));

  const passingDirectory = mkdtempSync(path.join(os.tmpdir(), 'gate-reporter-pass-'));
  const passing = createGateReporter({ gateDir: passingDirectory, testPath: 'flows/example.yaml', now: () => new Date(20) });
  passing.reach('lint');
  passing.reach('review', { reviewCount: 1 });
  passing.reach('maestro', { maestroRuns: 1 });
  passing.recordMaestroExitCode(0);
  passing.reach('junit');
  passing.pass({ total: 1, passed: 1, failed: 0, skipped: 0 });
  const passSummary = JSON.parse(readFileSync(path.join(passingDirectory, 'gate-summary.json'), 'utf8'));
  assert.equal(passSummary.status, 'passed');
  assert.deepEqual(passSummary.junit, { total: 1, passed: 1, failed: 0, skipped: 0 });
  assert.equal(passSummary.maestroExitCode, 0);
});

test('emulator stop result validation rejects a failed adb kill', async () => {
  const device = await import('../../device/device-lib.mjs');
  assert.equal(typeof device.assertSuccessfulEmulatorStop, 'function');
  assert.throws(
    () => device.assertSuccessfulEmulatorStop({ ok: false, stderr: 'transport closed', stdout: '' }, 'emulator-5554'),
    /transport closed/
  );
  assert.deepEqual(
    device.assertSuccessfulEmulatorStop({ ok: true, stderr: '', stdout: '' }, 'emulator-5554'),
    { stopped: true }
  );
});

test('e2e brain option is restricted to the supported generation adapters', () => {
  assert.equal(parseArgs(['--brain', 'auto']).brain, 'auto');
  assert.throws(() => parseArgs(['--brain', 'agent']), /--brain/);
});
