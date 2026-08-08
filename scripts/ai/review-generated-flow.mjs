#!/usr/bin/env node
// Static review of a generated Maestro flow against its spec. The mobile analog of
// review-generated-test.mjs: ports the format-independent checks (YAML/command lint,
// drift header, secrets, tag set-equality, AC coverage, single final assertion,
// forbidden selectors) and drops the TS-AST-specific ones.

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT } from '../lib/env.mjs';
import { parseFlowSpec, parseSpecHeader, readSpecFile, specSha256 } from './lib/spec-parser.mjs';
import {
  MAESTRO_COMMANDS,
  commandName,
  inspectExternalRunFlowDependencies,
  lintMaestroFlow,
  parseMaestroFlow,
  resolveCanonicalRunScriptTarget,
  selectorTextWarnings,
  walkCommands
} from './lib/maestro-yaml.mjs';
import { validateSelectorProvenance } from './lib/selector-provenance.mjs';

const RISKY_COMMANDS = new Set(['evalScript', 'runScript']);
const FLOWS_ROOT = path.resolve(REPO_ROOT, 'flows');
const PURE_GUARD_SCRIPT_PATHS = new Set([
  realpathSync(path.resolve(FLOWS_ROOT, '_scripts/require-test-phone.js'))
]);

// Compact secret-literal patterns (format-independent; ported intent).
const SECRET_PATTERNS = [
  { name: 'Bearer token', re: /\bBearer\s+[A-Za-z0-9._-]{20,}/ },
  { name: 'AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'Private key block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'Generic api key assignment', re: /\b(api[_-]?key|secret|token|password|passwd)\s*[:=]\s*['"][^'"\s]{8,}['"]/i },
  { name: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ }
];

const AUTOMATION_CONTRACT_KEYS = new Set(['requiredCommands', 'finalAssertion']);
const AUTOMATION_COMMAND_KEYS = new Set(['command', 'value', 'text', 'within', 'maxRetries', 'timeout']);
const FINAL_ASSERTION_KEYS = new Set(['command', 'text']);
const TIMED_AUTOMATION_COMMANDS = new Set(['extendedWaitUntil', 'waitForAnimationToEnd']);
const DIRECT_TEXT_COMMANDS = new Set([
  'tapOn', 'longPressOn', 'doubleTapOn', 'assertVisible', 'assertNotVisible',
  'copyTextFrom', 'scrollUntilVisible'
]);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function exactPath(value) {
  return path.resolve(value);
}

function repositoryRelative(value) {
  return path.relative(REPO_ROOT, exactPath(value)).split(path.sep).join('/');
}

function canonicalRunScriptTarget(value, logicalTargetFlowPath) {
  return resolveCanonicalRunScriptTarget(value, {
    declaringFlowPath: logicalTargetFlowPath,
    dependencyRoot: FLOWS_ROOT
  });
}

function isPureGuardScriptTarget(target) {
  return target?.canonicalPath !== undefined && PURE_GUARD_SCRIPT_PATHS.has(target.canonicalPath);
}

function commandText(name, item) {
  if (!isPlainObject(item)) return undefined;
  const body = item[name];
  if (DIRECT_TEXT_COMMANDS.has(name)) {
    if (typeof body === 'string') return body;
    return isPlainObject(body) && typeof body.text === 'string' ? body.text : undefined;
  }
  if (name === 'extendedWaitUntil' && isPlainObject(body) && typeof body.visible?.text === 'string') {
    return body.visible.text;
  }
  if (name === 'runFlow' && isPlainObject(body) && typeof body.when?.visible?.text === 'string') {
    return body.when.visible.text;
  }
  return undefined;
}

function headerPlacementIssue(flowText) {
  const lines = String(flowText).split(/\r?\n/);
  const separatorIndex = lines.findIndex((line) => /^---\s*$/.test(line));
  if (separatorIndex === -1) {
    return 'Flow is missing the YAML `---` config separator.';
  }
  const firstContent = lines.slice(separatorIndex + 1).find((line) => line.trim().length > 0);
  if (!firstContent || !/^\s*#\s*spec:\s*\S+\s+version:\s*\S+\s+sha256:\s*[a-f0-9]{64}\s*$/i.test(firstContent)) {
    return 'The drift header must be the first non-blank line after the YAML `---` separator.';
  }
  return undefined;
}

function analyzeAcStepLabels(flowText, requiredAcIds) {
  const issues = [];
  const mappings = [];
  const lines = String(flowText).split(/\r?\n/);
  const separatorIndex = lines.findIndex((line) => /^---\s*$/.test(line));
  let pending;
  for (let index = Math.max(separatorIndex + 1, 0); index < lines.length; index += 1) {
    const label = lines[index].match(/^#\s*(AC-\d{3})\s*:/);
    if (label) {
      if (pending) {
        issues.push(`Stacked AC labels ${pending.id} and ${label[1]} cannot bind to the same following top-level command group.`);
      }
      pending = { id: label[1], line: index + 1 };
      continue;
    }
    if (/^-\s+\S/.test(lines[index]) && pending) {
      mappings.push({ ...pending, commandLine: index + 1 });
      pending = undefined;
    }
  }
  if (pending) {
    issues.push(`${pending.id} step label at line ${pending.line} must bind to a following top-level command group.`);
  }

  const firstById = new Map();
  for (const mapping of mappings) {
    if (!firstById.has(mapping.id)) firstById.set(mapping.id, mapping);
  }
  const missing = requiredAcIds.filter((id) => !firstById.has(id));
  if (missing.length) {
    issues.push(`Acceptance criteria not mapped to top-level command groups: ${missing.join(', ')}. Use an anchored step label such as # AC-001: immediately before its group.`);
  }
  const ordered = requiredAcIds.map((id) => firstById.get(id)).filter(Boolean);
  if (ordered.some((mapping, index) => index > 0 && mapping.commandLine <= ordered[index - 1].commandLine)) {
    issues.push('AC command groups must follow the Acceptance Criteria spec order.');
  }
  return { issues, mappings };
}

function observedCommands(commands, logicalTargetFlowPath) {
  const observed = [];
  walkCommands(commands, (name, item, chain) => {
    if (!name) return;
    const body = isPlainObject(item) ? item[name] : undefined;
    observed.push({
      name,
      chain,
      value: typeof body === 'string' ? body : undefined,
      text: commandText(name, item),
      maxRetries: name === 'retry' && isPlainObject(body) ? body.maxRetries : undefined,
      timeout: TIMED_AUTOMATION_COMMANDS.has(name) && isPlainObject(body) ? body.timeout : undefined,
      runScriptTarget: name === 'runScript'
        ? canonicalRunScriptTarget(body, logicalTargetFlowPath)
        : undefined,
      item
    });
  });
  return observed;
}

function exactArray(left, right) {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function requirementWithin(requirement) {
  return requirement.within ?? [];
}

function requirementSummary(requirement) {
  const fields = [`command=${requirement.command}`];
  if (requirement.value !== undefined) fields.push(`value=${JSON.stringify(requirement.value)}`);
  if (requirement.text !== undefined) fields.push(`text=${JSON.stringify(requirement.text)}`);
  const within = requirementWithin(requirement);
  fields.push(`within=${within.length > 0 ? within.join(' > ') : '<top-level>'}`);
  if (requirement.maxRetries !== undefined) fields.push(`maxRetries=${requirement.maxRetries}`);
  if (requirement.timeout !== undefined) fields.push(`timeout=${requirement.timeout}`);
  return fields.join(', ');
}

function matchesRequirement(observed, requirement, logicalTargetFlowPath) {
  let valueMatches = requirement.value === undefined || observed.value === requirement.value;
  if (requirement.command === 'runScript' && requirement.value !== undefined) {
    const requiredTarget = canonicalRunScriptTarget(requirement.value, logicalTargetFlowPath);
    valueMatches = requiredTarget.error === undefined &&
      observed.runScriptTarget?.canonicalPath === requiredTarget.canonicalPath;
  }
  return observed.name === requirement.command &&
    valueMatches &&
    (requirement.text === undefined || observed.text === requirement.text) &&
    exactArray(observed.chain, requirementWithin(requirement)) &&
    (requirement.maxRetries === undefined || observed.maxRetries === requirement.maxRetries) &&
    (requirement.timeout === undefined || observed.timeout === requirement.timeout);
}

function isFullySpecifiedRequirement(requirement) {
  return requirement.value !== undefined || requirement.text !== undefined
    || requirement.maxRetries !== undefined || requirement.timeout !== undefined;
}

function exactCardinalityIssues(requiredCommands, observed, caseId, logicalTargetFlowPath) {
  const groups = new Map();
  for (const requirement of requiredCommands.filter(isFullySpecifiedRequirement)) {
    const canonicalTarget = requirement.command === 'runScript' && requirement.value !== undefined
      ? canonicalRunScriptTarget(requirement.value, logicalTargetFlowPath).canonicalPath
      : undefined;
    const key = JSON.stringify({
      command: requirement.command,
      value: canonicalTarget ?? requirement.value,
      text: requirement.text,
      within: requirementWithin(requirement),
      maxRetries: requirement.maxRetries,
      timeout: requirement.timeout
    });
    const group = groups.get(key) ?? { requirement, expectedCount: 0 };
    group.expectedCount += 1;
    groups.set(key, group);
  }

  const issues = [];
  for (const { requirement, expectedCount } of groups.values()) {
    const actualCount = observed.filter((command) => matchesRequirement(
      command,
      requirement,
      logicalTargetFlowPath
    )).length;
    if (actualCount !== expectedCount) {
      issues.push(`Data case ${caseId} automation required command cardinality must be exactly ${expectedCount} for ${requirementSummary(requirement)}; found ${actualCount}.`);
    }
  }
  return issues;
}

function requiredStateChangingRunScriptGroups(requiredCommands, logicalTargetFlowPath) {
  const groups = new Map();
  for (const requirement of requiredCommands) {
    if (requirement.command !== 'runScript' || requirement.value === undefined ||
        !isFullySpecifiedRequirement(requirement)) {
      continue;
    }
    const target = canonicalRunScriptTarget(requirement.value, logicalTargetFlowPath);
    if (target.error || isPureGuardScriptTarget(target)) continue;
    const group = groups.get(target.canonicalPath) ?? { requirement, target, expectedCount: 0 };
    group.expectedCount += 1;
    groups.set(target.canonicalPath, group);
  }
  return groups;
}

function globalStateChangingRunScriptCardinalityIssues(
  requiredCommands,
  observed,
  caseId,
  logicalTargetFlowPath
) {
  const groups = requiredStateChangingRunScriptGroups(requiredCommands, logicalTargetFlowPath);

  const issues = [];
  for (const { requirement, target, expectedCount } of groups.values()) {
    const actualCount = observed.filter((command) =>
      command.name === 'runScript' && command.runScriptTarget?.canonicalPath === target.canonicalPath
    ).length;
    if (actualCount !== expectedCount) {
      issues.push(
        `Data case ${caseId} state-changing runScript target ${JSON.stringify(requirement.value)} ` +
        `(canonical ${JSON.stringify(target.displayPath)}) must occur globally exactly ${expectedCount} ` +
        `time(s) across all nesting depths; found ${actualCount}.`
      );
    }
  }
  return issues;
}

function externalStateChangingRunScriptIssues(
  requiredCommands,
  externalRunScripts,
  caseId,
  logicalTargetFlowPath
) {
  const requiredGroups = requiredStateChangingRunScriptGroups(requiredCommands, logicalTargetFlowPath);
  const issues = [];
  for (const record of externalRunScripts) {
    if (record.target.error) continue;
    const requiredGroup = requiredGroups.get(record.target.canonicalPath);
    if (!requiredGroup) continue;
    const rawValue = JSON.stringify(record.rawValue) ?? String(record.rawValue);
    const within = record.chain.length > 0 ? ` within ${record.chain.join(' > ')}` : '';
    issues.push(
      `Data case ${caseId} external runFlow dependency ${JSON.stringify(record.displayPath)} invokes ` +
      `state-changing runScript target ${rawValue} (canonical ${JSON.stringify(record.target.displayPath)})` +
      `${within}, which is required by the automation contract; required state mutation must occur only ` +
      'top-level in the business flow.'
    );
  }
  return issues;
}

function hasLeadingFreshLaunch(commands, logicalTargetFlowPath) {
  return commands.some((item, index) => {
    if (commandName(item) !== 'launchApp' || !isPlainObject(item) ||
        !isPlainObject(item.launchApp) || item.launchApp.clearState !== true) {
      return false;
    }
    return commands.slice(0, index).every((preceding) => {
      if (commandName(preceding) !== 'runScript' || !isPlainObject(preceding)) return false;
      return isPureGuardScriptTarget(canonicalRunScriptTarget(preceding.runScript, logicalTargetFlowPath));
    });
  });
}

// The optional per-data-case automation contract makes business-semantic acceptance
// machine-checkable without coupling the reviewer to a particular Flow ID. Command
// requirements are matched as an ordered subsequence of Maestro's depth-first command
// walk. `within` is the exact enclosing command chain (defaulting to top-level `[]`),
// and fully specified requirements also have exact cardinality at that depth. Scalar
// runScript values use their canonical paths relative to the declared logical target;
// state-changing contract scripts additionally have exact global cardinality. `value`
// covers other scalar command bodies and `text` covers a command's selector or condition.
export function validateAutomationContract(
  automation,
  caseId = 'unknown',
  { logicalTargetFlowPath } = {}
) {
  const errors = [];
  const prefix = `Data case ${caseId} automation`;
  if (!isPlainObject(automation)) {
    return [`${prefix} must be an object.`];
  }
  for (const key of Object.keys(automation)) {
    if (!AUTOMATION_CONTRACT_KEYS.has(key)) errors.push(`${prefix} has unsupported field "${key}".`);
  }
  if (!Array.isArray(automation.requiredCommands) || automation.requiredCommands.length === 0) {
    errors.push(`${prefix}.requiredCommands must be a non-empty array.`);
  } else {
    for (const [index, requirement] of automation.requiredCommands.entries()) {
      const label = `${prefix}.requiredCommands[${index}]`;
      if (!isPlainObject(requirement)) {
        errors.push(`${label} must be an object.`);
        continue;
      }
      for (const key of Object.keys(requirement)) {
        if (!AUTOMATION_COMMAND_KEYS.has(key)) errors.push(`${label} has unsupported field "${key}".`);
      }
      if (typeof requirement.command !== 'string' || !MAESTRO_COMMANDS.has(requirement.command)) {
        errors.push(`${label}.command must name a supported Maestro command.`);
      }
      if (requirement.value !== undefined && typeof requirement.value !== 'string') {
        errors.push(`${label}.value must be a string when provided.`);
      }
      if (requirement.command === 'runScript' && typeof requirement.value === 'string' && logicalTargetFlowPath) {
        const target = canonicalRunScriptTarget(requirement.value, logicalTargetFlowPath);
        if (target.error) {
          errors.push(`${label} runScript target ${JSON.stringify(requirement.value)} ${target.error}.`);
        }
      }
      if (requirement.text !== undefined && typeof requirement.text !== 'string') {
        errors.push(`${label}.text must be a string when provided.`);
      }
      if (requirement.value !== undefined && requirement.text !== undefined) {
        errors.push(`${label} must use either value or text, not both.`);
      }
      if (requirement.within !== undefined && (!Array.isArray(requirement.within) ||
          requirement.within.some((name) => typeof name !== 'string' || !MAESTRO_COMMANDS.has(name)))) {
        errors.push(`${label}.within must be an array of supported enclosing command names.`);
      }
      if (requirement.maxRetries !== undefined &&
          (requirement.command !== 'retry' || !Number.isInteger(requirement.maxRetries) || requirement.maxRetries < 0)) {
        errors.push(`${label}.maxRetries is allowed only on retry and must be a non-negative integer.`);
      }
      if (requirement.timeout !== undefined &&
          (!TIMED_AUTOMATION_COMMANDS.has(requirement.command)
            || !Number.isInteger(requirement.timeout)
            || requirement.timeout < 1)) {
        errors.push(`${label}.timeout is allowed only on timed wait commands and must be a positive integer.`);
      }
    }
  }
  const finalAssertion = automation.finalAssertion;
  if (!isPlainObject(finalAssertion)) {
    errors.push(`${prefix}.finalAssertion must be an object.`);
  } else {
    for (const key of Object.keys(finalAssertion)) {
      if (!FINAL_ASSERTION_KEYS.has(key)) errors.push(`${prefix}.finalAssertion has unsupported field "${key}".`);
    }
    if (finalAssertion.command !== 'assertVisible') {
      errors.push(`${prefix}.finalAssertion.command must be "assertVisible".`);
    }
    if (typeof finalAssertion.text !== 'string' || !finalAssertion.text.trim()) {
      errors.push(`${prefix}.finalAssertion.text must be a non-empty string.`);
    }
  }
  return errors;
}

export function reviewFlow({ specPath, flowPath, expectedTargetPath, enforcePhysicalTarget = true, selectorProvenance }) {
  const issues = [];
  const add = (severity, message) => issues.push({ severity, message });

  const specContent = readSpecFile(specPath);
  const spec = parseFlowSpec(specContent);
  const flowText = readFileSync(flowPath, 'utf8');

  // 1. Structural lint (valid YAML, known commands, runFlow targets, forbidden selectors).
  for (const issue of lintMaestroFlow(flowText, { flowPath }).issues) {
    add('error', issue);
  }

  let parsed;
  try {
    parsed = parseMaestroFlow(flowText);
  } catch (error) {
    add('error', error.message);
    return issues; // cannot proceed without a parse
  }

  if (selectorProvenance) {
    for (const message of validateSelectorProvenance({
      flowText,
      flowPath,
      specContent,
      uiArtifact: selectorProvenance.uiArtifact,
      appId: selectorProvenance.appId ?? parsed.config?.appId,
      repoRoot: selectorProvenance.repoRoot ?? REPO_ROOT
    })) {
      add('error', message);
    }
  }

  // 2. Drift header must bind the exact spec path, version, and behavioral sha256.
  const expectedSha = specSha256(specContent);
  const expectedSpecPath = repositoryRelative(specPath);
  const header = parseSpecHeader(flowText);
  const placementIssue = headerPlacementIssue(flowText);
  if (placementIssue) add('error', placementIssue);
  if (!header) {
    add('error', `Missing drift header comment. Add: # spec: ${expectedSpecPath} version:${spec.metadata['Spec Version'] ?? ''} sha256:${expectedSha}`);
  } else {
    if (header.specPath !== expectedSpecPath) {
      add('error', `Drift header spec path "${header.specPath}" does not exactly match "${expectedSpecPath}".`);
    }
    if (header.specVersion !== String(spec.metadata['Spec Version'] ?? '')) {
      add('error', `Drift header spec version "${header.specVersion}" does not exactly match "${spec.metadata['Spec Version'] ?? ''}".`);
    }
    if (header.sha256 !== expectedSha) {
      add('error', `Drift header sha256 (${header.sha256.slice(0, 12)}…) does not match the spec (${expectedSha.slice(0, 12)}…). Regenerate or update the header.`);
    }
  }

  // 3. App and flow identity must agree with non-auto metadata declarations.
  if (!parsed.config?.appId) {
    add('error', 'Flow config document must declare `appId`.');
  }
  const declaredAppId = String(spec.metadata['App Id'] ?? '').trim();
  if (declaredAppId && declaredAppId.toLowerCase() !== 'auto' && parsed.config?.appId !== declaredAppId) {
    add('error', `Flow appId "${parsed.config?.appId ?? ''}" does not exactly match spec App Id "${declaredAppId}".`);
  }
  const declaredLaunchState = String(spec.metadata['Launch State'] ?? '').trim().toLowerCase();
  const declaredTarget = String(spec.metadata['Target Flow File'] ?? '').trim();
  const logicalTargetFlowPath = declaredTarget ? path.resolve(REPO_ROOT, declaredTarget) : undefined;
  if (declaredLaunchState === 'fresh' && !hasLeadingFreshLaunch(parsed.commands, logicalTargetFlowPath)) {
    add('error', 'Spec Launch State "fresh" requires a top-level `launchApp` mapping with `clearState: true` before any UI or state-changing command; only explicitly approved pure guard runScripts may precede it.');
  }
  if (!declaredTarget) {
    add('error', 'Spec Metadata must declare Target Flow File for static review.');
  } else {
    if (expectedTargetPath !== undefined && declaredTarget !== String(expectedTargetPath)) {
      add('error', `Logical target path "${String(expectedTargetPath)}" does not exactly match spec Target Flow File "${declaredTarget}".`);
    }
    if (enforcePhysicalTarget && exactPath(flowPath) !== exactPath(path.resolve(REPO_ROOT, declaredTarget))) {
      add('error', `Reviewed physical flow path "${repositoryRelative(flowPath)}" does not exactly match spec Target Flow File "${declaredTarget}".`);
    }
  }

  // 4. Tag set-equality with spec Metadata Tags.
  const specTags = new Set((spec.metadata.Tags ?? '').split(/\s+/).filter(Boolean));
  const flowTags = new Set(
    Array.isArray(parsed.config?.tags) ? parsed.config.tags.map((t) => String(t).trim()).filter(Boolean) : []
  );
  if (specTags.size > 0) {
    const missing = [...specTags].filter((t) => !flowTags.has(t));
    const extra = [...flowTags].filter((t) => !specTags.has(t));
    if (missing.length || extra.length) {
      add('error', `Flow tags must equal spec Tags. Missing: [${missing.join(', ')}] Extra: [${extra.join(', ')}].`);
    }
  }

  // 5. AC labels must map one-at-a-time to ordered top-level command groups.
  for (const issue of analyzeAcStepLabels(flowText, spec.acceptanceCriteria).issues) add('error', issue);

  // 6. Secret literals.
  for (const { name, re } of SECRET_PATTERNS) {
    if (re.test(flowText)) {
      add('error', `Possible ${name} literal in the flow. Secrets must never be committed in flows.`);
    }
  }

  // 7. The final top-level command must be a visible assertion proving the outcome.
  const topCommands = parsed.commands.map((item) => commandName(item)).filter(Boolean);
  if (!topCommands.includes('assertVisible')) {
    add('error', 'Flow has no assertVisible assertion. End with assertVisible proving the business outcome.');
  } else if (topCommands[topCommands.length - 1] !== 'assertVisible') {
    add('error', 'The last top-level command must be assertVisible proving the business outcome.');
  }

  // 8. Risky scripting commands.
  walkCommands(parsed.commands, (name) => {
    if (name && RISKY_COMMANDS.has(name)) {
      add('warning', `Flow uses \`${name}\`. Prefer declarative Maestro commands; scripting is harder to review.`);
    }
  });

  const retryGraph = inspectExternalRunFlowDependencies(flowText, { flowPath });
  for (const issue of retryGraph.issues) add('error', issue);
  const externalRunScripts = retryGraph.runScripts.filter((record) => record.sourceKind === 'external');
  for (const record of externalRunScripts) {
    if (!record.target.error) continue;
    const rawValue = JSON.stringify(record.rawValue) ?? String(record.rawValue);
    const within = record.chain.length > 0 ? ` within ${record.chain.join(' > ')}` : '';
    add(
      'error',
      `External runFlow dependency ${JSON.stringify(record.displayPath)} runScript target ` +
      `${rawValue}${within} ${record.target.error}.`
    );
  }
  const allowedRetries = Number(spec.stability.allowedRetries);
  if (!Number.isInteger(allowedRetries) || allowedRetries < 0) {
    add('error', `Spec Allowed Retries must be a non-negative integer (found "${spec.stability.allowedRetries ?? ''}").`);
  } else {
    for (const retry of retryGraph.retries) {
      const maxRetries = retry.maxRetries;
      const location = exactPath(retry.flowPath) === exactPath(flowPath)
        ? ''
        : `External runFlow dependency "${retry.displayPath}" `;
      if (!Number.isInteger(maxRetries) || maxRetries < 0) {
        add('error', `${location}has a retry command without a non-negative integer maxRetries.`);
      } else if (maxRetries > allowedRetries) {
        add('error', `${location}declares retry maxRetries ${maxRetries}, which exceeds spec Allowed Retries ${allowedRetries}.`);
      }
    }
  }

  // 9. Data-case salients and optional automation contracts are executable semantic checks.
  const dataCases = spec.dataCasesJson?.value;
  if (spec.dataCasesJson?.error) {
    add('error', spec.dataCasesJson.error);
  } else if (!Array.isArray(dataCases)) {
    add('error', 'Data Cases as JSON must be an array for static review.');
  }
  const observed = observedCommands(parsed.commands, logicalTargetFlowPath);
  for (const command of observed) {
    if (command.name === 'runScript' && command.runScriptTarget?.error) {
      add('error', `Flow runScript target ${JSON.stringify(command.value)} ${command.runScriptTarget.error}.`);
    }
  }
  const salients = (Array.isArray(dataCases) ? dataCases : [])
    .map((dataCase) => dataCase?.expected?.salient)
    .filter((salient) => typeof salient === 'string' && salient.trim());
  for (const salient of salients) {
    const asserted = observed.some((command) => command.name === 'assertVisible' &&
      typeof command.text === 'string' && command.text.includes(salient));
    if (!asserted) {
      add('error', `Data-case salient is not asserted by an assertVisible selector: "${salient.slice(0, 60)}".`);
    }
  }
  for (const dataCase of Array.isArray(dataCases) ? dataCases : []) {
    if (!isPlainObject(dataCase) || dataCase.automation === undefined) continue;
    const caseId = typeof dataCase.caseId === 'string' ? dataCase.caseId : 'unknown';
    const contractErrors = validateAutomationContract(dataCase.automation, caseId, {
      logicalTargetFlowPath
    });
    for (const message of contractErrors) add('error', message);
    if (contractErrors.length) continue;

    const cardinalityIssues = [
      ...exactCardinalityIssues(
        dataCase.automation.requiredCommands,
        observed,
        caseId,
        logicalTargetFlowPath
      ),
      ...globalStateChangingRunScriptCardinalityIssues(
        dataCase.automation.requiredCommands,
        observed,
        caseId,
        logicalTargetFlowPath
      )
    ];
    for (const message of cardinalityIssues) add('error', message);
    for (const message of externalStateChangingRunScriptIssues(
      dataCase.automation.requiredCommands,
      externalRunScripts,
      caseId,
      logicalTargetFlowPath
    )) {
      add('error', message);
    }
    if (cardinalityIssues.length === 0) {
      let observedIndex = 0;
      for (const requirement of dataCase.automation.requiredCommands) {
        const matchIndex = observed.findIndex((command, index) =>
          index >= observedIndex && matchesRequirement(command, requirement, logicalTargetFlowPath)
        );
        if (matchIndex === -1) {
          add('error', `Data case ${caseId} automation required command is missing or out of depth-first order: ${requirementSummary(requirement)}.`);
          break;
        }
        observedIndex = matchIndex + 1;
      }
    }
    const finalAssertion = dataCase.automation.finalAssertion;
    const finalCommand = parsed.commands.at(-1);
    if (commandName(finalCommand) !== finalAssertion.command || commandText(finalAssertion.command, finalCommand) !== finalAssertion.text) {
      add('error', `Data case ${caseId} automation final assertion must exactly match ${finalAssertion.command} text=${JSON.stringify(finalAssertion.text)}.`);
    }
  }

  // 10. Negative-case coverage: warn when a spec NEG id is not referenced by this flow.
  const specNegIds = [...new Set(
    [...(spec.sections['Negative Cases'] ?? '').matchAll(/\bNEG-\d{3}\b/g)].map((m) => m[0])
  )];
  const flowNegIds = new Set([...flowText.matchAll(/\bNEG-\d{3}\b/g)].map((m) => m[0]));
  const uncoveredNeg = specNegIds.filter((id) => !flowNegIds.has(id));
  if (uncoveredNeg.length) {
    add('warning', `Negative cases not covered by this flow: ${uncoveredNeg.join(', ')}. Add assertions or a dedicated negative flow.`);
  }

  // 11. Coordinate/index selectors are resolution-fragile tech debt even when justified.
  const coordLines = flowText.split(/\r?\n/)
    .map((line, i) => ({ line, n: i + 1 }))
    .filter(({ line }) => /^\s*(point|index|childOf)\s*:/.test(line));
  if (coordLines.length) {
    add('warning', `${coordLines.length} coordinate/index selector(s) (line ${coordLines.map((c) => c.n).join(', ')}). These are resolution-fragile; prefer labels/relative selectors and file an app accessibility bug.`);
  }

  // 12. Real email / PII literal — prefer a ${TEST_EMAIL} variable injected at runtime.
  const emailMatch = flowText.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  if (emailMatch && !flowText.includes('${')) {
    add('warning', `Real email literal "${emailMatch[0]}" in the flow. Inject it as a \${TEST_EMAIL} Maestro variable at runtime instead of committing PII.`);
  }

  // 13. Maestro text-matching pitfalls (regex metacharacters / newlines in `text:`).
  for (const warning of selectorTextWarnings(flowText)) {
    add('warning', warning);
  }

  return issues;
}

export function parseArgs(args) {
  const parsed = { spec: undefined, test: undefined };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--spec') { parsed.spec = args[++i]; continue; }
    if (args[i] === '--test') { parsed.test = args[++i]; continue; }
    if (args[i] === '--flow') { parsed.test = args[++i]; continue; }
  }
  return parsed;
}

function printHelp() {
  console.log(`Usage:
  node scripts/ai/review-generated-flow.mjs --spec specs/<flow>.md --test flows/<type>/<flow>.yaml

Static review. Exits 1 when any error-severity issue is found.`);
}

function runCli() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    printHelp();
    return;
  }
  const args = parseArgs(process.argv.slice(2));
  if (!args.spec || !args.test || !existsSync(args.spec) || !existsSync(args.test)) {
    console.error('Both --spec and --test must point to existing files.');
    printHelp();
    process.exit(1);
  }

  const issues = reviewFlow({ specPath: args.spec, flowPath: args.test });
  const errors = issues.filter((i) => i.severity === 'error');
  const warnings = issues.filter((i) => i.severity === 'warning');

  if (!issues.length) {
    console.log(`Review passed: ${path.basename(args.test)} conforms to ${path.basename(args.spec)}.`);
    return;
  }
  for (const issue of issues) {
    console.log(`[${issue.severity.toUpperCase()}] ${issue.message}`);
  }
  console.log(`\n${errors.length} error(s), ${warnings.length} warning(s).`);
  if (errors.length) {
    process.exit(1);
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli();
}
