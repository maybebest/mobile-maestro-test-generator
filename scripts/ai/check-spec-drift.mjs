#!/usr/bin/env node
// Detects drift between generated flows and their specs. Each flow carries a
// `# spec: <path> version:<v> sha256:<hex>` header; this recomputes the spec's
// behavioral sha256 and flags mismatches, missing specs, and specs with no flow.
// Ported from check-spec-drift.mjs.

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT } from '../lib/env.mjs';
import { listSpecFiles, parseSpecHeader, parseFlowSpec, readSpecFile, specSha256 } from './lib/spec-parser.mjs';

function walkYaml(dir, acc = []) {
  if (!existsSync(dir)) {
    return acc;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkYaml(full, acc);
    } else if (/\.ya?ml$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

export function checkDrift({ flowsDir = path.join(REPO_ROOT, 'flows'), specsDir = path.join(REPO_ROOT, 'specs') } = {}) {
  const issues = [];
  const flowsWithHeader = new Map(); // specRel -> flowPath

  for (const flowPath of walkYaml(flowsDir)) {
    const header = parseSpecHeader(readFileSync(flowPath, 'utf8'));
    if (!header) {
      continue; // _screens/_shared helpers carry no header
    }
    const specAbs = path.resolve(REPO_ROOT, header.specPath);
    if (!existsSync(specAbs)) {
      issues.push(`${path.relative(REPO_ROOT, flowPath)}: header references missing spec ${header.specPath}`);
      continue;
    }
    const expected = specSha256(readSpecFile(specAbs));
    if (expected !== header.sha256) {
      issues.push(`${path.relative(REPO_ROOT, flowPath)}: drift — header sha ${header.sha256.slice(0, 12)}… ≠ spec ${expected.slice(0, 12)}…`);
    }
    flowsWithHeader.set(header.specPath, flowPath);
  }

  if (existsSync(specsDir)) {
    for (const specPath of listSpecFiles(specsDir)) {
      const spec = parseFlowSpec(readSpecFile(specPath));
      const target = spec.metadata['Target Flow File'];
      const specRel = path.relative(REPO_ROOT, path.resolve(specPath));
      if (target && !existsSync(path.resolve(REPO_ROOT, target))) {
        issues.push(`${specRel}: Target Flow File ${target} does not exist (not generated yet?)`);
      }
    }
  }

  return issues;
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const issues = checkDrift();
  if (issues.length) {
    for (const i of issues) {
      console.error(`[DRIFT] ${i}`);
    }
    console.error(`\n${issues.length} drift issue(s).`);
    process.exit(1);
  }
  console.log('No spec/flow drift detected.');
}
