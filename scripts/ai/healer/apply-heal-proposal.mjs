#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT, resolveEnv } from '../../lib/env.mjs';
import { applyMobileHealProposal } from './lib/mobile-healer.mjs';

export function parseApplyArgs(argv) {
  const args = { runId: undefined, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--help' || flag === '-h') args.help = true;
    else if (flag === '--run') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error('--run requires a value.');
      args.runId = value;
      index += 1;
    } else if (['--flow', '--test', '--spec', '--candidate', '--apply', '--allow-dirty'].includes(flag)) {
      throw new Error(`${flag} is not accepted; proposals are applied only by immutable run ID.`);
    } else throw new Error(`Unknown flag: ${flag}`);
  }
  return args;
}

export function applyHelpText() {
  return 'Usage: npm run ai:test:heal:apply -- --run <immutable-run-id>';
}

async function runCli() {
  let args;
  try { args = parseApplyArgs(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    console.error(applyHelpText());
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    console.log(applyHelpText());
    return;
  }
  if (!args.runId) {
    console.error('--run is required.');
    console.error(applyHelpText());
    process.exitCode = 1;
    return;
  }
  const { env } = resolveEnv(process.env);
  try {
    const result = await applyMobileHealProposal({ runId: args.runId, repoRoot: REPO_ROOT, env });
    console.log(`HEAL_RUN_ID=${result.runId}`);
    console.log(`TARGET=${result.target}`);
    console.log(`STATUS=${result.status}`);
    console.log(`PROJECTION=${path.relative(REPO_ROOT, result.projectionPath)}`);
    process.exitCode = result.status === 'applied' ? 0 : 1;
  } catch (error) {
    console.error(`${error.code ?? 'HEAL_APPLY_FAILED'}: ${error.message}`);
    if (error.runId) console.error(`HEAL_RUN_ID=${error.runId}`);
    if (error.projectionPath) console.error(`PROJECTION=${path.relative(REPO_ROOT, error.projectionPath)}`);
    process.exitCode = 1;
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) await runCli();

