#!/usr/bin/env node
// Runs the gate for every spec that has a generated target flow. Sequential (the
// emulator is a shared resource). Mirrors gate-all.mjs.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { REPO_ROOT } from '../lib/env.mjs';
import { listSpecFiles, parseFlowSpec, readSpecFile } from './lib/spec-parser.mjs';

function runGate(specPath, flowPath) {
  const result = spawnSync('node', [
    path.join(REPO_ROOT, 'scripts', 'ai', 'generated-flow-gate.mjs'),
    '--spec', specPath, '--test', flowPath
  ], { stdio: 'inherit', shell: false });
  return result.status === 0;
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const specsDir = path.join(REPO_ROOT, 'specs');
  if (!existsSync(specsDir)) {
    console.log('No specs/ directory.');
    process.exit(0);
  }

  let total = 0;
  let passed = 0;
  let skipped = 0;
  for (const specPath of listSpecFiles(specsDir)) {
    const spec = parseFlowSpec(readSpecFile(specPath));
    const target = spec.metadata['Target Flow File'];
    const flowPath = target ? path.resolve(REPO_ROOT, target) : undefined;
    if (!flowPath || !existsSync(flowPath)) {
      console.log(`- skip ${path.basename(specPath)} (no generated flow)`);
      skipped += 1;
      continue;
    }
    total += 1;
    console.log(`\n=== Gating ${path.basename(specPath)} -> ${target} ===`);
    if (runGate(specPath, flowPath)) {
      passed += 1;
    }
  }

  console.log(`\nGate summary: ${passed}/${total} passed, ${skipped} skipped.`);
  process.exit(passed === total ? 0 : 1);
}
