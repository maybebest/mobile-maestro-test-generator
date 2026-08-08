import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { redactArtifactText } from '../lib/artifact-redactor.mjs';
import { verifyMaestroJUnitReport } from '../lib/strict-junit.mjs';
import { projectMaestroDebugEvidence, sanitizeMaestroJUnit } from '../../device/maestro-evidence.mjs';
import { runMaestroFlow } from '../../device/run-flow.mjs';
import { REPO_ROOT } from '../../lib/env.mjs';

const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;

function temporaryRoot(prefix = 'maestro-evidence-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function mode(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

function junitTarget(flowPath) {
  return path.relative(REPO_ROOT, path.resolve(flowPath)).split(path.sep).join('/');
}

function junit(flowPath, body = '<failure>raw failure detail</failure>') {
  return `<testsuites tests="1" failures="${body ? 1 : 0}" errors="0" skipped="0"><testsuite tests="1" failures="${body ? 1 : 0}" errors="0" skipped="0"><testcase file="${junitTarget(flowPath)}">${body}</testcase></testsuite></testsuites>`;
}

function captureWriter() {
  let value = '';
  return {
    write(chunk) { value += String(chunk); return true; },
    value() { return value; }
  };
}

function writeRawDebugFixture(rawDebugDir, {
  phone = '+15551234567',
  code = '2468',
  password = 'admin-password-value',
  unknown = 'unknown-private-value',
  hierarchyText = 'Oops, something went wrong',
  includeScreenshot = true
} = {}) {
  const testDirectory = path.join(rawDebugDir, '.maestro', 'tests', 'run-1');
  fs.mkdirSync(testDirectory, { recursive: true });
  const commands = [
    {
      command: {
        defineVariablesCommand: {
          env: {
            RUN_ID: 'run-safe',
            RUN_NUM: '1234567',
            BALANCE_AMOUNT: '100',
            PB_API_BASE: 'https://stage.example.test',
            TEST_PHONE: phone,
            TEST_LOGIN_CODE: code,
            PB_ADMIN_PASSWORD: password,
            UNKNOWN_PRIVATE: unknown,
            MAESTRO_FORWARD: 'TEST_PHONE,TEST_LOGIN_CODE,PB_ADMIN_PASSWORD,UNKNOWN_PRIVATE'
          },
          optional: false
        }
      },
      metadata: { status: 'COMPLETED', timestamp: 1, duration: 2, sequenceNumber: 1 }
    },
    {
      command: {
        runScriptCommand: {
          script: `const embedded = "${password}";`,
          sourceDescription: '../_scripts/setup.js',
          scriptDir: '../_scripts',
          optional: false
        }
      },
      metadata: {
        status: 'FAILED',
        timestamp: 3,
        duration: 4,
        sequenceNumber: 2,
        error: {
          message: `Could not find ${hierarchyText}`,
          apiKey: 'opaque-api-key-value',
          accessKeyId: 'opaque-access-key-value',
          privateKey: 'opaque-private-key-value',
          signingKey: 'opaque-signing-key-value',
          hierarchyRoot: {
            attributes: { text: hierarchyText, bounds: '[0,0][100,100]' },
            children: []
          }
        }
      }
    }
  ];
  fs.writeFileSync(path.join(testDirectory, 'commands-(fixture).json'), `${JSON.stringify(commands, null, 2)}\n`);
  fs.writeFileSync(
    path.join(testDirectory, `maestro-${code}.log`),
    `phone=${phone}\ncode=${code}\npassword=${password}\nunknown=${unknown}\nemail=user@example.test\n`
  );
  if (includeScreenshot) {
    fs.writeFileSync(path.join(testDirectory, 'screenshot-failure.png'), Buffer.from('safe-png-fixture'));
  }
  return { testDirectory, commands };
}

function sensitiveEnvironment() {
  return {
    TEST_PHONE: '+15551234567',
    TEST_LOGIN_CODE: '2468',
    PB_ADMIN_PASSWORD: 'admin-password-value',
    UNKNOWN_PRIVATE: 'unknown-private-value'
  };
}

test('structure-preserving artifact redaction removes exact and generic credentials without flattening text', () => {
  const source = [
    'first line',
    'otp=2468',
    'Authorization: Bearer header-token-value',
    'Basic dXNlcjpwYXNzd29yZA==',
    'email=user@example.test',
    'phone=+15551234567',
    'id=123e4567-e89b-12d3-a456-426614174000',
    'last line'
  ].join('\n');

  const redacted = redactArtifactText(source, { exactValues: ['2468'] });

  assert.equal(redacted.split('\n').length, source.split('\n').length);
  for (const forbidden of [
    '2468', 'header-token-value', 'dXNlcjpwYXNzd29yZA==', 'user@example.test',
    '+15551234567', '123e4567-e89b-12d3-a456-426614174000'
  ]) {
    assert.equal(redacted.includes(forbidden), false);
  }
  assert.match(redacted, /\[REDACTED/);
  assert.match(redacted, /first line\n/);
  assert.match(redacted, /\nlast line$/);
});

test('debug projection preserves useful JSON while removing values, script source, filenames, and screenshots', () => {
  const root = temporaryRoot();
  const rawDebugDir = path.join(root, 'raw-debug');
  const durableDebugDir = path.join(root, 'durable', 'maestro-debug');
  writeRawDebugFixture(rawDebugDir);

  const result = projectMaestroDebugEvidence({
    rawDebugDir,
    durableDebugDir,
    sensitiveEnv: sensitiveEnvironment()
  });

  assert.equal(result.debugDir, durableDebugDir);
  const manifest = JSON.parse(fs.readFileSync(path.join(durableDebugDir, 'evidence-manifest.json'), 'utf8'));
  const commandsEntry = manifest.files.find((entry) => entry.action === 'sanitized' && entry.path.endsWith('.json'));
  const logEntry = manifest.files.find((entry) => entry.action === 'sanitized' && entry.path.endsWith('.log'));
  const screenshotEntry = manifest.files.find((entry) => entry.path.endsWith('.png'));
  const commandsPath = path.join(durableDebugDir, commandsEntry.path);
  const projected = JSON.parse(fs.readFileSync(commandsPath, 'utf8'));
  const environment = projected[0].command.defineVariablesCommand.env;
  assert.equal(environment.RUN_ID, 'run-safe');
  assert.equal(environment.RUN_NUM, '1234567');
  assert.equal(environment.BALANCE_AMOUNT, '100');
  assert.equal(environment.PB_API_BASE, 'https://stage.example.test');
  for (const key of Object.keys(sensitiveEnvironment())) {
    assert.equal(environment[key], '[REDACTED]');
  }
  const scriptMarker = projected[1].command.runScriptCommand.script;
  assert.match(scriptMarker, /^\[REDACTED_SCRIPT_SOURCE sha256=[a-f0-9]{64} bytes=\d+\]$/);
  assert.equal(
    scriptMarker.includes(crypto.createHash('sha256').update('irrelevant').digest('hex')),
    false
  );

  assert.equal(fs.existsSync(path.join(durableDebugDir, screenshotEntry.path)), false);
  assert.equal(screenshotEntry.action, 'omitted');
  assert.equal(screenshotEntry.reason, 'image-sanitizer-unavailable');
  assert.equal(manifest.screenshots.retained, 0);
  assert.equal(manifest.screenshots.omitted, 1);
  assert.equal(manifest.hierarchyEvidence, 'safe');
  assert.equal(manifest.files.some((entry) => /commands|screenshot|run-1/.test(entry.path)), false);

  const durableText = fs.readFileSync(commandsPath, 'utf8') +
    fs.readFileSync(path.join(durableDebugDir, logEntry.path), 'utf8') +
    JSON.stringify(manifest);
  for (const value of Object.values(sensitiveEnvironment())) {
    assert.equal(durableText.includes(value), false);
  }
  for (const value of [
    'opaque-api-key-value',
    'opaque-access-key-value',
    'opaque-private-key-value',
    'opaque-signing-key-value'
  ]) {
    assert.equal(durableText.includes(value), false);
  }
  assert.equal(mode(durableDebugDir), PRIVATE_DIRECTORY_MODE);
  assert.equal(mode(commandsPath), PRIVATE_FILE_MODE);
  assert.equal(mode(path.join(durableDebugDir, 'evidence-manifest.json')), PRIVATE_FILE_MODE);
});

test('debug projection omits screenshots when hierarchy contains sensitive evidence', () => {
  const root = temporaryRoot();
  const rawDebugDir = path.join(root, 'raw-debug');
  const durableDebugDir = path.join(root, 'durable', 'maestro-debug');
  writeRawDebugFixture(rawDebugDir, { hierarchyText: sensitiveEnvironment().TEST_PHONE });

  projectMaestroDebugEvidence({
    rawDebugDir,
    durableDebugDir,
    sensitiveEnv: sensitiveEnvironment()
  });

  assert.equal(fs.readdirSync(durableDebugDir).some((name) => name.endsWith('.png')), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(durableDebugDir, 'evidence-manifest.json'), 'utf8'));
  assert.equal(manifest.screenshots.retained, 0);
  assert.equal(manifest.screenshots.omitted, 1);
  assert.equal(manifest.hierarchyEvidence, 'sensitive');
  assert.equal(manifest.files.some((entry) => entry.path.endsWith('.png') && entry.action === 'omitted'), true);
});

test('debug projection omits an unpaired screenshot when hierarchy evidence is missing', () => {
  const root = temporaryRoot();
  const rawDebugDir = path.join(root, 'raw-debug');
  const durableDebugDir = path.join(root, 'durable', 'maestro-debug');
  fs.mkdirSync(rawDebugDir, { recursive: true });
  fs.writeFileSync(path.join(rawDebugDir, 'screenshot-failure.png'), Buffer.from('unpaired-pixels'));

  projectMaestroDebugEvidence({ rawDebugDir, durableDebugDir, sensitiveEnv: sensitiveEnvironment() });

  assert.equal(fs.readdirSync(durableDebugDir).some((name) => name.endsWith('.png')), false);
  const manifest = JSON.parse(fs.readFileSync(path.join(durableDebugDir, 'evidence-manifest.json'), 'utf8'));
  assert.equal(manifest.hierarchyEvidence, 'missing');
  assert.equal(manifest.screenshots.omitted, 1);
  assert.equal(manifest.files[0].reason, 'missing-hierarchy-evidence');
});

test('debug projection rejects symlinks and oversized files without publishing a partial directory', (t) => {
  const root = temporaryRoot();
  const rawDebugDir = path.join(root, 'raw-debug');
  const durableDebugDir = path.join(root, 'durable', 'maestro-debug');
  fs.mkdirSync(rawDebugDir, { recursive: true });
  const outside = path.join(root, 'outside.log');
  fs.writeFileSync(outside, 'outside');
  try {
    fs.symlinkSync(outside, path.join(rawDebugDir, 'linked.log'));
  } catch (error) {
    if (error.code === 'EPERM') {
      t.skip('symlink creation is unavailable');
      return;
    }
    throw error;
  }

  assert.throws(() => projectMaestroDebugEvidence({
    rawDebugDir,
    durableDebugDir,
    sensitiveEnv: sensitiveEnvironment()
  }), /symlink/i);
  assert.equal(fs.existsSync(durableDebugDir), false);

  fs.rmSync(rawDebugDir, { recursive: true, force: true });
  fs.mkdirSync(rawDebugDir, { recursive: true });
  fs.writeFileSync(path.join(rawDebugDir, 'large.log'), 'x'.repeat(20));
  assert.throws(() => projectMaestroDebugEvidence({
    rawDebugDir,
    durableDebugDir,
    sensitiveEnv: sensitiveEnvironment(),
    limits: { maxFileBytes: 10, maxTotalBytes: 100, maxFiles: 10 }
  }), /maximum file size/i);
  assert.equal(fs.existsSync(durableDebugDir), false);
});

test('runMaestroFlow keeps raw JUnit/debug output private and temporary, then returns only sanitized durable evidence', () => {
  const root = temporaryRoot('maestro-run-flow-');
  const runDir = path.join(root, 'durable-run');
  const reportPath = path.join(runDir, 'report.xml');
  const flowPath = path.join(root, 'flow.yaml');
  fs.writeFileSync(flowPath, 'appId: example.app\n---\n- assertVisible: Done\n');
  let rawRoot;
  const stdout = captureWriter();
  const stderr = captureWriter();

  const result = runMaestroFlow({
    EMULATOR_SERIAL: 'emulator-test',
    MAESTRO_FORWARD: 'TEST_PHONE,TEST_LOGIN_CODE,PB_ADMIN_PASSWORD,UNKNOWN_PRIVATE',
    ...sensitiveEnvironment()
  }, flowPath, {
    reportPath,
    runDir,
    runProcess(_file, args) {
      const rawReportPath = args[args.indexOf('--output') + 1];
      const rawDebugDir = args[args.indexOf('--debug-output') + 1];
      rawRoot = path.dirname(rawReportPath);
      assert.equal(rawReportPath.startsWith(runDir), false);
      assert.equal(rawDebugDir.startsWith(runDir), false);
      writeRawDebugFixture(rawDebugDir, { includeScreenshot: false });
      fs.writeFileSync(
        rawReportPath,
        junit(flowPath, `<failure>phone=${sensitiveEnvironment().TEST_PHONE} &amp; password=admin-password-value</failure>`)
      );
      return {
        status: 7,
        ok: false,
        stdout: `phone=${sensitiveEnvironment().TEST_PHONE}`,
        stderr: `password=${sensitiveEnvironment().PB_ADMIN_PASSWORD}`
      };
    },
    stdout,
    stderr
  });

  assert.equal(result.status, 7);
  assert.equal(fs.existsSync(rawRoot), false);
  assert.equal(result.reportPath, reportPath);
  assert.equal(fs.existsSync(result.debugDir), true);
  assert.equal(mode(runDir), PRIVATE_DIRECTORY_MODE);
  assert.equal(mode(reportPath), PRIVATE_FILE_MODE);
  const report = fs.readFileSync(reportPath, 'utf8');
  const verdict = verifyMaestroJUnitReport(report, { targetPath: junitTarget(flowPath) });
  assert.deepEqual(
    { total: verdict.total, passed: verdict.passed, failed: verdict.failed, errors: verdict.errors, skipped: verdict.skipped },
    { total: 1, passed: 0, failed: 1, errors: 0, skipped: 0 }
  );
  assert.match(report, /Sanitized Maestro failure/);
  assert.equal(report.includes(sensitiveEnvironment().TEST_PHONE), false);
  assert.equal(`${stdout.value()}${stderr.value()}`.includes(sensitiveEnvironment().TEST_PHONE), false);
  assert.equal(`${stdout.value()}${stderr.value()}`.includes(sensitiveEnvironment().PB_ADMIN_PASSWORD), false);
});

test('runMaestroFlow removes raw output and publishes nothing when evidence projection fails', () => {
  const root = temporaryRoot('maestro-run-flow-failure-');
  const runDir = path.join(root, 'durable-run');
  const reportPath = path.join(runDir, 'report.xml');
  const flowPath = path.join(root, 'flow.yaml');
  fs.writeFileSync(flowPath, 'appId: example.app\n---\n- assertVisible: Done\n');
  let rawRoot;

  assert.throws(() => runMaestroFlow({
    EMULATOR_SERIAL: 'emulator-test',
    MAESTRO_FORWARD: 'TEST_PHONE',
    TEST_PHONE: sensitiveEnvironment().TEST_PHONE
  }, flowPath, {
    reportPath,
    runDir,
    runProcess(_file, args) {
      const rawReportPath = args[args.indexOf('--output') + 1];
      const rawDebugDir = args[args.indexOf('--debug-output') + 1];
      rawRoot = path.dirname(rawReportPath);
      fs.mkdirSync(rawDebugDir, { recursive: true });
      fs.writeFileSync(rawReportPath, junit(flowPath, ''));
      fs.symlinkSync(flowPath, path.join(rawDebugDir, 'unsafe-link.log'));
      return { status: 0, ok: true };
    }
  }), /symlink/i);

  assert.equal(fs.existsSync(rawRoot), false);
  assert.equal(fs.existsSync(reportPath), false);
  assert.equal(
    fs.existsSync(path.join(runDir, 'maestro-debug')),
    false
  );
});

test('runMaestroFlow refuses a stale JUnit path before starting Maestro', () => {
  const root = temporaryRoot('maestro-run-flow-stale-report-');
  const runDir = path.join(root, 'durable-run');
  const reportPath = path.join(runDir, 'report.xml');
  const flowPath = path.join(root, 'flow.yaml');
  fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(reportPath, '<testsuite tests="1"><testcase status="SUCCESS"/></testsuite>');
  fs.writeFileSync(flowPath, 'appId: example.app\n---\n- assertVisible: Done\n');
  let started = false;

  assert.throws(() => runMaestroFlow({ EMULATOR_SERIAL: 'emulator-test' }, flowPath, {
    reportPath,
    runDir,
    runProcess() {
      started = true;
      return { status: 0, ok: true };
    }
  }), /existing Maestro JUnit report path/i);
  assert.equal(started, false);
  assert.match(fs.readFileSync(reportPath, 'utf8'), /SUCCESS/);
});

test('canonical JUnit rejects malformed, missing-target, and entity-encoded secret input', () => {
  const root = temporaryRoot('maestro-junit-');
  const flowPath = path.join(root, 'flow.yaml');
  fs.writeFileSync(flowPath, 'appId: example.app\n---\n- assertVisible: Done\n');

  assert.throws(() => sanitizeMaestroJUnit('<testsuite>', { flowPath }), /structurally invalid/i);
  assert.throws(() => sanitizeMaestroJUnit(
    '<testsuite tests="1"><testcase file="wrong.yaml"/></testsuite>',
    { flowPath }
  ), /does not identify/i);

  const secret = 'ab&cd';
  const projected = sanitizeMaestroJUnit(
    junit(flowPath, `<failure message="Authorization: Bearer token">${secret.replace('&', '&amp;')}</failure>`),
    { flowPath, sensitiveEnv: { PRIVATE_VALUE: secret } }
  );
  assert.equal(projected.includes('ab&amp;cd'), false);
  assert.equal(verifyMaestroJUnitReport(projected, { targetPath: junitTarget(flowPath) }).total, 1);
});

test('runMaestroFlow rejects missing or symlinked raw JUnit and removes its private raw directory', (t) => {
  for (const scenario of ['missing', 'symlink']) {
    const root = temporaryRoot(`maestro-raw-junit-${scenario}-`);
    const runDir = path.join(root, 'durable-run');
    const flowPath = path.join(root, 'flow.yaml');
    fs.writeFileSync(flowPath, 'appId: example.app\n---\n- assertVisible: Done\n');
    let rawRoot;
    let unavailable = false;
    assert.throws(() => runMaestroFlow({ EMULATOR_SERIAL: 'emulator-test' }, flowPath, {
      runDir,
      runProcess(_file, args) {
        const rawReportPath = args[args.indexOf('--output') + 1];
        rawRoot = path.dirname(rawReportPath);
        if (scenario === 'symlink') {
          try {
            fs.symlinkSync(flowPath, rawReportPath);
          } catch (error) {
            if (error.code === 'EPERM') unavailable = true;
            else throw error;
          }
        }
        return { status: 0, ok: true, stdout: '', stderr: '' };
      }
    }), scenario === 'missing' ? /did not produce/i : unavailable ? /did not produce/i : /regular file.*symlink/i);
    if (unavailable) t.diagnostic('symlink creation was unavailable; missing-report path remained covered');
    assert.equal(fs.existsSync(rawRoot), false);
    assert.equal(fs.existsSync(path.join(runDir, 'report.xml')), false);
  }
});

test('custom report publication does not change an existing caller-owned parent mode', () => {
  const root = temporaryRoot('maestro-report-parent-');
  const runDir = path.join(root, 'durable-run');
  const reportParent = path.join(root, 'caller-owned');
  const reportPath = path.join(reportParent, 'report.xml');
  const flowPath = path.join(root, 'flow.yaml');
  fs.mkdirSync(reportParent, { mode: 0o755 });
  fs.chmodSync(reportParent, 0o755);
  fs.writeFileSync(flowPath, 'appId: example.app\n---\n- assertVisible: Done\n');

  runMaestroFlow({ EMULATOR_SERIAL: 'emulator-test' }, flowPath, {
    runDir,
    reportPath,
    runProcess(_file, args) {
      const rawReportPath = args[args.indexOf('--output') + 1];
      fs.writeFileSync(rawReportPath, junit(flowPath, ''));
      return { status: 0, ok: true, stdout: '', stderr: '' };
    }
  });

  assert.equal(mode(reportParent), 0o755);
  assert.equal(mode(reportPath), PRIVATE_FILE_MODE);
});
