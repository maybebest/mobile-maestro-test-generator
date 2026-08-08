// Isolated, deterministic adapter for CLI-only Maestro generation. This deliberately
// does not share the broader AI-client selection logic because import/heal still
// support REST and in-session brains.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { hasBinary } from '../../lib/env.mjs';
import { redactArtifactDiagnostic } from './artifact-redactor.mjs';
import { isPlausibleMaestroYaml } from './maestro-yaml.mjs';

export const CLI_GENERATION_TIMEOUT_MS = 180_000;
export const CLI_GENERATION_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;

const CODEX_OUTPUT_SCHEMA = {
  type: 'object',
  required: ['yaml'],
  additionalProperties: false,
  properties: { yaml: { type: 'string' } }
};

const CLAUDE_JSON_INSTRUCTION = [
  '',
  'Return exactly one JSON object with this shape and no surrounding prose:',
  '{"yaml":"<complete Maestro YAML flow>"}'
].join('\n');

const BASE_PROVIDER_ENV_KEYS = Object.freeze([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TERM',
  'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'LC_CTYPE',
  'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_DATA_HOME',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy',
  'NO_PROXY', 'no_proxy'
]);

const PROVIDER_ENV_KEYS = Object.freeze({
  codex: Object.freeze([
    'OPENAI_API_KEY', 'OPENAI_ORGANIZATION', 'OPENAI_PROJECT', 'OPENAI_BASE_URL',
    'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'CODEX_HOME'
  ]),
  claude: Object.freeze([
    'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
    'CLAUDE_CONFIG_DIR', 'CLAUDE_CODE_OAUTH_TOKEN'
  ])
});

export class CliGenerationError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'CliGenerationError';
    this.code = code;
  }
}

function failure(code, message) {
  return new CliGenerationError(code, message);
}

function normalizeBrain(value) {
  const normalized = String(value ?? 'auto').trim().toLowerCase();
  if (normalized === 'claude' || normalized === 'claude-cli') {
    return 'claude';
  }
  if (normalized === 'codex' || normalized === 'codex-cli') {
    return 'codex';
  }
  return normalized || 'auto';
}

// Provider CLIs execute generated prompts, so they receive only tool/runtime
// essentials plus the selected provider's own auth/configuration. In particular,
// this prevents app fixtures, Android state, Maestro forwarding, and other API keys
// from becoming provider-visible process environment.
export function createCliProviderEnvironment(env = process.env, brain) {
  const adapter = normalizeBrain(brain);
  if (adapter !== 'claude' && adapter !== 'codex') {
    throw new TypeError('Provider environment brain must be claude or codex.');
  }
  const allowed = [...BASE_PROVIDER_ENV_KEYS, ...PROVIDER_ENV_KEYS[adapter]];
  return Object.fromEntries(allowed.flatMap((key) => (
    typeof env[key] === 'string' && env[key] !== '' ? [[key, env[key]]] : []
  )));
}

// Pure selection for generation only. It intentionally ignores API keys and the
// in-session agent so the resulting invocation is reproducible outside this process.
export function selectCliGenerationBrain(env = process.env, hasBinaryFn = hasBinary) {
  const requested = normalizeBrain(env.AI_BRAIN);
  if (requested !== 'auto' && requested !== 'claude' && requested !== 'codex') {
    throw failure('CLI_GENERATION_UNSUPPORTED_BRAIN', `Unsupported CLI generation brain: ${requested}. Use auto, claude, or codex.`);
  }

  if (requested === 'claude' || requested === 'codex') {
    if (!hasBinaryFn(requested, env)) {
      throw failure('CLI_GENERATION_BINARY_MISSING', `Requested ${requested} CLI generation but no ${requested} binary is on PATH.`);
    }
    return requested;
  }

  if (hasBinaryFn('claude', env)) {
    return 'claude';
  }
  if (hasBinaryFn('codex', env)) {
    return 'codex';
  }
  throw failure('CLI_GENERATION_BINARY_MISSING', 'No CLI generation brain available: install claude or codex, or choose an installed CLI with --brain.');
}

function timestampMs(now) {
  const value = now();
  const milliseconds = value instanceof Date ? value.getTime() : Number(value);
  if (!Number.isFinite(milliseconds)) {
    throw new TypeError('The generation clock must return a Date or finite millisecond timestamp.');
  }
  return milliseconds;
}

function assertSpawnSucceeded(adapter, result, timeoutMs) {
  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      throw failure('CLI_GENERATION_TIMEOUT', `${adapter} timed out after ${timeoutMs}ms.`);
    }
    if (result.error.code === 'ENOBUFS' || /maxBuffer/i.test(result.error.message ?? '')) {
      throw failure('CLI_GENERATION_OUTPUT_TOO_LARGE', `${adapter} output exceeded the ${CLI_GENERATION_MAX_OUTPUT_BYTES}-byte process buffer.`);
    }
    throw failure('CLI_GENERATION_SPAWN_ERROR', `${adapter} could not start: ${redactArtifactDiagnostic(result.error.code ?? result.error.message, 300)}.`);
  }
  if (result.status !== 0) {
    const detail = redactArtifactDiagnostic(result.stderr, 300);
    throw failure('CLI_GENERATION_NONZERO_EXIT', `${adapter} exited with status ${result.status ?? 'unknown'}${detail ? `: ${detail}` : ''}.`);
  }
}

function parseStructuredOutput(adapter, output) {
  const bytes = Buffer.byteLength(output);
  if (bytes > CLI_GENERATION_MAX_OUTPUT_BYTES) {
    throw failure('CLI_GENERATION_OUTPUT_TOO_LARGE', `${adapter} final structured output exceeds ${CLI_GENERATION_MAX_OUTPUT_BYTES} bytes.`);
  }

  let parsed;
  try {
    parsed = JSON.parse(output);
  } catch {
    throw failure('CLI_GENERATION_MALFORMED_JSON', `${adapter} final structured output is not valid JSON.`);
  }
  const keys = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed) : [];
  if (keys.length !== 1 || keys[0] !== 'yaml' || typeof parsed.yaml !== 'string' || !parsed.yaml.trim()) {
    throw failure('CLI_GENERATION_SCHEMA_MISMATCH', `${adapter} final structured output must be exactly {"yaml":"..."} with nonempty yaml.`);
  }
  const yaml = parsed.yaml.trim();
  if (!isPlausibleMaestroYaml(yaml)) {
    throw failure('CLI_GENERATION_IMPLAUSIBLE_YAML', `${adapter} returned yaml that is not a plausible Maestro flow.`);
  }
  return { yaml, outputBytes: bytes };
}

function readCodexResult(resultPath) {
  if (!fs.existsSync(resultPath)) {
    throw failure('CLI_GENERATION_MISSING_RESULT', 'codex produced no final structured result.');
  }
  let descriptor;
  try {
    descriptor = fs.openSync(resultPath, 'r');
    const stat = fs.fstatSync(descriptor);
    if (!stat.isFile()) {
      throw failure('CLI_GENERATION_MISSING_RESULT', 'codex final structured result is not a regular file.');
    }
    if (stat.size > CLI_GENERATION_MAX_OUTPUT_BYTES) {
      throw failure('CLI_GENERATION_OUTPUT_TOO_LARGE', `codex final structured output exceeds ${CLI_GENERATION_MAX_OUTPUT_BYTES} bytes.`);
    }

    // Use a fixed ceiling rather than readFileSync(path): even if the file grows
    // between fstat and read, process memory remains bounded and the extra byte
    // proves the result crossed the contract limit.
    const buffer = Buffer.allocUnsafe(CLI_GENERATION_MAX_OUTPUT_BYTES + 1);
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const count = fs.readSync(descriptor, buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (count === 0) break;
      bytesRead += count;
    }
    if (bytesRead > CLI_GENERATION_MAX_OUTPUT_BYTES) {
      throw failure('CLI_GENERATION_OUTPUT_TOO_LARGE', `codex final structured output exceeds ${CLI_GENERATION_MAX_OUTPUT_BYTES} bytes.`);
    }
    return buffer.subarray(0, bytesRead).toString('utf8');
  } catch (error) {
    if (error instanceof CliGenerationError) {
      throw error;
    }
    throw failure('CLI_GENERATION_MISSING_RESULT', `codex final structured result could not be read: ${redactArtifactDiagnostic(error.code ?? error.message, 300)}.`);
  } finally {
    if (descriptor !== undefined) {
      try {
        fs.closeSync(descriptor);
      } catch {
        // The read outcome is authoritative; cleanup cannot expose result contents.
      }
    }
  }
}

// Runs one CLI in a private empty directory. `spawnSyncImpl` is injectable so every
// process contract can be tested without executing a real provider CLI.
export function runCliGeneration(prompt, {
  brain,
  env = process.env,
  timeoutMs = CLI_GENERATION_TIMEOUT_MS,
  spawnSyncImpl = spawnSync,
  chmodSyncImpl = fs.chmodSync,
  rmSyncImpl = fs.rmSync,
  now = Date.now
} = {}) {
  const adapter = normalizeBrain(brain);
  if (adapter !== 'claude' && adapter !== 'codex') {
    throw failure('CLI_GENERATION_UNSUPPORTED_BRAIN', `Unsupported CLI generation brain: ${adapter}. Use claude or codex.`);
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError('timeoutMs must be a positive integer.');
  }
  if (typeof prompt !== 'string' || !prompt.trim()) {
    throw new TypeError('Generation prompt must be a nonempty string.');
  }

  const startedAt = timestampMs(now);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-maestro-cli-generation-'));
  const providerEnvironment = createCliProviderEnvironment(env, adapter);
  let primaryError;
  try {
    chmodSyncImpl(directory, 0o700);
    let result;
    let finalOutput;
    if (adapter === 'codex') {
      const schemaPath = path.join(directory, 'output-schema.json');
      const resultPath = path.join(directory, 'result.json');
      fs.writeFileSync(schemaPath, JSON.stringify(CODEX_OUTPUT_SCHEMA), { encoding: 'utf8', mode: 0o600 });
      result = spawnSyncImpl('codex', [
        'exec', '--skip-git-repo-check', '--sandbox', 'read-only', '--ephemeral',
        '--ignore-user-config', '--ignore-rules', '--output-schema', schemaPath,
        '--output-last-message', resultPath, '-'
      ], {
        cwd: directory,
        env: providerEnvironment,
        input: prompt,
        shell: false,
        encoding: 'utf8',
        maxBuffer: CLI_GENERATION_MAX_OUTPUT_BYTES,
        timeout: timeoutMs,
        killSignal: 'SIGKILL'
      });
      assertSpawnSucceeded(adapter, result, timeoutMs);
      finalOutput = readCodexResult(resultPath);
    } else {
      result = spawnSyncImpl('claude', ['-p'], {
        cwd: directory,
        env: providerEnvironment,
        input: `${prompt}${CLAUDE_JSON_INSTRUCTION}`,
        shell: false,
        encoding: 'utf8',
        maxBuffer: CLI_GENERATION_MAX_OUTPUT_BYTES,
        timeout: timeoutMs,
        killSignal: 'SIGKILL'
      });
      assertSpawnSucceeded(adapter, result, timeoutMs);
      finalOutput = String(result.stdout ?? '');
      if (!finalOutput) {
        throw failure('CLI_GENERATION_MISSING_RESULT', 'claude produced no final structured result.');
      }
    }

    const parsed = parseStructuredOutput(adapter, finalOutput);
    return { ...parsed, adapter, elapsedMs: Math.max(0, timestampMs(now) - startedAt) };
  } catch (error) {
    primaryError = error;
    throw error;
  } finally {
    try {
      rmSyncImpl(directory, { recursive: true, force: true });
    } catch (cleanupError) {
      const cleanupDiagnostic = redactArtifactDiagnostic(
        `Private generation temporary-directory cleanup failed: ${cleanupError?.code ?? cleanupError?.message ?? cleanupError}`,
        300
      );
      if (primaryError) {
        // Retain the typed provider failure as the thrown outcome while making the
        // cleanup issue available to the manifest/CLI reporter as safe evidence.
        try {
          Object.defineProperty(primaryError, 'cleanupDiagnostic', {
            value: cleanupDiagnostic,
            enumerable: false,
            configurable: true
          });
        } catch {
          // A frozen foreign error still must not let cleanup replace the primary
          // provider outcome. Native CliGenerationError instances are extensible.
        }
      } else {
        throw failure('CLI_GENERATION_TEMP_CLEANUP_FAILED', cleanupDiagnostic);
      }
    }
  }
}
