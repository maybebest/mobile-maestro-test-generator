import { parseAllDocuments } from 'yaml';

import { parseMaestroFlow } from '../../lib/maestro-yaml.mjs';

const SECRET_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._-]{20,}/i,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(api[_-]?key|secret|token|password|passwd)\s*[:=]\s*['"][^'"\s]{8,}['"]/i,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/
];

const ACTION_COMMANDS = new Set([
  'tapOn', 'longPressOn', 'doubleTapOn', 'scrollUntilVisible', 'copyTextFrom'
]);
const ASSERTION_COMMANDS = new Set(['assertVisible', 'assertNotVisible', 'assertTrue']);
const SELECTOR_KEYS = new Set(['id', 'text']);

export class HealPolicyError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'HealPolicyError';
    this.code = code;
  }
}

export function assertNoSecretLiterals(source) {
  for (const pattern of SECRET_PATTERNS) {
    if (pattern.test(String(source ?? ''))) {
      throw new HealPolicyError('SOURCE_SECRET_REJECTED', 'Flow contains a secret-like literal and cannot be persisted by the healer.');
    }
  }
}

function scalarValue(raw) {
  const docs = parseAllDocuments(`value: ${raw}\n`);
  if (docs[0].errors.length) throw new HealPolicyError('SELECTOR_INVALID', 'Selector value is not valid YAML.');
  const value = docs[0].toJS()?.value;
  if (typeof value !== 'string' || !value.trim()) {
    throw new HealPolicyError('SELECTOR_INVALID', 'Selector must be a non-empty string.');
  }
  return value;
}

function selectorFromLine(line) {
  const nested = String(line).match(/^(\s*)(id|text):\s*(.+?)\s*$/);
  if (nested) {
    return { indent: nested[1].length, key: nested[2], value: scalarValue(nested[3]), raw: nested[3] };
  }
  const direct = String(line).match(/^(\s*)-\s*(tapOn|longPressOn|doubleTapOn|scrollUntilVisible|copyTextFrom):\s*(.+?)\s*$/);
  if (direct) {
    return {
      indent: direct[1].length,
      key: 'text',
      value: scalarValue(direct[3]),
      raw: direct[3],
      directCommand: direct[2]
    };
  }
  return null;
}

function owningCommand(lines, selectorIndex) {
  const selector = selectorFromLine(lines[selectorIndex]);
  if (selector?.directCommand) return selector.directCommand;
  const indent = selector?.indent ?? Number.MAX_SAFE_INTEGER;
  for (let index = selectorIndex - 1; index >= 0; index -= 1) {
    const match = lines[index].match(/^(\s*)-\s*([A-Za-z][A-Za-z0-9]*):/);
    if (match && match[1].length < indent) return match[2];
  }
  return null;
}

function normalizedEvidenceSelector(value) {
  const match = String(value ?? '').trim().match(/^(id|text):\s*(.+)$/);
  if (!match) return null;
  try {
    return `${match[1]}\u0000${scalarValue(match[2])}`;
  } catch {
    return null;
  }
}

export function validateHierarchyArtifact(artifact, { specPath, specSha256 }) {
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
    throw new HealPolicyError('HIERARCHY_INVALID', 'Hierarchy evidence must be a JSON object.');
  }
  if (artifact.source !== 'maestro-hierarchy' || artifact.selectorOwnership !== 'framework') {
    throw new HealPolicyError('HIERARCHY_INVALID', 'Hierarchy evidence was not produced by the framework discovery command.');
  }
  if (artifact.specPath !== specPath || artifact.specSha256 !== specSha256) {
    throw new HealPolicyError('HIERARCHY_STALE', 'Hierarchy evidence is not bound to the current spec.');
  }
  if (!Array.isArray(artifact.elements) || artifact.elements.length === 0) {
    throw new HealPolicyError('HIERARCHY_EMPTY', 'Hierarchy evidence has no selector-bearing elements.');
  }
  const selectors = new Set();
  for (const element of artifact.elements) {
    if (!Array.isArray(element?.candidateSelectors)) continue;
    for (const candidate of element.candidateSelectors) {
      const normalized = normalizedEvidenceSelector(candidate?.maestro);
      if (normalized) selectors.add(normalized);
    }
  }
  if (selectors.size === 0) {
    throw new HealPolicyError('HIERARCHY_EMPTY', 'Hierarchy evidence has no supported id/text selectors.');
  }
  return { selectors, artifact };
}

function requireGroundedSelector(selector, evidenceSelectors) {
  if (!selector || !SELECTOR_KEYS.has(selector.key)) {
    throw new HealPolicyError('SELECTOR_CHANGE_INVALID', 'The candidate selector must use id or text.');
  }
  if (selector.value.includes('${')) {
    throw new HealPolicyError('SELECTOR_CHANGE_INVALID', 'The healer may not introduce a dynamic selector.');
  }
  if (!evidenceSelectors.has(`${selector.key}\u0000${selector.value}`)) {
    throw new HealPolicyError('SELECTOR_NOT_GROUNDED', 'The replacement selector is absent from the bound hierarchy evidence.');
  }
}

function verifySelectorDrift(originalSource, candidateSource, evidenceSelectors) {
  const originalLines = originalSource.split(/\r?\n/);
  const candidateLines = candidateSource.split(/\r?\n/);
  if (originalLines.length !== candidateLines.length) {
    throw new HealPolicyError('CHANGESET_TOO_BROAD', 'Selector healing must preserve the exact line structure.');
  }
  const changed = [];
  for (let index = 0; index < originalLines.length; index += 1) {
    if (originalLines[index] !== candidateLines[index]) changed.push(index);
  }
  if (changed.length !== 1) {
    throw new HealPolicyError('CHANGESET_TOO_BROAD', `Selector healing must change exactly one line; observed ${changed.length}.`);
  }
  const index = changed[0];
  const previousSelector = selectorFromLine(originalLines[index]);
  const nextSelector = selectorFromLine(candidateLines[index]);
  if (!previousSelector || !nextSelector || previousSelector.indent !== nextSelector.indent) {
    throw new HealPolicyError('SELECTOR_CHANGE_INVALID', 'The changed line is not a stable id/text selector replacement.');
  }
  const command = owningCommand(originalLines, index);
  if (ASSERTION_COMMANDS.has(command)) {
    throw new HealPolicyError('ASSERTION_CHANGE_FORBIDDEN', 'Assertions may not be changed by automatic healing.');
  }
  if (!ACTION_COMMANDS.has(command)) {
    throw new HealPolicyError('SELECTOR_CHANGE_INVALID', `Selector owner ${command ?? 'unknown'} is not eligible for automatic healing.`);
  }
  requireGroundedSelector(nextSelector, evidenceSelectors);
  return {
    kind: 'selector-drift',
    changedLine: index + 1,
    command,
    previousSelector: { key: previousSelector.key, value: previousSelector.value },
    candidateSelector: { key: nextSelector.key, value: nextSelector.value }
  };
}

function singleInsertedCommand(originalCommands, candidateCommands) {
  if (candidateCommands.length !== originalCommands.length + 1) return null;
  for (let index = 0; index < candidateCommands.length; index += 1) {
    const without = candidateCommands.slice(0, index).concat(candidateCommands.slice(index + 1));
    if (JSON.stringify(without) === JSON.stringify(originalCommands)) {
      return { index, command: candidateCommands[index] };
    }
  }
  return null;
}

function verifySynchronization(originalSource, candidateSource, evidenceSelectors) {
  const original = parseMaestroFlow(originalSource);
  const candidate = parseMaestroFlow(candidateSource);
  if (JSON.stringify(original.config) !== JSON.stringify(candidate.config)) {
    throw new HealPolicyError('CHANGESET_TOO_BROAD', 'Synchronization healing may not change flow configuration.');
  }
  const insertion = singleInsertedCommand(original.commands, candidate.commands);
  const wait = insertion?.command?.extendedWaitUntil;
  if (!wait || typeof wait !== 'object' || Array.isArray(wait)) {
    throw new HealPolicyError('SYNCHRONIZATION_CHANGE_INVALID', 'Synchronization healing may only insert one extendedWaitUntil command.');
  }
  const keys = Object.keys(wait).sort();
  if (JSON.stringify(keys) !== JSON.stringify(['timeout', 'visible'])) {
    throw new HealPolicyError('SYNCHRONIZATION_CHANGE_INVALID', 'extendedWaitUntil must contain only visible and timeout.');
  }
  if (!Number.isSafeInteger(wait.timeout) || wait.timeout < 1000 || wait.timeout > 10000) {
    throw new HealPolicyError('SYNCHRONIZATION_CHANGE_INVALID', 'Synchronization timeout must be between 1000 and 10000 ms.');
  }
  const selector = typeof wait.visible === 'string'
    ? { key: 'text', value: wait.visible }
    : wait.visible && typeof wait.visible === 'object' && !Array.isArray(wait.visible)
      ? (() => {
          const selectorKeys = Object.keys(wait.visible);
          return selectorKeys.length === 1 ? { key: selectorKeys[0], value: wait.visible[selectorKeys[0]] } : null;
        })()
      : null;
  requireGroundedSelector(selector, evidenceSelectors);
  return {
    kind: 'synchronization',
    insertedCommandIndex: insertion.index,
    timeoutMs: wait.timeout,
    candidateSelector: selector
  };
}

export function verifyHealCandidate({ originalSource, candidateSource, classification, hierarchy }) {
  const original = String(originalSource ?? '').replace(/\r\n?/g, '\n');
  const candidate = String(candidateSource ?? '').replace(/\r\n?/g, '\n');
  if (!candidate.trim() || Buffer.byteLength(candidate, 'utf8') > 128 * 1024) {
    throw new HealPolicyError('CANDIDATE_INVALID', 'Healer candidate is empty or exceeds 128 KiB.');
  }
  if (candidate === original) throw new HealPolicyError('CANDIDATE_UNCHANGED', 'Healer candidate did not change the flow.');
  assertNoSecretLiterals(candidate);
  if (!hierarchy?.selectors) throw new HealPolicyError('HIERARCHY_INVALID', 'Verified hierarchy evidence is required.');
  if (classification === 'selector-drift') return verifySelectorDrift(original, candidate, hierarchy.selectors);
  if (classification === 'synchronization') return verifySynchronization(original, candidate, hierarchy.selectors);
  throw new HealPolicyError('CLASSIFICATION_NOT_REPAIRABLE', `Automatic healing is not allowed for ${classification}.`);
}

