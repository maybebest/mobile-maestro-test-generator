// AI brain abstraction — ported from the web framework, retargeted to emit Maestro
// YAML flows instead of Playwright TypeScript. Selection precedence (highest first),
// overridable by env AI_BRAIN (auto|anthropic|openai|claude-cli|codex-cli):
//   1. ANTHROPIC_API_KEY set (env or .env) -> 'anthropic'   (Anthropic Messages REST API)
//   2. OPENAI_API_KEY set (env or .env)    -> 'openai'      (OpenAI Chat Completions)
//   3. `claude` binary on PATH             -> 'claude-cli'
//   4. `codex` binary on PATH              -> 'codex-cli'
//   5. otherwise                           -> 'none'
// selectBrain is pure (reads env + PATH only). The env primitives live in
// scripts/lib/env.mjs and are re-exported here so callers can import either place.

import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import { hasBinary, keySource, parseDotEnv, resolveEnv } from '../../lib/env.mjs';
import { isPlausibleMaestroYaml } from './maestro-yaml.mjs';

export { hasBinary, keySource, parseDotEnv, resolveEnv };

export const BRAIN_KINDS = ['anthropic', 'openai', 'claude-cli', 'codex-cli', 'agent', 'none'];

// Anthropic aliases are the canonical model ids — no date suffix.
const DEFAULT_ANTHROPIC_MODEL = 'claude-opus-4-8';
// Dated OpenAI snapshot instead of the floating "gpt-4o" alias, for reproducibility.
const DEFAULT_OPENAI_MODEL = 'gpt-4o-2024-11-20';
const DEFAULT_ANTHROPIC_MAX_TOKENS = 16000;
const DEFAULT_OPENAI_MAX_TOKENS = 16000;
const DEFAULT_BRAIN_TIMEOUT_MS = 120000;
const MAX_HTTP_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 30000;

// Output contract for single-shot REST brains. The generation task file is written
// for interactive coding agents; a single REST completion cannot run commands, so the
// envelope pins what the response must be: exactly one fenced yaml block, grounded in
// the captured UI-hierarchy evidence.
export const REST_OUTPUT_CONTRACT = `You are generating a Maestro mobile test flow (YAML) in a single, non-interactive API call.

Output contract (mandatory):
- Respond with EXACTLY ONE fenced \`\`\`yaml code block containing the COMPLETE contents of the Maestro flow file.
- No commentary before or after the code block. No other fenced code blocks of any kind.
- The flow MUST begin with the YAML config document (\`appId: <id>\`) followed by \`---\`, then the ordered list of Maestro commands.
- The task below was written for interactive coding agents. Its numbered steps that say to run commands (npm run ..., maestro ...) are for those agents only — you cannot run commands. IGNORE the run-command steps and produce the final file contents instead.
- Ground every selector in the UI discovery evidence included in the task. NEVER invent resource-ids, text, or accessibility labels that are not evidenced by the task content.
- Prefer id selectors (\`id: <resource-id>\`) over text; NEVER use index- or point/coordinate-based selectors.
- Reference reusable per-screen subflows in flows/_screens/ via \`runFlow\` when the task lists them; do not inline raw selectors that belong to a screen subflow.
- Follow every other rule in the task (spec header comment, tags, AC-id step labels, exactly one final assertion).`;

// Pure: returns the chosen brain descriptor without any network/process side effects.
export function selectBrain(env = process.env, { hasBinary: hasBinaryFn = hasBinary } = {}) {
  const forced = (env.AI_BRAIN ?? 'auto').trim().toLowerCase();
  const anthropicKey = (env.ANTHROPIC_API_KEY ?? '').trim();
  const openaiKey = (env.OPENAI_API_KEY ?? '').trim();
  const anthropicModel = (env.AI_ANTHROPIC_MODEL ?? '').trim() || DEFAULT_ANTHROPIC_MODEL;
  const openaiModel = (env.AI_OPENAI_MODEL ?? '').trim() || DEFAULT_OPENAI_MODEL;

  const anthropic = () => ({ kind: 'anthropic', label: 'Anthropic Messages API', model: anthropicModel });
  const openai = () => ({ kind: 'openai', label: 'OpenAI Chat Completions API', model: openaiModel });
  const claudeCli = () => ({ kind: 'claude-cli', label: 'Claude Code CLI (claude)' });
  const codexCli = () => ({ kind: 'codex-cli', label: 'Codex CLI (codex)' });
  const agent = () => ({ kind: 'agent', label: 'In-session Claude Code agent (no API key)' });
  const none = () => ({ kind: 'none', label: 'No AI brain available' });

  if (forced === 'anthropic') {
    if (!anthropicKey) {
      throw new Error('AI_BRAIN=anthropic but ANTHROPIC_API_KEY is not set (environment or .env). Set the key or unset AI_BRAIN.');
    }
    return anthropic();
  }
  if (forced === 'openai') {
    if (!openaiKey) {
      throw new Error('AI_BRAIN=openai but OPENAI_API_KEY is not set (environment or .env). Set the key or unset AI_BRAIN.');
    }
    return openai();
  }
  if (forced === 'claude-cli' || forced === 'claude') {
    if (!hasBinaryFn('claude', env)) {
      throw new Error(`AI_BRAIN=${forced} but no claude binary is on PATH. Install the Claude Code CLI or unset AI_BRAIN.`);
    }
    return claudeCli();
  }
  if (forced === 'codex-cli' || forced === 'codex') {
    if (!hasBinaryFn('codex', env)) {
      throw new Error(`AI_BRAIN=${forced} but no codex binary is on PATH. Install the Codex CLI or unset AI_BRAIN.`);
    }
    return codexCli();
  }
  // The in-session Claude Code agent acts as the brain: the pipeline builds the
  // grounded task and hands it off (the agent authors the flow at the target). Must be
  // explicitly forced — it is never auto-selected because it needs an orchestrating agent.
  if (forced === 'agent') {
    return agent();
  }

  if (forced !== 'auto' && forced !== '') {
    throw new Error(`Unsupported AI_BRAIN value: ${forced}. Use one of auto|anthropic|openai|claude-cli|codex-cli|agent (claude/codex are accepted aliases).`);
  }

  if (anthropicKey) {
    return anthropic();
  }
  if (openaiKey) {
    return openai();
  }
  if (hasBinaryFn('claude', env)) {
    return claudeCli();
  }
  if (hasBinaryFn('codex', env)) {
    return codexCli();
  }

  return none();
}

function positiveInt(value) {
  const parsed = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

// Selects the brain and executes it, returning { text, brain, usage }.
export async function runBrain(prompt, {
  env = process.env,
  signal,
  fetchImpl = fetch,
  spawnSyncImpl = spawnSync,
  hasBinary: hasBinaryFn = hasBinary,
  sleep = delay,
  systemPrompt = REST_OUTPUT_CONTRACT
} = {}) {
  const brain = selectBrain(env, { hasBinary: hasBinaryFn });
  const timeoutMs = positiveInt(env.AI_BRAIN_TIMEOUT_MS) ?? DEFAULT_BRAIN_TIMEOUT_MS;
  const effectiveSignal = signal ?? AbortSignal.timeout(timeoutMs);

  switch (brain.kind) {
    case 'anthropic': {
      const { text, usage } = await runAnthropic(prompt, { env, model: brain.model, signal: effectiveSignal, fetchImpl, sleep, systemPrompt });
      return { text, brain, usage };
    }
    case 'openai': {
      const { text, usage } = await runOpenai(prompt, { env, model: brain.model, signal: effectiveSignal, fetchImpl, sleep, systemPrompt });
      return { text, brain, usage };
    }
    case 'claude-cli':
      return { text: runCliBrain('claude', ['-p', prompt], { signal, timeoutMs, spawnSyncImpl }), brain };
    case 'codex-cli':
      return { text: runCliBrain('codex', ['exec', prompt], { signal, timeoutMs, spawnSyncImpl }), brain };
    case 'agent':
      throw new Error('AI_BRAIN=agent is fulfilled by the in-session Claude Code agent, not runBrain. Use `npm run ai:brain:generate` (it hands the task to the agent).');
    default:
      throw new Error('No AI brain available: set ANTHROPIC_API_KEY or OPENAI_API_KEY (environment or .env), or install the claude or codex CLI.');
  }
}

function isRetryableStatus(status) {
  return status === 429 || status >= 500;
}

function retryDelayMs(response, attempt) {
  const retryAfter = response.headers?.get?.('retry-after');
  if (retryAfter) {
    const seconds = Number.parseInt(String(retryAfter).trim(), 10);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
    }
  }
  return 1000 * 2 ** attempt;
}

async function fetchWithRetry(url, init, { provider, fetchImpl, sleep }) {
  let attempt = 0;
  for (;;) {
    const response = await fetchImpl(url, init);
    if (response.ok || !isRetryableStatus(response.status) || attempt >= MAX_HTTP_RETRIES) {
      return response;
    }
    const delayMs = retryDelayMs(response, attempt);
    console.error(`[ai-client] ${provider} returned HTTP ${response.status}; retry ${attempt + 1}/${MAX_HTTP_RETRIES} in ${delayMs}ms.`);
    await sleep(delayMs);
    attempt += 1;
  }
}

function logUsage(kind, model, inputTokens, outputTokens) {
  console.error(`[ai-client] ${kind} model=${model} input_tokens=${inputTokens ?? 'n/a'} output_tokens=${outputTokens ?? 'n/a'}`);
}

async function runAnthropic(prompt, { env, model, signal, fetchImpl, sleep, systemPrompt }) {
  const maxTokens = positiveInt(env.ANTHROPIC_MAX_TOKENS) ?? DEFAULT_ANTHROPIC_MAX_TOKENS;
  const response = await fetchWithRetry('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json'
    },
    body: JSON.stringify({ model, max_tokens: maxTokens, system: systemPrompt, messages: [{ role: 'user', content: prompt }] }),
    signal
  }, { provider: 'Anthropic', fetchImpl, sleep });

  await assertOk(response, 'Anthropic');
  const data = await response.json();

  if (data?.stop_reason === 'max_tokens') {
    throw new Error(`Anthropic response was truncated (stop_reason=max_tokens at max_tokens=${maxTokens}). Raise ANTHROPIC_MAX_TOKENS and re-run; no file was written.`);
  }
  if (data?.stop_reason === 'refusal') {
    throw new Error('Anthropic refused to generate (stop_reason=refusal). Inspect the generation task; no file was written.');
  }

  const text = Array.isArray(data?.content)
    ? data.content.filter((block) => block?.type === 'text' || typeof block?.text === 'string').map((block) => block.text ?? '').join('')
    : '';
  if (!text) {
    throw new Error('Anthropic API returned an empty text response.');
  }

  const inputTokens = data?.usage?.input_tokens ?? null;
  const outputTokens = data?.usage?.output_tokens ?? null;
  logUsage('anthropic', model, inputTokens, outputTokens);
  return { text, usage: { model, inputTokens, outputTokens } };
}

async function runOpenai(prompt, { env, model, signal, fetchImpl, sleep, systemPrompt }) {
  const maxTokens = positiveInt(env.OPENAI_MAX_TOKENS) ?? DEFAULT_OPENAI_MAX_TOKENS;
  const response = await fetchWithRetry('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.OPENAI_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0,
      seed: 42,
      max_tokens: maxTokens,
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: prompt }]
    }),
    signal
  }, { provider: 'OpenAI', fetchImpl, sleep });

  await assertOk(response, 'OpenAI');
  const data = await response.json();
  const choice = data?.choices?.[0];

  if (choice?.finish_reason === 'length') {
    throw new Error(`OpenAI response was truncated (finish_reason=length at max_tokens=${maxTokens}). Raise OPENAI_MAX_TOKENS and re-run; no file was written.`);
  }

  const text = choice?.message?.content ?? '';
  if (!text) {
    throw new Error('OpenAI API returned an empty text response.');
  }

  const inputTokens = data?.usage?.prompt_tokens ?? null;
  const outputTokens = data?.usage?.completion_tokens ?? null;
  logUsage('openai', model, inputTokens, outputTokens);
  return { text, usage: { model, inputTokens, outputTokens } };
}

// shell:false; prompt is passed as an argv element, never interpolated into a shell string.
function runCliBrain(binary, args, { signal, timeoutMs, spawnSyncImpl = spawnSync } = {}) {
  const result = spawnSyncImpl(binary, args, {
    shell: false,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    signal
  });

  if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
      throw new Error(`${binary} CLI timed out after ${timeoutMs}ms (raise AI_BRAIN_TIMEOUT_MS to allow longer runs).`);
    }
    throw new Error(`Failed to run ${binary} CLI: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const stderr = (result.stderr ?? '').trim();
    throw new Error(`${binary} CLI exited with status ${result.status}${stderr ? `: ${stderr.slice(0, 500)}` : ''}.`);
  }
  return result.stdout ?? '';
}

async function assertOk(response, provider) {
  if (response.ok) {
    return;
  }
  let snippet = '';
  try {
    snippet = (await response.text()).slice(0, 500);
  } catch {
    // Ignore body read failures; the status alone is still actionable.
  }
  throw new Error(`${provider} API request failed with status ${response.status}${snippet ? `: ${snippet}` : ''}.`);
}

// Pulls the Maestro flow out of a chat response. Collects ALL fenced blocks, prefers
// yaml/yml-tagged fences (longest first), falls back to the longest bare fence, and
// THROWS — never returning prose — when a fence does not close (truncated output),
// when no yaml/bare fence exists (refusals, commentary), or when no candidate parses
// as a plausible Maestro flow. CRLF input is normalized to LF.
export function extractCodeBlock(text) {
  const source = String(text ?? '');
  const lines = source.split(/\r\n|\r|\n/);
  const fences = [];
  let open = null;

  for (const line of lines) {
    const marker = line.match(/^\s*```(.*)$/);
    if (!marker) {
      if (open) {
        open.lines.push(line);
      }
      continue;
    }
    if (!open) {
      open = { info: marker[1].trim().toLowerCase(), lines: [] };
      continue;
    }
    if (marker[1].trim() === '') {
      fences.push({ info: open.info, content: open.lines.join('\n') });
      open = null;
    } else {
      open.lines.push(line);
    }
  }

  if (open) {
    throw new Error('AI response contains a code fence that never closes (likely truncated output); refusing to extract a flow file.');
  }

  const tagged = fences.filter((fence) => fence.info === 'yaml' || fence.info === 'yml');
  const bare = fences.filter((fence) => fence.info === '');
  const candidates = (tagged.length > 0 ? tagged : bare).slice().sort((a, b) => b.content.length - a.content.length);

  if (candidates.length === 0) {
    throw new Error('AI response contains no ```yaml (or bare) fenced code block; refusing to write a flow file.');
  }

  for (const candidate of candidates) {
    const code = candidate.content.trim();
    if (isPlausibleMaestroYaml(code)) {
      return code;
    }
  }

  throw new Error('No fenced code block in the AI response parses as a plausible Maestro flow; refusing to write a flow file.');
}
