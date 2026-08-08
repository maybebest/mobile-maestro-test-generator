#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT, resolveEnv } from '../../lib/env.mjs';
import { submitMobileHealAgentCandidate } from './lib/mobile-healer.mjs';

export function parseSubmitArgs(argv) {
  const args = { runId: undefined, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--help' || flag === '-h') args.help = true;
    else if (flag === '--run') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('--run requires a value.');
      args.runId = value;
      index += 1;
    } else if (['--flow', '--spec', '--candidate', '--apply', '--allow-dirty'].includes(flag)) {
      throw new Error(`${flag} is not accepted; the candidate path is fixed inside the immutable run.`);
    } else throw new Error(`Unknown flag: ${flag}`);
  }
  return args;
}

export function submitHelpText() {
  return 'Usage: npm run ai:test:heal:submit -- --run <agent-handoff-run-id>';
}

async function runCli() {
  let args;
  try { args = parseSubmitArgs(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    console.error(submitHelpText());
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    console.log(submitHelpText());
    return;
  }
  if (!args.runId) {
    console.error('--run is required.');
    console.error(submitHelpText());
    process.exitCode = 1;
    return;
  }
  const { env } = resolveEnv(process.env);
  try {
    const result = await submitMobileHealAgentCandidate({ runId: args.runId, repoRoot: REPO_ROOT, env });
    console.log(`HEAL_RUN_ID=${result.runId}`);
    console.log(`TARGET=${result.target}`);
    console.log(`STATUS=${result.status}`);
    console.log(`PROJECTION=${path.relative(REPO_ROOT, result.projectionPath)}`);
    if (result.diffPath) console.log(`DIFF=${path.relative(REPO_ROOT, result.diffPath)}`);
    process.exitCode = result.status === 'proposal-ready' ? 0 : 1;
  } catch (error) {
    console.error(`${error.code ?? 'HEAL_SUBMIT_FAILED'}: ${error.message}`);
    if (error.runId) console.error(`HEAL_RUN_ID=${error.runId}`);
    if (error.projectionPath) console.error(`PROJECTION=${path.relative(REPO_ROOT, error.projectionPath)}`);
    process.exitCode = 1;
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) await runCli();

