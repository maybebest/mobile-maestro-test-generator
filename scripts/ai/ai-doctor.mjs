#!/usr/bin/env node
// Reports which AI brain is selected from the environment + <repo>/.env, without ever
// printing key material. Mirrors the web framework's ai-doctor.mjs.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { hasBinary, keySource, resolveEnv, selectBrain } from './lib/ai-client.mjs';

function printHelp() {
  console.log(`Usage:
  node scripts/ai/ai-doctor.mjs [--require]

Reports which AI brain is selected. Exits 0 normally; with --require, exits 1 when no
brain is available so CI can fail closed. Selection order (override with AI_BRAIN):
  ANTHROPIC_API_KEY -> OPENAI_API_KEY -> claude CLI -> codex CLI -> none.`);
}

function runCli() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }
  const requireBrain = process.argv.includes('--require');
  const resolved = resolveEnv();

  let brain;
  try {
    brain = selectBrain(resolved.env);
  } catch (error) {
    console.error(`AI brain doctor: ${error.message}`);
    process.exit(1);
  }

  console.log('AI brain doctor');
  console.log(`- .env file: ${resolved.dotEnvLoaded ? 'loaded' : 'not found'} (${resolved.dotEnvPath})`);
  console.log(`- Selected brain: ${brain.kind} (${brain.label})`);
  if (brain.kind === 'anthropic' || brain.kind === 'openai') {
    console.log(`- Model: ${brain.model}`);
  }

  console.log('');
  console.log('Detected inputs (sources only — key material is never printed):');
  console.log(`- ANTHROPIC_API_KEY: ${keySource(resolved, 'ANTHROPIC_API_KEY')}`);
  console.log(`- OPENAI_API_KEY: ${keySource(resolved, 'OPENAI_API_KEY')}`);
  const aiBrainValue = (resolved.env.AI_BRAIN ?? '').trim() || 'auto';
  const aiBrainSource = keySource(resolved, 'AI_BRAIN');
  console.log(`- AI_BRAIN: ${aiBrainValue} (${aiBrainSource === 'absent' ? 'default' : aiBrainSource})`);
  console.log(`- claude CLI on PATH: ${hasBinary('claude') ? 'yes' : 'no'}`);
  console.log(`- codex CLI on PATH: ${hasBinary('codex') ? 'yes' : 'no'}`);

  if (brain.kind === 'none') {
    console.log('');
    console.log('No AI brain available. Set ANTHROPIC_API_KEY or OPENAI_API_KEY (environment or .env), or install the claude or codex CLI.');
    if (requireBrain) {
      process.exit(1);
    }
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli();
}
