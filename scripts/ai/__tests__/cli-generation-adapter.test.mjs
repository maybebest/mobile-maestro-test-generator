import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { createCliProviderEnvironment, runCliGeneration, selectCliGenerationBrain } from '../lib/cli-generation-adapter.mjs';
import { generateFlow } from '../ai-generate.mjs';
import { redactArtifactDiagnostic } from '../lib/artifact-redactor.mjs';

const GOOD_FLOW = `appId: com.example.app
---
- launchApp
- assertVisible: Welcome
`;

function temporaryDirectory() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cli-generation-adapter-test-'));
}

test('artifact redactor removes credential, provider-key, and PII shapes within the requested bound', () => {
  const rawJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.rawJwtSignature123';
  const secrets = [
    'Digest user=alice, nonce=nonce-secret', 'super-password', 'passwd-secret', 'pwd-secret',
    'client-secret', 'cookie-secret', 'set-cookie-secret', 'session-secret', 'session-id-secret',
    'otp-secret', 'code-secret', 'token-secret', 'access-secret', 'refresh-secret', 'api-key-secret',
    'sk-proj-provider-secret', 'sk-ant-provider-secret', 'AIzaSyProviderKey012345678901234567890',
    'xoxb-provider-secret', 'ghp_providerSecret', 'bearer-tail-secret', 'basic-tail-secret',
    rawJwt, 'proxy-password', 'user@example.com', '+380 67 123 45 67',
    '123e4567-e89b-12d3-a456-426614174000'
  ];
  const diagnostic = [
    'Authorization: Digest user=alice, nonce=nonce-secret',
    'password=super-password passwd: passwd-secret pwd="pwd-secret"',
    '{"client_secret":"client-secret","cookie":"cookie-secret","set-cookie":"set-cookie-secret"}',
    'session=session-secret session_id=session-id-secret otp=otp-secret code=code-secret',
    'token=token-secret access_token="access-secret" refresh_token: refresh-secret api_key="api-key-secret"',
    'keys sk-proj-provider-secret sk-ant-provider-secret AIzaSyProviderKey012345678901234567890 xoxb-provider-secret ghp_providerSecret',
    `token=Bearer bearer-tail-secret auth_token=Basic basic-tail-secret jwt=${rawJwt}`,
    'HTTPS_PROXY=https://proxy-user:proxy-password@proxy.example.test:8443',
    'email=user@example.com phone=+380 67 123 45 67 id=123e4567-e89b-12d3-a456-426614174000'
  ].join('\n');

  const redacted = redactArtifactDiagnostic(diagnostic, 2_000);
  assert.deepEqual(secrets.filter((secret) => redacted.includes(secret)), []);
  assert.match(redacted, /Authorization: \[REDACTED\]/);
  assert.match(redacted, /password=\[REDACTED\]/i);
  assert.match(redacted, /REDACTED_EMAIL/);
  assert.match(redacted, /REDACTED_PHONE/);
  assert.match(redacted, /REDACTED_UUID/);
  assert.equal(Buffer.byteLength(redactArtifactDiagnostic('x'.repeat(500), 80), 'utf8'), 80);
  const multibyte = redactArtifactDiagnostic('🙂'.repeat(20), 9);
  assert.ok(Buffer.byteLength(multibyte, 'utf8') <= 9);
  assert.equal(multibyte.includes('\uFFFD'), false);
});

test('provider execution environments retain only OS essentials and selected-provider configuration', () => {
  const supplied = {
    PATH: '/provider/bin', HOME: '/private/home', LANG: 'en_US.UTF-8', TMPDIR: '/private/tmp',
    XDG_CONFIG_HOME: '/private/config', OPENAI_API_KEY: 'openai-secret', CODEX_ACCESS_TOKEN: 'codex-access',
    OPENAI_ORGANIZATION: 'org-supported', OPENAI_PROJECT: 'project-supported', CODEX_HOME: '/private/codex',
    OPENAI_ORG_ID: 'unsupported-org-name', OPENAI_PROJECT_ID: 'unsupported-project-name',
    ANTHROPIC_API_KEY: 'anthropic-secret', CLAUDE_CONFIG_DIR: '/private/claude', CLAUDE_CODE_OAUTH_TOKEN: 'claude-oauth',
    HTTP_PROXY: 'http://proxy-user:proxy-password@proxy.example.test:8080', HTTPS_PROXY: 'https://proxy.example.test:8443',
    ALL_PROXY: 'socks5://proxy.example.test:1080', http_proxy: 'http://lower.example.test:8080',
    https_proxy: 'https://lower.example.test:8443', all_proxy: 'socks5://lower.example.test:1080',
    NO_PROXY: 'localhost,.example.test', no_proxy: '127.0.0.1',
    PB_ADMIN_PASSWORD: 'pb-password', TEST_EMAIL: 'test@example.com', MAESTRO_FORWARD: 'TEST_EMAIL',
    BALANCE_AMOUNT: '100', APK_PATH: '/private/app.apk', ANDROID_HOME: '/private/android',
    STRIPE_API_KEY: 'unrelated-api-key', UNRELATED_SECRET: 'unrelated-secret'
  };

  const codex = createCliProviderEnvironment(supplied, 'codex');
  const claude = createCliProviderEnvironment(supplied, 'claude');
  assert.deepEqual(codex, {
    PATH: '/provider/bin', HOME: '/private/home', LANG: 'en_US.UTF-8', TMPDIR: '/private/tmp',
    XDG_CONFIG_HOME: '/private/config', HTTP_PROXY: supplied.HTTP_PROXY, HTTPS_PROXY: supplied.HTTPS_PROXY,
    ALL_PROXY: supplied.ALL_PROXY, http_proxy: supplied.http_proxy, https_proxy: supplied.https_proxy,
    all_proxy: supplied.all_proxy, NO_PROXY: supplied.NO_PROXY, no_proxy: supplied.no_proxy,
    OPENAI_API_KEY: 'openai-secret', OPENAI_ORGANIZATION: 'org-supported', OPENAI_PROJECT: 'project-supported',
    CODEX_ACCESS_TOKEN: 'codex-access', CODEX_HOME: '/private/codex'
  });
  assert.deepEqual(claude, {
    PATH: '/provider/bin', HOME: '/private/home', LANG: 'en_US.UTF-8', TMPDIR: '/private/tmp',
    XDG_CONFIG_HOME: '/private/config', HTTP_PROXY: supplied.HTTP_PROXY, HTTPS_PROXY: supplied.HTTPS_PROXY,
    ALL_PROXY: supplied.ALL_PROXY, http_proxy: supplied.http_proxy, https_proxy: supplied.https_proxy,
    all_proxy: supplied.all_proxy, NO_PROXY: supplied.NO_PROXY, no_proxy: supplied.no_proxy,
    ANTHROPIC_API_KEY: 'anthropic-secret',
    CLAUDE_CONFIG_DIR: '/private/claude', CLAUDE_CODE_OAUTH_TOKEN: 'claude-oauth'
  });
  for (const environment of [codex, claude]) {
    for (const forbidden of ['OPENAI_ORG_ID', 'OPENAI_PROJECT_ID', 'PB_ADMIN_PASSWORD', 'TEST_EMAIL', 'MAESTRO_FORWARD', 'BALANCE_AMOUNT', 'APK_PATH', 'ANDROID_HOME', 'STRIPE_API_KEY', 'UNRELATED_SECRET']) {
      assert.equal(Object.hasOwn(environment, forbidden), false, `${forbidden} must not reach a provider`);
    }
  }
});

test('selectCliGenerationBrain only selects installed CLI brains and ignores REST keys', () => {
  const hasBinary = (binary) => binary === 'claude';
  assert.equal(selectCliGenerationBrain({ AI_BRAIN: 'auto', ANTHROPIC_API_KEY: 'key', OPENAI_API_KEY: 'key' }, hasBinary), 'claude');
  assert.equal(selectCliGenerationBrain({ AI_BRAIN: 'auto' }, (binary) => binary === 'codex'), 'codex');
  assert.equal(selectCliGenerationBrain({ AI_BRAIN: 'codex-cli' }, () => true), 'codex');
  assert.throws(() => selectCliGenerationBrain({ AI_BRAIN: 'anthropic' }, () => true), /unsupported.*CLI generation/i);
  assert.throws(() => selectCliGenerationBrain({ AI_BRAIN: 'claude' }, () => false), /no claude binary/i);
  assert.throws(() => selectCliGenerationBrain({ AI_BRAIN: 'auto' }, () => false), /No CLI generation brain available/i);
});

test('runCliGeneration invokes Codex with isolated stdin, schema, and result output', () => {
  const prompt = 'Generate the grounded Maestro flow.';
  const calls = [];
  const providerInput = {
    PATH: '/provider/bin', HOME: '/provider/home', OPENAI_API_KEY: 'codex-auth', CODEX_ACCESS_TOKEN: 'codex-access',
    OPENAI_ORGANIZATION: 'org-supported', OPENAI_PROJECT: 'project-supported',
    HTTPS_PROXY: 'https://proxy-user:proxy-password@proxy.example.test:8443', no_proxy: 'localhost',
    PB_ADMIN_PASSWORD: 'forbidden-pb-password', TEST_PHONE: '+380 67 123 45 67',
    MAESTRO_FORWARD: 'TEST_PHONE', BALANCE_AMOUNT: '100', APK_PATH: '/private/app.apk',
    ANDROID_HOME: '/private/android', ANTHROPIC_API_KEY: 'forbidden-claude-auth', STRIPE_API_KEY: 'forbidden-stripe-key'
  };
  const output = runCliGeneration(prompt, {
    brain: 'codex',
    env: providerInput,
    now: (() => { let value = 100; return () => value += 25; })(),
    spawnSyncImpl(binary, args, options) {
      const schemaPath = args[args.indexOf('--output-schema') + 1];
      const resultPath = args[args.indexOf('--output-last-message') + 1];
      calls.push({ binary, args, options, schema: fs.readFileSync(schemaPath, 'utf8') });
      fs.writeFileSync(resultPath, JSON.stringify({ yaml: GOOD_FLOW }));
      return { status: 0, stdout: '', stderr: '' };
    }
  });

  assert.deepEqual(output, {
    yaml: GOOD_FLOW.trim(),
    adapter: 'codex',
    elapsedMs: 25,
    outputBytes: Buffer.byteLength(JSON.stringify({ yaml: GOOD_FLOW }))
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].binary, 'codex');
  assert.deepEqual(calls[0].args.slice(0, 9), [
    'exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral',
    '--ignore-user-config', '--ignore-rules', '--output-schema', calls[0].args[8]
  ]);
  assert.equal(calls[0].args.at(-1), '-');
  assert.ok(calls[0].args.includes('--output-last-message'));
  assert.equal(calls[0].args.includes(prompt), false);
  assert.equal(calls[0].options.input, prompt);
  assert.equal(calls[0].options.shell, false);
  assert.deepEqual(calls[0].options.env, {
    PATH: '/provider/bin', HOME: '/provider/home', HTTPS_PROXY: providerInput.HTTPS_PROXY, no_proxy: 'localhost',
    OPENAI_API_KEY: 'codex-auth', OPENAI_ORGANIZATION: 'org-supported', OPENAI_PROJECT: 'project-supported',
    CODEX_ACCESS_TOKEN: 'codex-access'
  });
  assert.match(calls[0].options.cwd, /mobile-maestro-cli-generation-/);
  assert.equal(fs.existsSync(calls[0].options.cwd), false, 'temporary directory is removed after success');
  const schema = JSON.parse(calls[0].schema);
  assert.deepEqual(schema, {
    type: 'object',
    required: ['yaml'],
    additionalProperties: false,
    properties: { yaml: { type: 'string' } }
  });
});

test('runCliGeneration accepts a Claude JSON response from non-interactive stdin', () => {
  let call;
  const output = runCliGeneration('Prompt body', {
    brain: 'claude',
    env: {
      PATH: '/provider/bin', HOME: '/provider/home', ANTHROPIC_API_KEY: 'claude-auth', CLAUDE_CONFIG_DIR: '/provider/claude',
      HTTP_PROXY: 'http://proxy-user:proxy-password@proxy.example.test:8080', NO_PROXY: 'localhost',
      OPENAI_API_KEY: 'forbidden-codex-auth', PB_AGENT_TOKEN: 'forbidden-pb-token', TEST_EMAIL: 'test@example.com',
      MAESTRO_HOME: '/private/maestro', BALANCE_AMOUNT: '100', APK_PATH: '/private/app.apk', ANDROID_SDK_ROOT: '/private/android'
    },
    spawnSyncImpl(binary, args, options) {
      call = { binary, args, options };
      return { status: 0, stdout: JSON.stringify({ yaml: GOOD_FLOW }), stderr: '' };
    }
  });

  assert.equal(output.adapter, 'claude');
  assert.equal(call.binary, 'claude');
  assert.deepEqual(call.args, ['-p']);
  assert.match(call.options.input, /Prompt body/);
  assert.match(call.options.input, /exactly one JSON object/i);
  assert.equal(call.options.shell, false);
  assert.deepEqual(call.options.env, {
    PATH: '/provider/bin', HOME: '/provider/home', HTTP_PROXY: 'http://proxy-user:proxy-password@proxy.example.test:8080',
    NO_PROXY: 'localhost', ANTHROPIC_API_KEY: 'claude-auth', CLAUDE_CONFIG_DIR: '/provider/claude'
  });
  assert.equal(fs.existsSync(call.options.cwd), false, 'temporary directory is removed after success');
});

test('runCliGeneration returns bounded typed errors and removes temp directories', () => {
  const cases = [
    ['timeout', () => ({ error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }) }), /CLI_GENERATION_TIMEOUT/],
    ['maxBuffer overflow', () => ({ error: Object.assign(new Error('stdout maxBuffer length exceeded'), { code: 'ENOBUFS' }) }), /CLI_GENERATION_OUTPUT_TOO_LARGE/],
    ['spawn error', () => ({ error: Object.assign(new Error('not found'), { code: 'ENOENT' }) }), /CLI_GENERATION_SPAWN_ERROR/],
    ['nonzero', () => ({ status: 2, stderr: 'x'.repeat(2000) }), /CLI_GENERATION_NONZERO_EXIT/],
    ['missing result', () => ({ status: 0, stdout: '' }), /CLI_GENERATION_MISSING_RESULT/],
    ['malformed JSON', () => ({ status: 0, stdout: '{' }), /CLI_GENERATION_MALFORMED_JSON/],
    ['missing YAML', () => ({ status: 0, stdout: JSON.stringify({}) }), /CLI_GENERATION_SCHEMA_MISMATCH/],
    ['oversize', () => ({ status: 0, stdout: JSON.stringify({ yaml: 'x'.repeat((2 * 1024 * 1024) + 1) }) }), /CLI_GENERATION_OUTPUT_TOO_LARGE/],
    ['implausible YAML', () => ({ status: 0, stdout: JSON.stringify({ yaml: 'not a Maestro flow' }) }), /CLI_GENERATION_IMPLAUSIBLE_YAML/]
  ];

  for (const [name, response, expected] of cases) {
    let temporaryCwd;
    assert.throws(() => runCliGeneration('secret prompt content', {
      brain: 'claude',
      env: {},
      spawnSyncImpl(_binary, _args, options) {
        temporaryCwd = options.cwd;
        return response();
      }
    }), (error) => {
      assert.match(error.message, expected, name);
      assert.ok(error.message.length <= 600, name);
      assert.equal(error.message.includes('secret prompt content'), false, name);
      return true;
    });
    assert.equal(fs.existsSync(temporaryCwd), false, `${name}: temporary directory is removed`);
  }
});

test('provider stderr and generation manifest reasons redact secret-shaped diagnostics', () => {
  const rawJwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEyMyJ9.rawJwtSignature123';
  const secrets = [
    'provider-auth', 'provider-password', 'client-secret', 'bearer-tail-secret',
    'basic-tail-secret', rawJwt, 'proxy-password', 'user@example.com'
  ];
  const stderr = [
    'Authorization: Negotiate provider-auth',
    'password=provider-password client_secret="client-secret" email=user@example.com',
    `token=Bearer bearer-tail-secret auth_token=Basic basic-tail-secret jwt=${rawJwt}`,
    'proxy=https://proxy-user:proxy-password@proxy.example.test:8443'
  ].join('\n');
  assert.throws(() => runCliGeneration('prompt', {
    brain: 'claude',
    env: {},
    spawnSyncImpl: () => ({ status: 3, stderr })
  }), (error) => {
    assert.match(error.message, /CLI_GENERATION_NONZERO_EXIT/);
    for (const secret of secrets) {
      assert.equal(error.message.includes(secret), false);
    }
    return true;
  });

  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'generation-task.md');
    fs.writeFileSync(promptPath, 'generation prompt');
    assert.throws(() => generateFlow({
      promptPath,
      outPath: path.join(directory, 'flow.yaml'),
      brain: 'claude',
      runCliGenerationImpl: (prompt, options) => runCliGeneration(prompt, {
        ...options,
        spawnSyncImpl: () => ({ status: 3, stderr })
      })
    }));
    const manifest = fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8');
    for (const secret of secrets) {
      assert.equal(manifest.includes(secret), false);
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('private temporary cleanup preserves a primary typed failure and explicitly fails alone', () => {
  let primaryDirectory;
  assert.throws(() => runCliGeneration('prompt', {
    brain: 'claude',
    env: {},
    spawnSyncImpl(_binary, _args, options) {
      primaryDirectory = options.cwd;
      return { status: 7, stderr: 'token=primary-token' };
    },
    rmSyncImpl() { throw Object.assign(new Error('cleanup password=cleanup-password'), { code: 'EACCES' }); }
  }), (error) => {
    assert.match(error.message, /CLI_GENERATION_NONZERO_EXIT/);
    assert.doesNotMatch(error.message, /TEMP_CLEANUP_FAILED/);
    assert.match(error.cleanupDiagnostic, /cleanup failed/i);
    assert.doesNotMatch(error.cleanupDiagnostic, /cleanup-password/);
    return true;
  });
  fs.rmSync(primaryDirectory, { recursive: true, force: true });

  let successfulDirectory;
  assert.throws(() => runCliGeneration('prompt', {
    brain: 'claude',
    env: {},
    spawnSyncImpl(_binary, _args, options) {
      successfulDirectory = options.cwd;
      return { status: 0, stdout: JSON.stringify({ yaml: GOOD_FLOW }), stderr: '' };
    },
    rmSyncImpl() { throw Object.assign(new Error('cleanup token=cleanup-token'), { code: 'EACCES' }); }
  }), (error) => {
    assert.match(error.message, /CLI_GENERATION_TEMP_CLEANUP_FAILED/);
    assert.doesNotMatch(error.message, /cleanup-token/);
    assert.ok(error.message.length <= 600);
    return true;
  });
  fs.rmSync(successfulDirectory, { recursive: true, force: true });
});

test('generation manifests retain the primary failure and a bounded sanitized cleanup diagnostic', () => {
  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'generation-task.md');
    fs.writeFileSync(promptPath, 'generation prompt');
    const failure = new Error('CLI_GENERATION_TIMEOUT: provider timed out');
    Object.defineProperty(failure, 'cleanupDiagnostic', {
      value: 'Private generation temporary-directory cleanup failed: password=cleanup-password',
      enumerable: false
    });
    assert.throws(() => generateFlow({
      promptPath,
      outPath: path.join(directory, 'flow.yaml'),
      brain: 'claude',
      runCliGenerationImpl: () => { throw failure; }
    }), /CLI_GENERATION_TIMEOUT/);
    const reason = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8')).generation.reason;
    assert.match(reason, /CLI_GENERATION_TIMEOUT/);
    assert.match(reason, /Cleanup diagnostic:/);
    assert.doesNotMatch(reason, /cleanup-password/);
    assert.ok(reason.length <= 500);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Codex validates structured result files and cleans up after failures', () => {
  let temporaryCwd;
  assert.throws(() => runCliGeneration('prompt', {
    brain: 'codex',
    env: {},
    spawnSyncImpl(_binary, _args, options) {
      temporaryCwd = options.cwd;
      return { status: 0, stdout: '' };
    }
  }), /CLI_GENERATION_MISSING_RESULT/);
  assert.equal(fs.existsSync(temporaryCwd), false);
});

test('Codex rejects an oversized result file before parsing it', () => {
  let temporaryCwd;
  assert.throws(() => runCliGeneration('prompt', {
    brain: 'codex',
    env: {},
    spawnSyncImpl(_binary, args, options) {
      temporaryCwd = options.cwd;
      const resultPath = args[args.indexOf('--output-last-message') + 1];
      fs.writeFileSync(resultPath, Buffer.alloc((2 * 1024 * 1024) + 1, 0x20));
      return { status: 0, stdout: '', stderr: '' };
    }
  }), /CLI_GENERATION_OUTPUT_TOO_LARGE/);
  assert.equal(fs.existsSync(temporaryCwd), false);
});

test('temporary directory is removed when private-permission setup fails', () => {
  let temporaryCwd;
  assert.throws(() => runCliGeneration('prompt', {
    brain: 'codex',
    env: {},
    chmodSyncImpl(directory) {
      temporaryCwd = directory;
      throw Object.assign(new Error('chmod denied'), { code: 'EACCES' });
    },
    spawnSyncImpl() {
      assert.fail('spawn must not run after chmod failure');
    }
  }), /chmod denied/);
  assert.equal(fs.existsSync(temporaryCwd), false);
});

test('generateFlow writes a structured success manifest only after validated generation', () => {
  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'generation-task.md');
    const outPath = path.join(directory, 'flow.yaml');
    fs.writeFileSync(promptPath, 'generation prompt');
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ runId: 'run-1' }));

    generateFlow({
      promptPath,
      outPath,
      brain: 'codex',
      now: () => new Date('2026-08-07T12:00:00.000Z'),
      runCliGenerationImpl: () => ({ yaml: GOOD_FLOW.trim(), adapter: 'codex', elapsedMs: 19, outputBytes: 77 })
    });

    assert.equal(fs.readFileSync(outPath, 'utf8'), GOOD_FLOW);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.generation, {
      status: 'passed',
      adapter: 'codex',
      elapsedMs: 19,
      outputBytes: 77,
      reason: null,
      targetPath: outPath,
      targetSha256: createHash('sha256').update(GOOD_FLOW).digest('hex'),
      completedAt: '2026-08-07T12:00:00.000Z'
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('generateFlow records failure and preserves a pre-existing target byte-for-byte', () => {
  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'generation-task.md');
    const outPath = path.join(directory, 'flow.yaml');
    const original = 'existing bytes\r\n';
    fs.writeFileSync(promptPath, 'generation prompt');
    fs.writeFileSync(outPath, original);
    fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify({ runId: 'run-2' }));

    assert.throws(() => generateFlow({
      promptPath,
      outPath,
      brain: 'claude',
      now: () => new Date('2026-08-07T12:00:01.000Z'),
      runCliGenerationImpl: () => { throw new Error('CLI_GENERATION_MALFORMED_JSON: claude final structured output is not valid JSON.'); }
    }), /CLI_GENERATION_MALFORMED_JSON/);

    assert.equal(fs.readFileSync(outPath, 'utf8'), original);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.generation, {
      status: 'failed',
      adapter: 'claude',
      elapsedMs: 0,
      outputBytes: null,
      reason: 'CLI_GENERATION_MALFORMED_JSON: claude final structured output is not valid JSON.',
      targetPath: outPath,
      targetSha256: null,
      completedAt: '2026-08-07T12:00:01.000Z'
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('generateFlow creates a minimal adjacent manifest for --spec-style generation', () => {
  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'flow-spec.md');
    const outPath = path.join(directory, 'flow.yaml');
    fs.writeFileSync(promptPath, 'spec prompt');

    generateFlow({
      promptPath,
      outPath,
      sourceKind: 'spec',
      brain: 'codex',
      now: () => new Date('2026-08-07T12:00:02.000Z'),
      runCliGenerationImpl: () => ({ yaml: GOOD_FLOW.trim(), adapter: 'codex', elapsedMs: 9, outputBytes: 55 })
    });

    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    assert.equal(manifest.sourceKind, 'spec');
    assert.equal(manifest.specPath, promptPath);
    assert.equal(manifest.generation.status, 'passed');
    assert.equal(fs.readFileSync(outPath, 'utf8'), GOOD_FLOW);
    assert.equal(fs.readdirSync(directory).some((name) => name.includes('.manifest.json.') && name.endsWith('.tmp')), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('generateFlow creates a minimal failed manifest when generation fails and none exists', () => {
  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'generation-task.md');
    const outPath = path.join(directory, 'flow.yaml');
    fs.writeFileSync(promptPath, 'generation prompt');

    assert.throws(() => generateFlow({
      promptPath,
      outPath,
      brain: 'claude',
      now: () => new Date('2026-08-07T12:00:02.500Z'),
      runCliGenerationImpl: () => { throw new Error('CLI_GENERATION_TIMEOUT: primary timeout'); }
    }), /CLI_GENERATION_TIMEOUT: primary timeout/);

    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    assert.equal(manifest.sourceKind, 'task');
    assert.equal(manifest.taskPath, promptPath);
    assert.equal(manifest.generation.status, 'failed');
    assert.equal(manifest.generation.reason, 'CLI_GENERATION_TIMEOUT: primary timeout');
    assert.equal(fs.existsSync(outPath), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('corrupt manifest fails a successful generation closed and records the evidence failure', () => {
  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'generation-task.md');
    const outPath = path.join(directory, 'flow.yaml');
    const original = Buffer.from('existing target\n');
    fs.writeFileSync(promptPath, 'generation prompt');
    fs.writeFileSync(outPath, original);
    fs.writeFileSync(path.join(directory, 'manifest.json'), '{not-json');

    assert.throws(() => generateFlow({
      promptPath,
      outPath,
      brain: 'codex',
      now: () => new Date('2026-08-07T12:00:03.000Z'),
      runCliGenerationImpl: () => ({ yaml: GOOD_FLOW.trim(), adapter: 'codex', elapsedMs: 4, outputBytes: 44 })
    }), /GENERATION_MANIFEST_INVALID/);

    assert.deepEqual(fs.readFileSync(outPath), original);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    assert.equal(manifest.generation.status, 'failed');
    assert.match(manifest.generation.reason, /GENERATION_MANIFEST_INVALID/);
    assert.match(manifest.manifestRecovery.reason, /invalid/i);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('corrupt manifest is recovered with the primary generation failure', () => {
  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'generation-task.md');
    const outPath = path.join(directory, 'flow.yaml');
    fs.writeFileSync(promptPath, 'generation prompt');
    fs.writeFileSync(path.join(directory, 'manifest.json'), '[]');

    assert.throws(() => generateFlow({
      promptPath,
      outPath,
      brain: 'claude',
      now: () => new Date('2026-08-07T12:00:04.000Z'),
      runCliGenerationImpl: () => { throw new Error('CLI_GENERATION_TIMEOUT: primary timeout'); }
    }), /CLI_GENERATION_TIMEOUT: primary timeout/);

    assert.equal(fs.existsSync(outPath), false);
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
    assert.equal(manifest.generation.status, 'failed');
    assert.equal(manifest.generation.reason, 'CLI_GENERATION_TIMEOUT: primary timeout');
    assert.match(manifest.manifestRecovery.reason, /object/i);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function unwritableManifestFs() {
  return new Proxy(fs, {
    get(target, property, receiver) {
      if (property === 'renameSync') {
        return (source, destination) => {
          if (path.basename(destination) === 'manifest.json') {
            throw Object.assign(new Error('manifest rename denied'), { code: 'EACCES' });
          }
          return target.renameSync(source, destination);
        };
      }
      return Reflect.get(target, property, receiver);
    }
  });
}

test('unwritable manifest blocks successful target replacement with a bounded combined error', () => {
  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'generation-task.md');
    const outPath = path.join(directory, 'flow.yaml');
    const original = Buffer.from('existing target\r\n');
    const originalManifest = JSON.stringify({ runId: 'run-3' });
    fs.writeFileSync(promptPath, 'generation prompt');
    fs.writeFileSync(outPath, original);
    fs.writeFileSync(path.join(directory, 'manifest.json'), originalManifest);

    assert.throws(() => generateFlow({
      promptPath,
      outPath,
      brain: 'codex',
      manifestFs: unwritableManifestFs(),
      runCliGenerationImpl: () => ({ yaml: GOOD_FLOW.trim(), adapter: 'codex', elapsedMs: 5, outputBytes: 45 })
    }), (error) => {
      assert.match(error.message, /GENERATION_MANIFEST_EVIDENCE_FAILED/);
      assert.match(error.message, /GENERATION_MANIFEST_WRITE_FAILED/);
      assert.ok(error.message.length <= 600);
      return true;
    });
    assert.deepEqual(fs.readFileSync(outPath), original);
    assert.equal(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'), originalManifest);
    assert.equal(fs.readdirSync(directory).some((name) => name.includes('.manifest.json.') && name.endsWith('.tmp')), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('unwritable manifest reports primary generation failure plus evidence failure', () => {
  const directory = temporaryDirectory();
  try {
    const promptPath = path.join(directory, 'generation-task.md');
    const outPath = path.join(directory, 'flow.yaml');
    const original = Buffer.from('existing target\n');
    const originalManifest = JSON.stringify({ runId: 'run-4' });
    fs.writeFileSync(promptPath, 'generation prompt');
    fs.writeFileSync(outPath, original);
    fs.writeFileSync(path.join(directory, 'manifest.json'), originalManifest);

    assert.throws(() => generateFlow({
      promptPath,
      outPath,
      brain: 'claude',
      manifestFs: unwritableManifestFs(),
      runCliGenerationImpl: () => { throw new Error('CLI_GENERATION_NONZERO_EXIT: primary failure'); }
    }), (error) => {
      assert.match(error.message, /GENERATION_MANIFEST_EVIDENCE_FAILED/);
      assert.match(error.message, /CLI_GENERATION_NONZERO_EXIT: primary failure/);
      assert.match(error.message, /GENERATION_MANIFEST_WRITE_FAILED/);
      assert.ok(error.message.length <= 600);
      return true;
    });
    assert.deepEqual(fs.readFileSync(outPath), original);
    assert.equal(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'), originalManifest);
    assert.equal(fs.readdirSync(directory).some((name) => name.includes('.manifest.json.') && name.endsWith('.tmp')), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
