// Mobile spec contract parser — ported from the web framework's spec-parser.mjs.
// Same Markdown sectioning / table / sha256-drift machinery; the section + metadata
// constants are retargeted for Maestro mobile specs (Platform/App Id/Launch State
// instead of Auth/Base Path, Selector Hints instead of Locator Hints, no Mocks),
// and the generated-flow header is a YAML `#` comment instead of a `/* */` block.

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const REQUIRED_SECTIONS = [
  'Metadata',
  'User Story',
  'Preconditions',
  'Out-of-scope',
  'Stability Requirements',
  'Variants',
  'Includes',
  'Business Rules',
  'Data Cases',
  'Data Cases as JSON',
  'Test Data',
  'Network',
  'Flow Steps',
  'Negative Cases',
  'Acceptance Criteria',
  'Selector Hints',
  'Generated Test Requirements',
  'Notes'
];

export const REQUIRED_METADATA_FIELDS = [
  'Flow ID',
  'Spec Version',
  'Owner',
  'Priority',
  'Test Type',
  'Platform',
  'App Id',
  'Launch State',
  'Target Flow File',
  'Tags'
];

export const PLATFORM_VALUES = new Set(['android', 'ios']);
export const LAUNCH_STATE_VALUES = new Set(['fresh', 'keep']);
export const STABILITY_PARALLEL_SAFE_VALUES = new Set(['yes', 'no']);
export const STABILITY_DATA_ISOLATION_VALUES = new Set(['per-test', 'shared', 'external']);

export const GENERATION_MODES = new Set(['single', 'suite']);

// Generated-flow header comment (YAML form):
//   # spec: specs/login-flow.md version:1.0.0 sha256:<hex>
export const SPEC_HEADER_PATTERN =
  /#\s*spec:\s*(\S+)\s+version:\s*(\S+)\s+sha256:\s*([a-f0-9]{64})/i;

export function parseSpecHeader(content) {
  const match = String(content ?? '').match(SPEC_HEADER_PATTERN);
  if (!match) {
    return undefined;
  }
  return { specPath: match[1], specVersion: match[2], sha256: match[3].toLowerCase() };
}

export function specGenerationMode(metadata) {
  const value = metadata?.['Generation Mode'];
  if (value === undefined || value === null || String(value).trim() === '') {
    return undefined;
  }
  return String(value).trim().toLowerCase();
}

export function resolveGenerationMode({ cliMode, specMode } = {}) {
  if (cliMode !== undefined && !GENERATION_MODES.has(cliMode)) {
    throw new Error(`Unsupported generation mode: ${cliMode}. Use "single" or "suite".`);
  }
  if (specMode !== undefined && !GENERATION_MODES.has(specMode)) {
    throw new Error(`Spec metadata "Generation Mode" must be "single" or "suite". Found: ${specMode}.`);
  }
  if (cliMode && specMode && cliMode !== specMode) {
    throw new Error(`--mode ${cliMode} conflicts with spec metadata Generation Mode "${specMode}". Remove the flag or update the spec so local runs and CI resolve the same mode.`);
  }
  return cliMode ?? specMode ?? 'single';
}

export const DEFAULT_VARIANTS_HEADER = ['Locale', 'Role', 'Plan'];

// Owner is non-behavioral. App Id is execution-affecting even when its value is
// `auto`, so it remains in the contract hash together with the operational sections
// that constrain setup, network behavior, and generated output.
export const BEHAVIORAL_METADATA_FIELDS = [
  'Flow ID',
  'Spec Version',
  'Priority',
  'Test Type',
  'Platform',
  'App Id',
  'Launch State',
  'Initial Screen',
  'Target Flow File',
  'Tags'
];

export const BEHAVIORAL_SECTIONS = [
  'Preconditions',
  'Stability Requirements',
  'Variants',
  'Includes',
  'Business Rules',
  'Data Cases',
  'Data Cases as JSON',
  'Test Data',
  'Network',
  'Flow Steps',
  'Negative Cases',
  'Acceptance Criteria',
  'Selector Hints',
  'Generated Test Requirements'
];

export const TEST_TYPE_TO_DIR = {
  smoke: 'flows/smoke/',
  regression: 'flows/regression/',
  accessibility: 'flows/accessibility/'
};

const TABLE_HEADER_ALIASES = {
  'AC IDs': 'acIds',
  Step: 'step',
  Action: 'action',
  Target: 'target',
  Input: 'input',
  'Expected Result': 'expectedResult',
  'Assertion Hint': 'assertionHint'
};

export function readSpecFile(specPath) {
  return fs.readFileSync(path.resolve(specPath), 'utf8');
}

export function fullSpecSha256(contentOrPath) {
  const content = fs.existsSync(contentOrPath) ? readSpecFile(contentOrPath) : contentOrPath;
  return crypto.createHash('sha256').update(content).digest('hex');
}

export function specSha256(contentOrPath) {
  const content = fs.existsSync(contentOrPath) ? readSpecFile(contentOrPath) : contentOrPath;
  return crypto.createHash('sha256').update(behavioralSpecContent(content)).digest('hex');
}

export function behavioralSpecContent(content) {
  const parsed = parseFlowSpec(content);
  const lines = [];
  lines.push(`# Flow: ${parsed.title}`);
  lines.push('## Metadata');
  for (const field of BEHAVIORAL_METADATA_FIELDS) {
    // Initial Screen was introduced after existing generated-flow headers. It is
    // behavioral when declared, while omitting it must retain legacy hashes.
    if (field === 'Initial Screen' && String(parsed.metadata[field] ?? '').trim() === '') {
      continue;
    }
    lines.push(`${field}: ${parsed.metadata[field] ?? ''}`);
  }
  for (const section of BEHAVIORAL_SECTIONS) {
    lines.push(`## ${section}`);
    lines.push((parsed.sections[section] ?? '').trim());
  }
  return lines.join('\n').replace(/\r\n/g, '\n').trim() + '\n';
}

export function loadAiConfig(configPath = 'ai/config.json') {
  const defaults = { variantAxes: DEFAULT_VARIANTS_HEADER, platforms: ['android'], defaultPlatform: 'android' };
  const absolute = path.resolve(configPath);
  if (!fs.existsSync(absolute)) {
    return defaults;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(absolute, 'utf8'));
    const variantAxes = Array.isArray(parsed.variantAxes)
      ? parsed.variantAxes.map((axis) => String(axis).trim()).filter(Boolean)
      : defaults.variantAxes;
    return { ...defaults, ...parsed, variantAxes: variantAxes.length > 0 ? variantAxes : defaults.variantAxes };
  } catch {
    return defaults;
  }
}

export function parseFlowSpec(content) {
  const title = content.match(/^#\s+Flow:\s*(.+?)\s*$/m)?.[1]?.trim() ?? '';
  const sections = extractSections(content);
  const metadata = parseMetadataTable(sections.Metadata ?? '');
  const acceptanceCriteria = parseAcceptanceCriteria(sections['Acceptance Criteria'] ?? '');
  const flowSteps = parseFlowSteps(sections['Flow Steps'] ?? '');
  const selectorHints = parseSelectorHints(sections['Selector Hints'] ?? '');
  const stability = parseStability(sections['Stability Requirements'] ?? '');
  const variants = parseVariants(sections.Variants ?? '');
  const includes = parseIncludes(sections.Includes ?? '');
  const businessRules = parseBusinessRules(sections['Business Rules'] ?? '');
  const dataCases = parseDataCases(sections['Data Cases'] ?? '');
  const dataCasesJson = parseDataCasesJson(sections['Data Cases as JSON'] ?? '');
  const negativeCases = parseNegativeCases(sections['Negative Cases'] ?? '');

  return {
    title, sections, metadata, acceptanceCriteria, flowSteps, selectorHints,
    stability, variants, includes, businessRules, dataCases, dataCasesJson, negativeCases
  };
}

export function extractSections(content) {
  const sections = {};
  const headingPattern = /^##\s+(.+?)\s*$/gm;
  const headings = [...content.matchAll(headingPattern)];
  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index];
    const name = heading[1].trim();
    const start = heading.index + heading[0].length;
    const end = headings[index + 1]?.index ?? content.length;
    sections[name] = content.slice(start, end).trim();
  }
  return sections;
}

export function findDuplicateSectionHeadings(content) {
  const counts = new Map();
  for (const heading of content.matchAll(/^##\s+(.+?)\s*$/gm)) {
    const name = heading[1].trim();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()].filter(([, count]) => count > 1).map(([name]) => name);
}

export function parseMetadataTable(sectionContent) {
  const rows = parseMarkdownTable(sectionContent);
  const metadata = {};
  for (const row of rows) {
    const [field, value] = row;
    if (!field || !value || field.toLowerCase() === 'field') {
      continue;
    }
    metadata[field] = value;
  }
  return metadata;
}

export function parseMarkdownTable(sectionContent) {
  return sectionContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('|') && line.endsWith('|'))
    .map((line) => line.slice(1, -1).split('|').map((cell) => cell.trim()))
    .filter((cells) => !cells.every((cell) => /^:?-{3,}:?$/.test(cell)));
}

export function parseFlowSteps(sectionContent) {
  const rows = parseMarkdownTable(sectionContent);
  const [header, ...dataRows] = rows;
  if (!header) {
    return [];
  }
  return dataRows
    .filter((row) => row[0] && /^\d+$/.test(row[0]))
    .map((row) => {
      const step = {};
      for (let index = 0; index < header.length; index += 1) {
        const key = TABLE_HEADER_ALIASES[header[index]] ?? camelCase(header[index]);
        step[key] = row[index] ?? '';
      }
      step.acIds = parseAcIds(step.acIds ?? '');
      return step;
    });
}

export function parseAcceptanceCriteria(sectionContent) {
  return parseAcIds(sectionContent);
}

export function parseAcIds(value) {
  const ids = [...String(value).matchAll(/\bAC-\d{3}\b/g)].map((match) => match[0]);
  return [...new Set(ids)];
}

export function parseSelectorHints(sectionContent) {
  return sectionContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, '').trim())
    .filter(Boolean);
}

export function parseStability(sectionContent) {
  const rows = parseMarkdownTable(sectionContent);
  const result = { parallelSafe: undefined, dataIsolation: undefined, allowedRetries: undefined };
  for (const row of rows) {
    const [field, value] = row;
    if (!field || !value || field.toLowerCase() === 'field') {
      continue;
    }
    const normalized = field.toLowerCase();
    if (normalized === 'parallel safe') {
      result.parallelSafe = value.toLowerCase();
    } else if (normalized === 'data isolation') {
      result.dataIsolation = value.toLowerCase();
    } else if (normalized === 'allowed retries') {
      result.allowedRetries = value;
    }
  }
  return result;
}

export function parseVariants(sectionContent) {
  const rows = parseMarkdownTable(sectionContent);
  const [header, ...dataRows] = rows;
  if (!header) {
    return { header: [], rows: [] };
  }
  return {
    header,
    rows: dataRows
      .filter((row) => row.some((cell) => cell.length > 0))
      .map((row) => Object.fromEntries(header.map((column, index) => [column, row[index] ?? ''])))
  };
}

export function parseBusinessRules(sectionContent) {
  if (isNoneSection(sectionContent)) {
    return { none: true, header: [], rows: [] };
  }
  return parseGenericTable(sectionContent);
}

export function parseDataCases(sectionContent) {
  if (isNoneSection(sectionContent)) {
    return { none: true, header: [], rows: [] };
  }
  return parseGenericTable(sectionContent);
}

export function parseDataCasesJson(sectionContent) {
  return parseJsonBlock(sectionContent, 'Data Cases as JSON');
}

export function parseGenericTable(sectionContent) {
  const rows = parseMarkdownTable(sectionContent);
  const [header, ...dataRows] = rows;
  if (!header) {
    return { none: false, header: [], rows: [] };
  }
  return {
    none: false,
    header,
    rows: dataRows
      .filter((row) => row.some((cell) => cell.length > 0))
      .map((row) => Object.fromEntries(header.map((column, index) => [column, row[index] ?? ''])))
  };
}

export function isNoneSection(sectionContent) {
  return sectionContent
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-*]\s+/, '').toLowerCase())
    .filter(Boolean)
    .every((line) => line === 'none');
}

export function parseIncludes(sectionContent) {
  return sectionContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^[-*]\s+/.test(line))
    .map((line) => line.replace(/^[-*]\s+/, '').trim())
    .filter(Boolean);
}

export function parseNegativeCases(sectionContent) {
  const rows = parseMarkdownTable(sectionContent);
  const [header, ...dataRows] = rows;
  if (!header) {
    return [];
  }
  return dataRows
    .filter((row) => row[0] && /^NEG-\d{3}$/i.test(row[0]))
    .map((row) => ({ caseId: row[0].toUpperCase(), scenario: row[1] ?? '', expectedResult: row[2] ?? '' }));
}

export function parseJsonBlock(sectionContent, label) {
  const jsonBlock = sectionContent.match(/```json\s*([\s\S]*?)```/i)?.[1]?.trim();
  if (!jsonBlock) {
    return { value: undefined, error: `${label} must contain a fenced json block.` };
  }
  try {
    return { value: JSON.parse(jsonBlock), error: undefined };
  } catch (error) {
    return { value: undefined, error: `${label} is not valid JSON: ${error.message}` };
  }
}

export function listSpecFiles(specDir) {
  return fs
    .readdirSync(path.resolve(specDir))
    .filter((file) => file.endsWith('.md') && file !== '_template.md')
    .map((file) => path.join(specDir, file))
    .sort();
}

export function isPlaceholderOnly(sectionContent) {
  const significantLines = sectionContent
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !/^```/.test(line))
    .filter((line) => !/^\|[-:\s|]+\|?$/.test(line))
    .map((line) =>
      line
        .replace(/^[-*]\s*/, '')
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .replace(/\|/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean)
    .filter((line) => !/^(field value|name value notes|api\/route scenario response|step ac ids action target input expected result assertion hint|step action target input expected result assertion hint|case id scenario expected result|case id inputs expected result notes|rule id rule formula blocking behavior|locale role plan)$/i.test(line));
  return significantLines.length === 0 || significantLines.every(isPlaceholderValue);
}

export function isPlaceholderValue(value) {
  const normalized = value.replace(/^["'`]+|["'`]+$/g, '').trim().toLowerCase();
  return (
    normalized === '' ||
    normalized === 'todo' ||
    normalized === 'tbd' ||
    normalized === 'placeholder' ||
    normalized === 'to be defined' ||
    normalized === 'n/a' ||
    normalized === '...' ||
    /^<[^>]+>$/.test(normalized)
  );
}

function camelCase(value) {
  return value
    .replace(/[^a-zA-Z0-9]+(.)/g, (_, character) => character.toUpperCase())
    .replace(/^[A-Z]/, (character) => character.toLowerCase());
}
