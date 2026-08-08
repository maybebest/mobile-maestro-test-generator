#!/usr/bin/env node
// Validates a mobile spec against the contract before generation is allowed. Ported
// from validate-flow-spec.mjs and retargeted for mobile metadata. Enforces the
// ai-draft / NEEDS_REVIEW human gate: a draft spec can never be generated from.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LAUNCH_STATE_VALUES, PLATFORM_VALUES, REQUIRED_METADATA_FIELDS, REQUIRED_SECTIONS, TEST_TYPE_TO_DIR,
  findDuplicateSectionHeadings, isPlaceholderValue, parseFlowSpec, readSpecFile
} from './lib/spec-parser.mjs';

export function validateSpec(specPath) {
  const errors = [];
  const warnings = [];
  const content = readSpecFile(specPath);
  const spec = parseFlowSpec(content);

  // Human gate: draft specs cannot be generated from.
  if (/NEEDS_REVIEW/.test(content) || /review status\s*\|\s*ai-draft/i.test(content) ||
      String(spec.metadata['Review Status'] ?? '').trim().toLowerCase() === 'ai-draft') {
    errors.push('Spec is an ai-draft / contains NEEDS_REVIEW. A human must review it and set "Review Status: human-reviewed" before generation.');
  }

  // Duplicate headings (injection guard).
  const dupes = findDuplicateSectionHeadings(content);
  if (dupes.length) {
    errors.push(`Duplicate section headings: ${dupes.join(', ')}. A later duplicate can silently overwrite an earlier section.`);
  }

  // Required sections.
  for (const section of REQUIRED_SECTIONS) {
    if (!(section in spec.sections)) {
      errors.push(`Missing required section: ## ${section}`);
    }
  }

  // Required metadata fields (non-placeholder).
  for (const field of REQUIRED_METADATA_FIELDS) {
    const value = spec.metadata[field];
    if (value === undefined || isPlaceholderValue(String(value))) {
      errors.push(`Missing or placeholder Metadata field: ${field}`);
    }
  }

  // Enum fields.
  const platform = String(spec.metadata.Platform ?? '').trim().toLowerCase();
  if (platform && !PLATFORM_VALUES.has(platform)) {
    errors.push(`Metadata Platform must be one of ${[...PLATFORM_VALUES].join('|')} (found "${platform}").`);
  }
  const launch = String(spec.metadata['Launch State'] ?? '').trim().toLowerCase();
  if (launch && !LAUNCH_STATE_VALUES.has(launch)) {
    errors.push(`Metadata Launch State must be one of ${[...LAUNCH_STATE_VALUES].join('|')} (found "${launch}").`);
  }
  const testType = String(spec.metadata['Test Type'] ?? '').trim().toLowerCase();
  if (testType && !(testType in TEST_TYPE_TO_DIR)) {
    warnings.push(`Test Type "${testType}" has no known flow directory; expected one of ${Object.keys(TEST_TYPE_TO_DIR).join('|')}.`);
  }

  // App Id: 'auto' is valid (resolved at generation); a concrete id is fine too.
  const appId = String(spec.metadata['App Id'] ?? '').trim();
  if (appId && appId.toLowerCase() !== 'auto' && !/^[A-Za-z][\w.]+$/.test(appId)) {
    errors.push(`Metadata App Id must be "auto" or a valid package id (found "${appId}").`);
  }

  // Acceptance Criteria present.
  if (spec.acceptanceCriteria.length === 0) {
    errors.push('No Acceptance Criteria (AC-###) found.');
  }

  // Data Cases JSON valid (when not a "none" placeholder).
  if (spec.dataCasesJson.error && !/none/i.test(spec.sections['Data Cases as JSON'] ?? '')) {
    errors.push(spec.dataCasesJson.error);
  }

  // Flow steps must reference declared ACs.
  const declaredAc = new Set(spec.acceptanceCriteria);
  const stepAcIds = new Set(spec.flowSteps.flatMap((step) => step.acIds));
  for (const id of stepAcIds) {
    if (!declaredAc.has(id)) {
      errors.push(`Flow step references ${id} which is not in Acceptance Criteria.`);
    }
  }
  const uncovered = [...declaredAc].filter((id) => !stepAcIds.has(id));
  if (uncovered.length) {
    warnings.push(`Acceptance Criteria not mapped to any Flow Step: ${uncovered.join(', ')}.`);
  }

  return { errors, warnings, spec };
}

function printHelp() {
  console.log(`Usage:
  node scripts/ai/validate-flow-spec.mjs <spec.md>

Validates the spec against the mobile contract. Exits 1 on any error.`);
}

function runCli() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }
  const specPath = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!specPath || !existsSync(specPath)) {
    console.error(`Spec not found: ${specPath ?? '(none)'}`);
    printHelp();
    process.exit(1);
  }

  const { errors, warnings } = validateSpec(specPath);
  for (const w of warnings) {
    console.log(`[WARN] ${w}`);
  }
  if (errors.length) {
    for (const e of errors) {
      console.error(`[ERROR] ${e}`);
    }
    console.error(`\n${errors.length} error(s). Spec is not ready for generation.`);
    process.exit(1);
  }
  console.log(`Spec valid: ${path.basename(specPath)} (${warnings.length} warning(s)).`);
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli();
}
