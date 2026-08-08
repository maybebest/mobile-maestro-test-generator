// Fail-closed selector provenance for pipeline-bound generated flows. Evidence is
// structured: selector values are parsed from hierarchy candidates, spec selector
// declarations, and canonical reviewed PsychicBook sources. Raw substring matches
// never authorize a selector.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

import { REPO_ROOT } from '../../lib/env.mjs';
import { assertCanonicalRegularFile } from './canonical-artifact.mjs';
import {
  inspectSelectorPolicyExceptions,
  inspectExternalRunFlowDependencies,
  parseMaestroFlow,
  walkCommands
} from './maestro-yaml.mjs';

const DIRECT_SELECTOR_COMMANDS = new Set([
  'tapOn', 'tap', 'longPressOn', 'doubleTapOn', 'assertVisible', 'assertNotVisible', 'copyTextFrom'
]);
const SCALAR_SELECTOR_KEYS = new Set(['id', 'text', 'point', 'index', 'traits']);
const RELATIVE_SELECTOR_KEYS = new Set([
  'childOf', 'containsChild', 'containsDescendants', 'above', 'below', 'leftOf', 'rightOf'
]);

function normalized(value) {
  return String(value ?? '').trim();
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, stableValue(value[key])]));
}

function stableJson(value) {
  return JSON.stringify(stableValue(value));
}

function selectorEntriesFromValue(value, command, entries, chain = []) {
  if (typeof value === 'string') {
    entries.push({ command, key: 'text', value, chain });
    return;
  }
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const child of value) selectorEntriesFromValue(child, command, entries, chain);
    return;
  }
  for (const [key, candidate] of Object.entries(value)) {
    if (SCALAR_SELECTOR_KEYS.has(key)) {
      entries.push({ command, key, value: candidate, chain: [...chain, key] });
      continue;
    }
    if (!RELATIVE_SELECTOR_KEYS.has(key)) continue;
    if (key === 'childOf') {
      entries.push({ command, key, value: candidate, chain: [...chain, key] });
    }
    selectorEntriesFromValue(candidate, command, entries, [...chain, key]);
  }
}

function selectorRoots(name, body) {
  if (DIRECT_SELECTOR_COMMANDS.has(name)) return [body];
  if (name === 'scrollUntilVisible' && body && typeof body === 'object') return [body.element];
  if (name === 'extendedWaitUntil' && body && typeof body === 'object') {
    return [body.visible, body.notVisible];
  }
  if (name === 'runFlow' && body && typeof body === 'object') {
    return [body.when?.visible, body.when?.notVisible];
  }
  if (name === 'repeat' && body && typeof body === 'object') {
    return [body.while?.visible, body.while?.notVisible];
  }
  return [];
}

export function collectSelectorProvenanceEntries(flowText) {
  const parsed = parseMaestroFlow(flowText);
  const entries = [];
  walkCommands(parsed.commands, (name, item, chain) => {
    if (!name || !item || typeof item !== 'object') return;
    const body = item[name];
    for (const root of selectorRoots(name, body)) {
      if (root !== undefined) selectorEntriesFromValue(root, name, entries, chain);
    }
  });
  return entries;
}

function emptyEvidence() {
  return {
    textSelectors: new Set(),
    textLabels: new Set(),
    ids: new Set(),
    points: new Set(),
    indexes: new Set(),
    traits: new Set(),
    childOf: new Set()
  };
}

function selectorText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function addEntryEvidence(evidence, entry) {
  if (entry.key === 'text') {
    const value = selectorText(entry.value);
    if (value) evidence.textSelectors.add(value);
  } else if (entry.key === 'id') {
    const value = normalized(entry.value);
    if (value) evidence.ids.add(value);
  } else if (entry.key === 'point') {
    const value = normalized(entry.value);
    if (value) evidence.points.add(value);
  } else if (entry.key === 'index' && Number.isInteger(entry.value) && entry.value >= 0) {
    evidence.indexes.add(String(entry.value));
  } else if (entry.key === 'traits'
    && ((typeof entry.value === 'string' && entry.value.trim())
      || (Array.isArray(entry.value) && entry.value.length > 0
        && entry.value.every((trait) => typeof trait === 'string' && trait.trim())))) {
    evidence.traits.add(stableJson(entry.value));
  } else if (entry.key === 'childOf' && entry.value && typeof entry.value === 'object') {
    evidence.childOf.add(stableJson(entry.value));
  }
}

function decodedQuoted(doubleQuoted, singleQuoted, backticked, bare) {
  if (doubleQuoted !== undefined) {
    try { return JSON.parse(`"${doubleQuoted}"`); } catch { return doubleQuoted; }
  }
  if (singleQuoted !== undefined) return singleQuoted.replace(/''/g, "'");
  return backticked ?? bare;
}

function addStructuredAssignments(source, evidence) {
  const assignment = /\b(text|id|point|index|traits)\s*:\s*(?:"((?:\\.|[^"\\])*)"|'([^']*)'|`([^`]*)`|([^\s,;)}\]`]+))/g;
  for (const match of String(source ?? '').matchAll(assignment)) {
    const value = decodedQuoted(match[2], match[3], match[4], match[5]);
    if (match[1] === 'index') {
      if (/^\d+$/.test(String(value))) evidence.indexes.add(String(Number(value)));
    } else if (match[1] === 'traits') {
      if (typeof value === 'string' && value.trim()) evidence.traits.add(stableJson(value));
    } else if (match[1] === 'text') {
      const text = selectorText(value);
      if (text) evidence.textSelectors.add(text);
    } else if (match[1] === 'id') {
      const id = normalized(value);
      if (id) evidence.ids.add(id);
    } else {
      const point = normalized(value);
      if (point) evidence.points.add(point);
    }
  }
}

function addKnowledgeLabels(source, evidence) {
  for (const match of String(source ?? '').matchAll(/"((?:\\.|[^"\\])+)"/g)) {
    const label = decodedQuoted(match[1], undefined, undefined, undefined);
    if (typeof label === 'string' && label.trim()) evidence.textLabels.add(label);
  }
  for (const match of String(source ?? '').matchAll(/`(\d{1,3}%,\d{1,3}%)`/g)) {
    evidence.points.add(match[1]);
  }
  addStructuredAssignments(source, evidence);
}

function candidateEvidence(uiArtifact) {
  const evidence = emptyEvidence();
  for (const element of Array.isArray(uiArtifact?.elements) ? uiArtifact.elements : []) {
    for (const label of [element?.text, element?.accessibilityText]) {
      if (typeof label === 'string' && label.trim()) evidence.textLabels.add(label.replace(/\r\n/g, '\n'));
    }
    for (const candidate of Array.isArray(element?.candidateSelectors) ? element.candidateSelectors : []) {
      if (candidate?.selector && typeof candidate.selector === 'object') {
        const entries = [];
        selectorEntriesFromValue(candidate.selector, 'discovery', entries);
        for (const entry of entries) addEntryEvidence(evidence, entry);
      }
      if (typeof candidate?.maestro === 'string') addStructuredAssignments(candidate.maestro, evidence);
    }
  }
  return evidence;
}

function mergeEvidence(target, source) {
  for (const key of Object.keys(target)) {
    for (const value of source[key]) target[key].add(value);
  }
  return target;
}

function digest(source) {
  return createHash('sha256').update(source).digest('hex');
}

function approvedPsychicBookEvidence(repoRoot) {
  const evidence = emptyEvidence();
  const evidenceBindings = [];
  const knowledge = path.join(repoRoot, 'docs', 'ai-testing', 'app-knowledge.md');
  if (existsSync(knowledge)) {
    const canonical = assertCanonicalRegularFile({
      artifactPath: knowledge, repoRoot, requiredArea: 'docs/ai-testing', label: 'PsychicBook app knowledge'
    });
    const source = readFileSync(canonical.path, 'utf8');
    addKnowledgeLabels(source, evidence);
    evidenceBindings.push(Object.freeze({
      path: canonical.path,
      relativePath: canonical.relativePath,
      requiredArea: 'docs/ai-testing',
      sha256: digest(source),
      kind: 'app-knowledge'
    }));
  }
  const screens = path.join(repoRoot, 'flows', '_screens');
  if (!existsSync(screens)) return { evidence, evidenceBindings };
  for (const name of readdirSync(screens).filter((entry) => /^pb-.*\.yaml$/.test(entry)).sort()) {
    const canonical = assertCanonicalRegularFile({
      artifactPath: path.join(screens, name), repoRoot, requiredArea: 'flows/_screens', label: 'reviewed PsychicBook screen flow'
    });
    const source = readFileSync(canonical.path, 'utf8');
    for (const entry of collectSelectorProvenanceEntries(source)) addEntryEvidence(evidence, entry);
    evidenceBindings.push(Object.freeze({
      path: canonical.path,
      relativePath: canonical.relativePath,
      requiredArea: 'flows',
      sha256: digest(source),
      kind: 'reviewed-screen-flow'
    }));
  }
  return { evidence, evidenceBindings };
}

function regexComplexityIsBounded(source) {
  if (Buffer.byteLength(source, 'utf8') > 512) return false;
  const stack = [{ containsQuantifier: false, containsAlternation: false }];
  let lastAtom = null;
  let quantifierCount = 0;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (character === '\\') {
      const escaped = source[index + 1] ?? '';
      if (/[1-9]/.test(escaped) || (escaped === 'k' && source[index + 2] === '<')) return false;
      index += 1;
      lastAtom = { group: null };
      continue;
    }
    if (character === '[') {
      let closed = false;
      for (index += 1; index < source.length; index += 1) {
        if (source[index] === '\\') index += 1;
        else if (source[index] === ']') { closed = true; break; }
      }
      if (!closed) return false;
      lastAtom = { group: null };
      continue;
    }
    if (character === '(') {
      if (source[index + 1] === '?') {
        if (source[index + 2] !== ':') return false;
        index += 2;
      }
      stack.push({ containsQuantifier: false, containsAlternation: false });
      lastAtom = null;
      continue;
    }
    if (character === ')') {
      if (stack.length === 1) return false;
      const group = stack.pop();
      const parent = stack.at(-1);
      parent.containsQuantifier ||= group.containsQuantifier;
      parent.containsAlternation ||= group.containsAlternation;
      lastAtom = { group };
      continue;
    }
    if (character === '|') {
      stack.at(-1).containsAlternation = true;
      lastAtom = null;
      continue;
    }
    let quantifierLength = 0;
    if (character === '*' || character === '+' || character === '?') quantifierLength = 1;
    else if (character === '{') {
      const match = source.slice(index).match(/^\{\d+(?:,\d*)?\}/);
      quantifierLength = match?.[0]?.length ?? 0;
    }
    if (quantifierLength > 0) {
      if (!lastAtom) return false;
      if (lastAtom.group?.containsQuantifier || lastAtom.group?.containsAlternation) return false;
      quantifierCount += 1;
      if (quantifierCount > 12) return false;
      stack.at(-1).containsQuantifier = true;
      index += quantifierLength - 1;
      continue;
    }
    if (character === '^' || character === '$') {
      lastAtom = null;
      continue;
    }
    lastAtom = { group: null };
  }
  return stack.length === 1;
}

function textHasProvenance(value, evidence) {
  const selector = selectorText(value);
  if (!selector) return false;
  if (!regexComplexityIsBounded(selector)) return false;
  if (evidence.textSelectors.has(selector)) return true;
  let expression;
  try {
    expression = new RegExp(`^(?:${selector})$`, 's');
  } catch {
    return false;
  }
  return [...evidence.textLabels].some((label) => Buffer.byteLength(label, 'utf8') <= 4096 && expression.test(label));
}

function validateEntries(entries, evidence, sourceLabel) {
  const errors = [];
  for (const entry of entries) {
    if (entry.key === 'text') {
      if (!textHasProvenance(entry.value, evidence)) {
        errors.push(`Selector provenance (${sourceLabel}): ${entry.command} text ${JSON.stringify(entry.value)} is not an exact approved selector or a full-string regex matching an approved UI label.`);
      }
    } else if (entry.key === 'id') {
      if (!evidence.ids.has(normalized(entry.value))) {
        errors.push(`Selector provenance (${sourceLabel}): ${entry.command} id ${JSON.stringify(entry.value)} is not exact structured evidence.`);
      }
    } else if (entry.key === 'point') {
      if (!evidence.points.has(normalized(entry.value))) {
        errors.push(`Selector provenance (${sourceLabel}): ${entry.command} point ${JSON.stringify(entry.value)} is not an exact approved value.`);
      }
    } else if (entry.key === 'index') {
      if (!Number.isInteger(entry.value) || entry.value < 0 || !evidence.indexes.has(String(entry.value))) {
        errors.push(`Selector provenance (${sourceLabel}): ${entry.command} index ${JSON.stringify(entry.value)} is not an exact approved value.`);
      }
    } else if (entry.key === 'traits') {
      if (!evidence.traits.has(stableJson(entry.value))) {
        errors.push(`Selector provenance (${sourceLabel}): ${entry.command} traits ${JSON.stringify(entry.value)} is not exact structured evidence.`);
      }
    } else if (entry.key === 'childOf' && !evidence.childOf.has(stableJson(entry.value))) {
      errors.push(`Selector provenance (${sourceLabel}): ${entry.command} childOf ${JSON.stringify(entry.value)} is not an exact approved relative selector.`);
    }
  }
  return errors;
}

function canonicalDependencySources(flowText, flowPath, repoRoot) {
  if (typeof flowPath !== 'string' || !flowPath.trim()) return { errors: [], sources: [] };
  const flowRoot = path.join(repoRoot, 'flows');
  const graph = inspectExternalRunFlowDependencies(flowText, { flowPath, dependencyRoot: flowRoot });
  const errors = graph.issues.map((issue) => `Selector provenance: ${issue}`);
  const sources = [];
  for (const dependency of graph.dependencies) {
    try {
      const canonical = assertCanonicalRegularFile({
        artifactPath: path.join(flowRoot, dependency), repoRoot, requiredArea: 'flows', label: 'runFlow dependency'
      });
      const source = readFileSync(canonical.path, 'utf8');
      sources.push({
        path: canonical.path,
        relativePath: canonical.relativePath,
        requiredArea: 'flows',
        sha256: digest(source),
        source
      });
    } catch (error) {
      errors.push(`Selector provenance: ${error.message}`);
    }
  }
  return { errors, sources };
}

export function inspectSelectorProvenance({
  flowText,
  flowPath,
  specContent,
  uiArtifact,
  appId,
  repoRoot = REPO_ROOT
}) {
  const evidence = candidateEvidence(uiArtifact);
  const specEvidence = emptyEvidence();
  addStructuredAssignments(specContent, specEvidence);
  mergeEvidence(evidence, specEvidence);
  let evidenceBindings = [];
  const errors = [];
  if (appId === 'net.psychicbook.app') {
    try {
      const approved = approvedPsychicBookEvidence(repoRoot);
      mergeEvidence(evidence, approved.evidence);
      evidenceBindings = approved.evidenceBindings;
    } catch (error) {
      errors.push(`Selector provenance: approved PsychicBook evidence is invalid: ${error.message}`);
    }
  }

  const graph = canonicalDependencySources(flowText, flowPath, repoRoot);
  errors.push(...graph.errors);
  const sources = [{
    path: flowPath ? path.resolve(flowPath) : null,
    relativePath: flowPath ? path.relative(repoRoot, path.resolve(flowPath)).split(path.sep).join('/') : '<generated-flow>',
    source: flowText
  }, ...graph.sources];
  for (const source of sources) {
    try {
      errors.push(...inspectSelectorPolicyExceptions(source.source).issues.map(
        (issue) => `Selector provenance (${source.relativePath}): ${issue}`
      ));
      errors.push(...validateEntries(collectSelectorProvenanceEntries(source.source), evidence, source.relativePath));
    } catch (error) {
      errors.push(`Selector provenance (${source.relativePath}): ${error.message}`);
    }
  }

  return Object.freeze({
    errors: Object.freeze(errors),
    dependencies: Object.freeze(graph.sources.map(({ source: _source, ...binding }) => Object.freeze(binding))),
    evidenceBindings: Object.freeze(evidenceBindings)
  });
}

export function validateSelectorProvenance(options) {
  return [...inspectSelectorProvenance(options).errors];
}

export function approvedRepositoryEvidenceForApp(appId, repoRoot = REPO_ROOT) {
  if (appId !== 'net.psychicbook.app') return '';
  const parts = [];
  const knowledge = path.join(repoRoot, 'docs', 'ai-testing', 'app-knowledge.md');
  if (existsSync(knowledge)) parts.push(readFileSync(knowledge, 'utf8'));
  const screens = path.join(repoRoot, 'flows', '_screens');
  if (existsSync(screens)) {
    for (const name of readdirSync(screens).filter((entry) => /^pb-.*\.yaml$/.test(entry)).sort()) {
      parts.push(readFileSync(path.join(screens, name), 'utf8'));
    }
  }
  return parts.join('\n');
}
