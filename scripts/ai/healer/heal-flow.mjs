#!/usr/bin/env node

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT, resolveEnv } from '../../lib/env.mjs';
import { createMobileHealProposal } from './lib/mobile-healer.mjs';

export function parseHealArgs(argv) {
  const args = { flow: undefined, spec: undefined, hierarchy: undefined, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) throw new Error(`${flag} requires a value.`);
      index += 1;
      return next;
    };
    if (flag === '--help' || flag === '-h') args.help = true;
    else if (flag === '--flow' || flag === '--test') args.flow = value();
    else if (flag === '--spec') args.spec = value();
    else if (flag === '--hierarchy') args.hierarchy = value();
    else if (['--apply', '--allow-dirty', '--max-attempts', '--candidate'].includes(flag)) {
      throw new Error(`${flag} is not accepted by the proposal-only healer.`);
    } else throw new Error(`Unknown flag: ${flag}`);
  }
  return args;
}

export function healHelpText() {
  return `Usage:
  npm run ai:test:heal -- --flow flows/<type>/<flow>.yaml --spec specs/<flow>.md \\
    [--hierarchy .ai-runs/ui-discovery/<run>/selector-candidates.json]

Runs the existing flow once, classifies the failure, and creates an immutable proposal
under .ai-runs/v2/heal/<run-id>. The command never modifies the target flow.

Fresh hierarchy evidence is required only after a repairable selector/synchronization
failure. Capture it with npm run ai:ui:discover before retrying the healer.

Apply a reviewed proposal separately:
  npm run ai:test:heal:apply -- --run <run-id>`;
}

async function runCli() {
  let args;
  try { args = parseHealArgs(process.argv.slice(2)); } catch (error) {
    console.error(error.message);
    console.error(healHelpText());
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    console.log(healHelpText());
    return;
  }
  if (!args.flow || !args.spec) {
    console.error('--flow and --spec are required.');
    console.error(healHelpText());
    process.exitCode = 1;
    return;
  }
  const { env } = resolveEnv(process.env);
  try {
    const result = await createMobileHealProposal({
      targetPath: args.flow,
      specPath: args.spec,
      hierarchyPath: args.hierarchy,
      repoRoot: REPO_ROOT,
      env
    });
    console.log(`HEAL_RUN_ID=${result.runId}`);
    console.log(`TARGET=${result.target}`);
    console.log(`STATUS=${result.status}`);
    console.log(`PROJECTION=${path.relative(REPO_ROOT, result.projectionPath)}`);
    if (result.diffPath) console.log(`DIFF=${path.relative(REPO_ROOT, result.diffPath)}`);
    if (result.handoffPath) console.log(`HANDOFF=${path.relative(REPO_ROOT, result.handoffPath)}`);
    if (result.candidatePath) console.log(`AGENT_CANDIDATE=${path.relative(REPO_ROOT, result.candidatePath)}`);
    process.exitCode = ['already-green', 'proposal-ready', 'agent-action-required'].includes(result.status) ? 0 : 1;
  } catch (error) {
    console.error(`${error.code ?? 'HEAL_PROPOSAL_FAILED'}: ${error.message}`);
    if (error.runId) console.error(`HEAL_RUN_ID=${error.runId}`);
    if (error.projectionPath) console.error(`PROJECTION=${path.relative(REPO_ROOT, error.projectionPath)}`);
    process.exitCode = 1;
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) await runCli();
