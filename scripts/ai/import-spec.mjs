#!/usr/bin/env node
// Imports a test case from md / json / pdf / txt / csv into a DRAFT mobile spec.
// Drafts are stamped `Review Status: ai-draft`; validate-flow-spec.mjs hard-fails any
// draft, so a human must review before generation (the human gate). When an AI brain is
// available the raw text is normalized into the spec contract; otherwise a skeleton with
// NEEDS_REVIEW markers is emitted. Ported from import-spec.mjs.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT, resolveEnv } from '../lib/env.mjs';
import { REQUIRED_SECTIONS, REQUIRED_METADATA_FIELDS } from './lib/spec-parser.mjs';
import { runBrain, selectBrain } from './lib/ai-client.mjs';

// Dependency-free RFC-4180-ish CSV parser (quotes + embedded commas/newlines).
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const s = String(text ?? '');
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i += 1; }
      else if (c === '"') { inQuotes = false; }
      else { field += c; }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === ',') {
      row.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') { i += 1; }
      row.push(field); field = '';
      if (row.some((v) => v !== '')) { rows.push(row); }
      row = [];
    } else {
      field += c;
    }
  }
  if (field !== '' || row.length) { row.push(field); if (row.some((v) => v !== '')) { rows.push(row); } }
  return rows;
}

// Neutralizes fence/heading breakouts so an imported doc cannot inject a fake
// `## Metadata` / `Review Status: human-reviewed` into the embedded source block.
export function sanitizeEmbeddedSource(text) {
  return String(text ?? '')
    .replace(/```/g, '` ` `')
    .replace(/^(#{1,6})\s/gm, '$1​ ');
}

async function extractText(inputPath) {
  const ext = path.extname(inputPath).toLowerCase();
  if (ext === '.md' || ext === '.txt') {
    return readFileSync(inputPath, 'utf8');
  }
  if (ext === '.json') {
    const raw = readFileSync(inputPath, 'utf8');
    try {
      return JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      return raw;
    }
  }
  if (ext === '.csv') {
    const rows = parseCsv(readFileSync(inputPath, 'utf8'));
    return rows.map((r) => r.join(' | ')).join('\n');
  }
  if (ext === '.pdf') {
    const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const data = new Uint8Array(readFileSync(inputPath));
    const pdf = await getDocument({ data, useSystemFonts: true }).promise;
    const pages = [];
    for (let p = 1; p <= pdf.numPages; p += 1) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const text = content.items.map((i) => i.str).join(' ').trim();
      pages.push(text);
    }
    const joined = pages.join('\n\n').trim();
    if (!joined) {
      throw new Error('PDF has no extractable text (scanned/image PDF). OCR is out of scope.');
    }
    return joined;
  }
  throw new Error(`Unsupported input format: ${ext}. Use .md, .txt, .json, .csv, or .pdf.`);
}

function slugify(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'imported';
}

function skeleton(rawText, slug) {
  const sectionBlocks = REQUIRED_SECTIONS
    .filter((s) => s !== 'Metadata') // rendered separately as a table below
    .map((s) => `## ${s}\n${s === 'Data Cases as JSON' ? '```json\n[]\n```' : 'NEEDS_REVIEW'}`)
    .join('\n\n');
  const metadata = REQUIRED_METADATA_FIELDS
    .map((f) => `| ${f} | ${f === 'App Id' ? 'auto' : f === 'Platform' ? 'android' : 'NEEDS_REVIEW'} |`)
    .join('\n');
  return `# Flow: ${slug}

> Review Status: ai-draft
> Generation Source: import

## Metadata

| Field | Value |
| --- | --- |
${metadata}
| Review Status | ai-draft |

${sectionBlocks}

## Imported Source (sanitized — review and delete before finalizing)
\`\`\`text
${sanitizeEmbeddedSource(rawText).slice(0, 8000)}
\`\`\`
`;
}

function normalizationPrompt(rawText) {
  return `Convert the following raw test case into a mobile Maestro spec in Markdown.

Output ONLY the Markdown spec (no commentary, no code fence around the whole thing).
Use EXACTLY these sections in this order: ${REQUIRED_SECTIONS.map((s) => `## ${s}`).join(', ')}.
The Metadata table must include: ${REQUIRED_METADATA_FIELDS.join(', ')}, plus a row "Review Status | ai-draft".
Rules:
- Set "App Id" to "auto" and "Platform" to "android" unless the source clearly states otherwise.
- Acceptance Criteria ids are AC-001, AC-002, ...; Negative cases are NEG-001, ...
- Do NOT invent selectors/resource-ids. Selector Hints should say to ground selectors in UI discovery.
- For anything the source does not specify, write the literal token NEEDS_REVIEW.
- "Data Cases as JSON" must be a fenced \`\`\`json block.

Raw test case:
---
${rawText.slice(0, 12000)}
---`;
}

async function importSpec(inputPath, env) {
  const rawText = await extractText(inputPath);
  const slug = slugify(path.basename(inputPath, path.extname(inputPath)));
  const outPath = path.join(REPO_ROOT, 'specs', `${slug}.draft.md`);

  let body;
  const brain = (() => { try { return selectBrain(env); } catch { return { kind: 'none' }; } })();
  if (brain.kind !== 'none') {
    const markdownContract = 'You convert raw test cases into a structured Markdown mobile test spec. Respond with the Markdown document only.';
    const result = await runBrain(normalizationPrompt(rawText), { env, systemPrompt: markdownContract });
    body = result.text.trim();
    if (!/review status\s*\|\s*ai-draft/i.test(body)) {
      body += '\n\n> Review Status: ai-draft\n';
    }
  } else {
    body = skeleton(rawText, slug);
  }

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, body.endsWith('\n') ? body : `${body}\n`);
  return { outPath, brain: brain.kind };
}

function parseArgs(args) {
  const parsed = { input: undefined };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--input') { parsed.input = args[++i]; continue; }
    if (!args[i].startsWith('--') && !parsed.input) { parsed.input = args[i]; }
  }
  return parsed;
}

function printHelp() {
  console.log(`Usage:
  node scripts/ai/import-spec.mjs --input <file.(md|txt|json|csv|pdf)>

Writes specs/<slug>.draft.md (Review Status: ai-draft). A human must review it and set
"Review Status: human-reviewed" before \`ai:spec:validate\` will pass.`);
}

async function runCli() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }
  const args = parseArgs(process.argv.slice(2));
  if (!args.input || !existsSync(args.input)) {
    console.error(`Input not found: ${args.input ?? '(none)'}`);
    printHelp();
    process.exit(1);
  }
  const { env } = resolveEnv();
  const { outPath, brain } = await importSpec(args.input, env);
  console.log(`Imported (${brain === 'none' ? 'skeleton' : `normalized via ${brain}`}): ${path.relative(REPO_ROOT, outPath)}`);
  console.log('Review the draft, fill NEEDS_REVIEW fields, set "Review Status: human-reviewed", then run ai:spec:validate.');
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli().catch((error) => {
    console.error(`Import failed: ${error.message}`);
    process.exit(1);
  });
}
