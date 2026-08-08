#!/usr/bin/env node
// Recomputes a spec's behavioral sha256 and rewrites the matching flow's drift header
// (`# spec: <path> version:<v> sha256:<hash>`). Removes the manual sha-sync friction:
// after editing a spec's behavioral sections, run this instead of hand-editing the flow.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseFlowSpec, readSpecFile, specSha256 } from './lib/spec-parser.mjs';

export function fixDriftHeader(specPath, flowPath) {
  const specContent = readSpecFile(specPath);
  const spec = parseFlowSpec(specContent);
  const sha = specSha256(specContent);
  const version = spec.metadata['Spec Version'] ?? '0.0.0';
  const header = `# spec: ${specPath} version:${version} sha256:${sha}`;

  const flowText = readFileSync(flowPath, 'utf8');
  const headerRe = /#\s*spec:\s*\S+\s+version:\s*\S+\s+sha256:\s*[a-f0-9]{64}/i;
  if (!headerRe.test(flowText)) {
    throw new Error(`No drift header found in ${flowPath}. Add one after the \`---\`: ${header}`);
  }
  const updated = flowText.replace(headerRe, header);
  const changed = updated !== flowText;
  if (changed) {
    writeFileSync(flowPath, updated);
  }
  return { changed, header };
}

function parseArgs(args) {
  const parsed = { spec: undefined, test: undefined };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--spec') { parsed.spec = args[++i]; continue; }
    if (args[i] === '--test' || args[i] === '--flow') { parsed.test = args[++i]; continue; }
  }
  return parsed;
}

function runCli() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.spec || !args.test || !existsSync(args.spec) || !existsSync(args.test)) {
    console.error('Usage: node scripts/ai/fix-drift-header.mjs --spec specs/<flow>.md --test flows/<type>/<flow>.yaml');
    process.exit(1);
  }
  const { changed, header } = fixDriftHeader(args.spec, args.test);
  console.log(changed ? `Updated drift header -> ${header}` : `Drift header already current -> ${header}`);
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli();
}
