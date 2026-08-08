// Maestro flow YAML parsing + linting — the mobile analog of the web framework's
// ts-ast.mjs / `tsc --noEmit` stage. A Maestro flow is a two-document YAML file:
//   appId: com.example.app          # document 0: config (map)
//   ---
//   - launchApp                     # document 1: an ordered sequence of commands
//   - tapOn: { id: "login_button" }
//
// Uses the `yaml` package (pure JS). Exposes plausibility + lint used by the brain
// output guard, the static reviewer, and the execution gate.

import fs from 'node:fs';
import path from 'node:path';

import { isMap, isSeq, parseAllDocuments } from 'yaml';

// Commands that may appear as a bare string item (`- back`) AND/OR as a mapping key.
export const MAESTRO_COMMANDS = new Set([
  'launchApp', 'stopApp', 'killApp', 'clearState', 'clearKeychain',
  'tapOn', 'longPressOn', 'doubleTapOn', 'tap',
  'inputText', 'inputRandomText', 'inputRandomEmail', 'inputRandomNumber', 'inputRandomPersonName', 'eraseText', 'pasteText', 'copyTextFrom',
  'assertVisible', 'assertNotVisible', 'assertTrue', 'assertNoDefectsWithAi', 'assertWithAi',
  'scroll', 'scrollUntilVisible', 'swipe',
  'back', 'pressKey', 'hideKeyboard',
  'openLink', 'runFlow', 'runScript', 'evalScript',
  'waitForAnimationToEnd', 'extendedWaitUntil', 'wait',
  'takeScreenshot', 'startRecording', 'stopRecording',
  'repeat', 'retry',
  'setLocation', 'setOrientation', 'travel', 'addMedia',
  'inputText', 'toggleAirplaneMode', 'setAirplaneMode',
  'assertVisibleWithAi', 'extractTextWithAi'
]);

// Selectors that are forbidden in generated flows (brittle / non-grounded) UNLESS a
// `# selector-policy:exception <reason>` comment justifies them (for genuinely
// unlabeled elements, e.g. icon-only nav with no accessibility label).
const FORBIDDEN_SELECTOR_KEYS = new Set(['point', 'index', 'childOf']);
const DIRECT_SELECTOR_KEYS = new Set([
  'text', 'id', 'point', 'index', 'childOf', 'containsChild', 'containsDescendants',
  'above', 'below', 'leftOf', 'rightOf', 'traits'
]);

function hasSelectorValue(key, value) {
  if (key === 'text' || key === 'id' || key === 'point') {
    return typeof value === 'string' && value.trim().length > 0;
  }
  if (key === 'index') return Number.isInteger(value) && value >= 0;
  if (key === 'traits') {
    return (typeof value === 'string' && value.trim().length > 0)
      || (Array.isArray(value) && value.length > 0 && value.every((trait) => typeof trait === 'string' && trait.trim()));
  }
  return value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;
}

function hasDirectSelector(body) {
  if (typeof body === 'string') return body.trim().length > 0;
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  return Object.entries(body).some(([key, value]) => DIRECT_SELECTOR_KEYS.has(key) && hasSelectorValue(key, value));
}

function lineIndexAtOffset(lineStarts, offset) {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    if (lineStarts[middle] <= offset) low = middle + 1;
    else high = middle - 1;
  }
  return Math.max(0, high);
}

function sourceLines(source) {
  const lines = source.split(/\r?\n/);
  const starts = [];
  let offset = 0;
  for (const line of lines) {
    starts.push(offset);
    offset += line.length + (source.slice(offset + line.length, offset + line.length + 2) === '\r\n' ? 2 : 1);
  }
  return { lines, starts };
}

function boundSelectorException(lines, commandLine, commandIndent) {
  for (let index = commandLine - 1; index >= 0; index -= 1) {
    const rawLine = lines[index];
    if (!rawLine.trim()) break;
    const comment = rawLine.match(/^(\s*)#(.*)$/);
    if (!comment || comment[1].length !== commandIndent) break;
    const marker = comment[2].match(/^\s*selector-policy:exception(?:\s+(.*?))?\s*$/i);
    if (marker) {
      return marker[1]?.trim()
        ? Object.freeze({ reason: marker[1].trim(), line: index + 1 })
        : null;
    }
  }
  return null;
}

function collectForbiddenSelectorNodes(node, forbidden, nestedCommandSequences) {
  if (isMap(node)) {
    for (const pair of node.items) {
      const key = String(pair.key?.value ?? '');
      if (FORBIDDEN_SELECTOR_KEYS.has(key)) {
        forbidden.push({ key, offset: pair.key?.range?.[0] ?? node.range?.[0] ?? 0 });
      }
      if (key === 'commands' && isSeq(pair.value)) {
        nestedCommandSequences.push(pair.value);
        continue;
      }
      collectForbiddenSelectorNodes(pair.value, forbidden, nestedCommandSequences);
    }
    return;
  }
  if (isSeq(node)) {
    for (const item of node.items) collectForbiddenSelectorNodes(item, forbidden, nestedCommandSequences);
  }
}

// One raw/structured authority for brittle-selector exception binding. A reasoned marker
// is valid only in the contiguous same-indentation comment block immediately above the
// enclosing command. YAML AST keys locate block and inline selectors without regex drift.
export function inspectSelectorPolicyExceptions(code) {
  const source = String(code ?? '');
  const documents = parseAllDocuments(source);
  if (documents.some((document) => document.errors?.length)) {
    return Object.freeze({ issues: Object.freeze([]), bindings: Object.freeze([]) });
  }
  const commandDocument = documents.find((document) => isSeq(document.contents));
  if (!commandDocument) {
    return Object.freeze({ issues: Object.freeze([]), bindings: Object.freeze([]) });
  }
  const { lines, starts } = sourceLines(source);
  const bindings = [];
  const issues = [];

  const inspectCommands = (sequence) => {
    for (const item of sequence.items) {
      if (!isMap(item) || item.items.length !== 1) continue;
      const commandPair = item.items[0];
      const command = String(commandPair.key?.value ?? '');
      const commandOffset = commandPair.key?.range?.[0] ?? item.range?.[0] ?? 0;
      const commandLineIndex = lineIndexAtOffset(starts, commandOffset);
      const commandLine = lines[commandLineIndex] ?? '';
      const commandPrefix = commandLine.match(/^(\s*)-\s+/);
      const commandIndent = commandPrefix?.[1]?.length ?? commandLine.match(/^\s*/)?.[0]?.length ?? 0;
      const forbidden = [];
      const nestedCommandSequences = [];
      collectForbiddenSelectorNodes(commandPair.value, forbidden, nestedCommandSequences);
      const exception = boundSelectorException(lines, commandLineIndex, commandIndent);
      const selectors = forbidden.map((selector) => Object.freeze({
        key: selector.key,
        line: lineIndexAtOffset(starts, selector.offset) + 1
      }));
      bindings.push(Object.freeze({
        command,
        commandLine: commandLineIndex + 1,
        commandIndent,
        exception,
        forbiddenSelectors: Object.freeze(selectors)
      }));
      if (!exception) {
        for (const selector of selectors) {
          issues.push(`Forbidden \`${selector.key}\` selector at line ${selector.line} requires a reasoned \`# selector-policy:exception <reason>\` comment immediately above the enclosing command at the same indentation. Prefer \`id:\`/\`text:\` grounded in discovery when a semantic selector exists.`);
        }
      }
      for (const nested of nestedCommandSequences) inspectCommands(nested);
    }
  };

  inspectCommands(commandDocument.contents);
  return Object.freeze({ issues: Object.freeze(issues), bindings: Object.freeze(bindings) });
}

export function forbiddenSelectorIssues(code) {
  return [...inspectSelectorPolicyExceptions(code).issues];
}

// Maestro matches `text:` values as a REGEX (after whitespace normalization). This flags
// `text:` literals that will silently mis-match because of that: unescaped regex
// metacharacters meant literally (e.g. "year?"), or embedded newlines / compound labels.
// Returns advisory warnings (with line numbers). Skips values that are intentional regex
// (start with `.*`) or contain a `${...}` variable/expression.
const LITERAL_REGEX_METACHARS = /[?+()[\]{}|^$]/;
const SIMPLE_ALTERNATION_REGEX = /^(?:\^)?\([^()]*\|[^()]*\)(?:\$)?$/;
export function selectorTextWarnings(code) {
  const lines = String(code ?? '').split(/\r?\n/);
  const warnings = [];
  for (let i = 0; i < lines.length; i += 1) {
    const match = lines[i].match(/^\s*text:\s*(.+?)\s*$/);
    if (!match) {
      continue;
    }
    let value = match[1].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    const intentionalRegex = value.startsWith('.*')
      || value.includes('${')
      || SIMPLE_ALTERNATION_REGEX.test(value);
    if (!intentionalRegex && LITERAL_REGEX_METACHARS.test(value)) {
      const ch = value.match(LITERAL_REGEX_METACHARS)[0];
      warnings.push(`Line ${i + 1}: \`text:\` "${value.slice(0, 40)}" contains regex metacharacter \`${ch}\` — Maestro matches text as a regex, so a literal \`${ch}\` may not match. Escape it (\\${ch}) or wrap the value in \`.*…*\`.`);
    }
    if (value.includes('\\n')) {
      warnings.push(`Line ${i + 1}: \`text:\` contains a newline — compound/multiline labels do not full-match. Match a single line or wrap in \`.*…*\`.`);
    }
  }
  return warnings;
}

// Parses a flow's two documents. Throws on malformed YAML. Returns
// { documents, config, commands } where commands is the last sequence document.
export function parseMaestroFlow(code) {
  const docs = parseAllDocuments(String(code ?? ''));
  const errors = docs.flatMap((doc) => doc.errors ?? []);
  if (errors.length > 0) {
    throw new Error(`Invalid YAML: ${errors[0].message}`);
  }

  // Maestro flows have no legitimate need for anchors/aliases. Disabling alias
  // resolution prevents cyclic or exponentially expanded command graphs from
  // reaching recursive semantic traversal.
  const jsDocs = docs.map((doc) => doc.toJS({ maxAliasCount: 0 }));
  const config = jsDocs.find((doc) => doc && typeof doc === 'object' && !Array.isArray(doc)) ?? null;
  const commands = jsDocs.find((doc) => Array.isArray(doc)) ?? null;

  return { documents: jsDocs, config, commands };
}

// Quick plausibility check before any extracted block may be written to disk:
// parses as YAML, the config document carries a non-empty appId string, and the
// command document is a non-empty sequence. Rejects prose, truncated tails, and
// single-block snippets that happen to sit inside a fence.
export function isPlausibleMaestroYaml(code) {
  if (!code || !String(code).trim()) {
    return false;
  }
  let parsed;
  try {
    parsed = parseMaestroFlow(code);
  } catch {
    return false;
  }

  const appId = parsed.config?.appId;
  const hasAppId = typeof appId === 'string' && appId.trim().length > 0;
  const hasCommands = Array.isArray(parsed.commands) && parsed.commands.length > 0;
  return hasAppId && hasCommands;
}

// Returns the command name for a single flow item (bare string or single-key map),
// or undefined when the shape is not a recognizable command.
export function commandName(item) {
  if (typeof item === 'string') {
    return item.trim();
  }
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    const keys = Object.keys(item);
    if (keys.length === 1) {
      return keys[0];
    }
  }
  return undefined;
}

// Recursively walks a command list (descending into nested `commands:` of runFlow/
// repeat/retry) invoking visit(name, item, parentChain).
export function walkCommands(commands, visit, chain = []) {
  if (!Array.isArray(commands)) {
    return;
  }
  for (const item of commands) {
    const name = commandName(item);
    visit(name, item, chain);
    const body = item && typeof item === 'object' ? item[name] : undefined;
    if (body && typeof body === 'object' && Array.isArray(body.commands)) {
      walkCommands(body.commands, visit, [...chain, name]);
    }
  }
}

function isPathWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function inferredFlowRoot(flowPath) {
  const absolute = path.resolve(flowPath);
  let current = path.dirname(absolute);
  while (true) {
    if (path.basename(current) === 'flows') return current;
    const parent = path.dirname(current);
    if (parent === current) return path.dirname(absolute);
    current = parent;
  }
}

function portableRelative(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join('/');
}

// Resolves a static runScript scalar from the canonical directory of its declaring
// flow. The canonical flows root is the trust boundary; script symlinks are rejected
// so a verified logical path cannot be retargeted after the dependency snapshot.
export function resolveCanonicalRunScriptTarget(value, { declaringFlowPath, dependencyRoot } = {}) {
  const invalid = (reason) => ({
    error: `must be a static relative .js path resolving inside the repository flows tree (${reason})`
  });
  if (typeof value !== 'string' || value.length === 0) {
    return invalid('found a missing or non-string scalar target');
  }
  if (value.includes('${')) {
    return invalid('dynamic variable interpolation is not allowed');
  }
  if (path.isAbsolute(value) || path.win32.isAbsolute(value) || /^[A-Za-z][A-Za-z\d+.-]*:/.test(value)) {
    return invalid('absolute paths and URI-like targets are not allowed');
  }
  if (value.includes('\\')) {
    return invalid('backslash path separators are not allowed');
  }
  if (path.extname(value) !== '.js') {
    return invalid('the target must use the .js extension');
  }
  if (typeof declaringFlowPath !== 'string' || !declaringFlowPath.trim()) {
    return invalid('the declaring flow path is missing');
  }

  let canonicalRoot;
  let canonicalDeclaringDirectory;
  try {
    canonicalRoot = fs.realpathSync(path.resolve(dependencyRoot ?? inferredFlowRoot(declaringFlowPath)));
    canonicalDeclaringDirectory = fs.realpathSync(path.dirname(path.resolve(declaringFlowPath)));
  } catch {
    return invalid('the declaring flow directory or flows root does not resolve');
  }
  if (!isPathWithin(canonicalRoot, canonicalDeclaringDirectory)) {
    return invalid('the declaring flow directory is outside the repository flows tree');
  }

  const resolvedPath = path.resolve(canonicalDeclaringDirectory, value);
  if (!isPathWithin(canonicalRoot, resolvedPath)) {
    return invalid('the resolved target escapes the repository flows tree');
  }

  let canonicalPath;
  try {
    canonicalPath = fs.realpathSync(resolvedPath);
  } catch {
    return invalid('the target does not resolve to an existing script');
  }
  if (!isPathWithin(canonicalRoot, canonicalPath)) {
    return invalid('the canonical target escapes the repository flows tree');
  }
  if (canonicalPath !== resolvedPath) {
    return invalid('symbolic-link script targets are not allowed');
  }
  try {
    if (!fs.lstatSync(canonicalPath).isFile()) {
      return invalid('the canonical target is not a regular file');
    }
  } catch {
    return invalid('the canonical target cannot be inspected');
  }
  return {
    canonicalPath,
    displayPath: portableRelative(path.dirname(canonicalRoot), canonicalPath)
  };
}

function classifyRunFlowPayload(item) {
  const body = item.runFlow;
  if (typeof body === 'string') {
    return body.trim()
      ? { kind: 'external', target: body }
      : { kind: 'invalid', reasonCode: 'path', reason: 'the path string must be non-empty' };
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return {
      kind: 'invalid',
      reasonCode: 'shape',
      reason: 'expected a path string or an object with exactly one of `file` or `commands`'
    };
  }

  const hasFile = Object.hasOwn(body, 'file');
  const hasCommands = Object.hasOwn(body, 'commands');
  if (!hasFile && !hasCommands) {
    return {
      kind: 'invalid',
      reasonCode: 'source',
      reason: 'an object must declare either `file` or `commands`'
    };
  }
  if (hasFile && (typeof body.file !== 'string' || !body.file.trim())) {
    return {
      kind: 'invalid',
      reasonCode: 'file',
      reason: 'the `file` field must be a non-empty string'
    };
  }
  if (hasCommands && !Array.isArray(body.commands)) {
    return {
      kind: 'invalid',
      reasonCode: 'commands',
      reason: 'the `commands` field must be a list'
    };
  }
  if (hasFile && hasCommands) {
    return {
      kind: 'invalid',
      reasonCode: 'source',
      reason: 'an object cannot declare both `file` and `commands`'
    };
  }
  return hasFile ? { kind: 'external', target: body.file } : { kind: 'inline' };
}

// Resolves the complete external runFlow graph relative to each declaring file. Paths are
// canonicalized before containment, duplicate, and cycle checks so aliases such as `./x/../y`
// cannot evade policy. Inline runFlow command lists continue to be visited by walkCommands.
// Every runScript occurrence retains its declaring-file and source-kind provenance and carries
// the result of the shared canonical target resolution for downstream semantic and execution policy.
export function inspectExternalRunFlowDependencies(code, { flowPath, dependencyRoot } = {}) {
  const issues = [];
  const retries = [];
  const runScripts = [];
  if (typeof flowPath !== 'string' || !flowPath.trim()) {
    return {
      issues: ['External runFlow inspection requires a physical flowPath.'],
      retries,
      runScripts,
      dependencies: []
    };
  }

  const entryPath = path.resolve(flowPath);
  const rootPath = path.resolve(dependencyRoot ?? inferredFlowRoot(entryPath));
  let canonicalRoot;
  let canonicalEntry;
  try {
    canonicalRoot = fs.realpathSync(rootPath);
    canonicalEntry = fs.realpathSync(entryPath);
  } catch (error) {
    return {
      issues: [`External runFlow inspection could not canonicalize the flow graph root: ${error.message}`],
      retries,
      runScripts,
      dependencies: []
    };
  }
  if (!isPathWithin(canonicalRoot, canonicalEntry)) {
    return {
      issues: [`Unsafe external runFlow entry "${portableRelative(canonicalRoot, canonicalEntry)}" is outside the allowed flow root.`],
      retries,
      runScripts,
      dependencies: []
    };
  }

  const visited = new Set([canonicalEntry]);
  const visiting = [canonicalEntry];

  const display = (filePath) => portableRelative(canonicalRoot, filePath) || path.basename(filePath);
  const unsafeIssue = (target, parentPath, reason) => {
    issues.push(`Unsafe external runFlow dependency "${target}" from "${display(parentPath)}": ${reason}.`);
  };

  function inspectSource(source, currentPath) {
    let parsed;
    try {
      parsed = parseMaestroFlow(source);
    } catch (error) {
      issues.push(`External runFlow dependency "${display(currentPath)}" has invalid YAML: ${error.message}`);
      return;
    }
    if (!Array.isArray(parsed.commands) || parsed.commands.length === 0) {
      issues.push(`External runFlow dependency "${display(currentPath)}" must contain a non-empty Maestro command sequence.`);
      return;
    }
    if (currentPath !== canonicalEntry) {
      for (const issue of inspectSelectorPolicyExceptions(source).issues) {
        issues.push(`External runFlow dependency "${display(currentPath)}" ${issue}`);
      }
    }

    const targets = [];
    walkCommands(parsed.commands, (name, item, chain) => {
      if (currentPath !== canonicalEntry && !name) {
        issues.push(
          `External runFlow dependency "${display(currentPath)}" contains an unrecognized command shape: ` +
          `${JSON.stringify(item)}. Each command must be a bare string or a single-key mapping.`
        );
        return;
      }
      if (currentPath !== canonicalEntry && !MAESTRO_COMMANDS.has(name)) {
        issues.push(
          `External runFlow dependency "${display(currentPath)}" contains unknown Maestro command ` +
          `\`${name}\`. Use a documented Maestro command.`
        );
        return;
      }
      if (name === 'retry') {
        const body = item && typeof item === 'object' && !Array.isArray(item) ? item.retry : undefined;
        retries.push({
          flowPath: currentPath,
          displayPath: display(currentPath),
          maxRetries: body && typeof body === 'object' && !Array.isArray(body) ? body.maxRetries : undefined
        });
      }
      if (name === 'wait' && currentPath !== canonicalEntry) {
        issues.push(`External runFlow dependency "${display(currentPath)}" contains a hard \`wait\` command, which is forbidden. Use \`waitForAnimationToEnd\` or bounded \`extendedWaitUntil\` instead.`);
      }
      if (name === 'runScript') {
        const rawValue = item && typeof item === 'object' && !Array.isArray(item)
          ? item.runScript
          : undefined;
        runScripts.push({
          rawValue,
          flowPath: currentPath,
          displayPath: display(currentPath),
          sourceKind: currentPath !== canonicalEntry
            ? 'external'
            : chain.includes('runFlow') ? 'inline' : 'root',
          chain: [...chain],
          target: resolveCanonicalRunScriptTarget(rawValue, {
            declaringFlowPath: currentPath,
            dependencyRoot: canonicalRoot
          })
        });
      }
      if (name === 'runFlow') {
        const payload = classifyRunFlowPayload(item);
        if (payload.kind === 'invalid') {
          if (currentPath !== canonicalEntry) {
            issues.push(`Invalid runFlow payload in external dependency "${display(currentPath)}": ${payload.reason}.`);
          }
        } else if (payload.kind === 'external') {
          targets.push(payload.target);
        }
      }
    });

    for (const rawTarget of targets) {
      const target = rawTarget.trim();
      if (!target || path.isAbsolute(target) || target.includes('${') || !/\.ya?ml$/i.test(target)) {
        unsafeIssue(rawTarget, currentPath, 'the target must be a static relative .yaml/.yml path');
        continue;
      }
      const resolved = path.resolve(path.dirname(currentPath), target);
      if (!isPathWithin(canonicalRoot, resolved)) {
        unsafeIssue(rawTarget, currentPath, 'the resolved path escapes the allowed flow root');
        continue;
      }
      if (!fs.existsSync(resolved)) {
        issues.push(`External runFlow dependency "${target}" from "${display(currentPath)}" does not exist.`);
        continue;
      }

      let canonicalTarget;
      try {
        canonicalTarget = fs.realpathSync(resolved);
        if (!isPathWithin(canonicalRoot, canonicalTarget)) {
          unsafeIssue(rawTarget, currentPath, 'the canonical path escapes the allowed flow root');
          continue;
        }
        if (!fs.lstatSync(canonicalTarget).isFile()) {
          issues.push(`External runFlow dependency "${target}" from "${display(currentPath)}" is not a regular file.`);
          continue;
        }
      } catch (error) {
        issues.push(`External runFlow dependency "${target}" from "${display(currentPath)}" could not be read: ${error.message}`);
        continue;
      }

      const cycleStart = visiting.indexOf(canonicalTarget);
      if (cycleStart !== -1) {
        const cycle = [...visiting.slice(cycleStart), canonicalTarget].map(display).join(' -> ');
        issues.push(`External runFlow dependency cycle detected: ${cycle}.`);
        continue;
      }
      if (visited.has(canonicalTarget)) continue;
      visited.add(canonicalTarget);
      visiting.push(canonicalTarget);
      let dependencySource;
      try {
        dependencySource = fs.readFileSync(canonicalTarget, 'utf8');
      } catch (error) {
        issues.push(`External runFlow dependency "${display(canonicalTarget)}" could not be read: ${error.message}`);
        visiting.pop();
        continue;
      }
      inspectSource(dependencySource, canonicalTarget);
      visiting.pop();
    }
  }

  inspectSource(code, canonicalEntry);
  return {
    issues,
    retries,
    runScripts,
    dependencies: [...visited].filter((filePath) => filePath !== canonicalEntry).map(display)
  };
}

// Collects every selector mapping used across the flow's tapOn/assertVisible/etc.,
// returning [{ command, selector }] where selector is the resolved value (string or map).
export function collectSelectors(commands) {
  const selectors = [];
  walkCommands(commands, (name, item) => {
    if (!name || typeof item !== 'object') {
      return;
    }
    const body = item[name];
    if (typeof body === 'string') {
      selectors.push({ command: name, selector: body, raw: body });
    } else if (body && typeof body === 'object' && !Array.isArray(body)) {
      selectors.push({ command: name, selector: body, raw: body });
    }
  });
  return selectors;
}

// Lints a flow's structure. Returns { issues: string[] }. `flowPath` (optional) is
// used to resolve runFlow targets relative to the flow file.
export function lintMaestroFlow(code, { flowPath } = {}) {
  const issues = [];
  let parsed;
  try {
    parsed = parseMaestroFlow(code);
  } catch (error) {
    return { issues: [error.message] };
  }

  if (!parsed.config || typeof parsed.config.appId !== 'string' || !parsed.config.appId.trim()) {
    issues.push('Flow config document must declare a non-empty `appId`.');
  }
  if (!Array.isArray(parsed.commands) || parsed.commands.length === 0) {
    issues.push('Flow must contain a non-empty command sequence after the `---` config separator.');
    return { issues };
  }

  walkCommands(parsed.commands, (name, item) => {
    if (!name) {
      issues.push(`Unrecognized command shape: ${JSON.stringify(item)}. Each command must be a bare string or a single-key mapping.`);
      return;
    }
    if (!MAESTRO_COMMANDS.has(name)) {
      issues.push(`Unknown Maestro command: \`${name}\`. Use a documented Maestro command.`);
    }

    if (name === 'wait') {
      issues.push('Hard `wait` commands are forbidden. Use `waitForAnimationToEnd` or bounded `extendedWaitUntil` instead.');
    }

    if (name === 'assertVisible' || name === 'assertNotVisible') {
      const body = typeof item === 'object' ? item[name] : undefined;
      if (!hasDirectSelector(body)) {
        issues.push(`\`${name}\` must use a direct selector payload (a non-empty string or an object with \`text\`, \`id\`, or another supported selector key).`);
      }
    }

    // runFlow target resolution.
    if (name === 'runFlow') {
      const payload = classifyRunFlowPayload(item);
      if (payload.kind === 'invalid') {
        const message = payload.reasonCode === 'file'
          ? 'External runFlow dependency file must be a non-empty static relative path.'
          : `Invalid runFlow payload: ${payload.reason}.`;
        issues.push(message);
        return;
      }
      if (payload.kind === 'external' && flowPath) {
        const target = payload.target;
        const resolved = path.resolve(path.dirname(path.resolve(flowPath)), target);
        if (!fs.existsSync(resolved)) {
          issues.push(`runFlow target does not resolve to a file: ${target}`);
        }
      }
    }
  });

  // Forbidden selectors use the shared YAML-structured/raw-line binder so a
  // command-scoped `# selector-policy:exception` can justify a genuinely unlabeled element.
  issues.push(...forbiddenSelectorIssues(code));

  return { issues };
}

// CLI: `node maestro-yaml.mjs --list <dir>` lints every .yaml flow under a dir.
export function listAndLint(dir) {
  const root = path.resolve(dir);
  const results = [];
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (/\.ya?ml$/.test(entry.name)) {
        const { issues } = lintMaestroFlow(fs.readFileSync(full, 'utf8'), { flowPath: full });
        results.push({ file: full, issues });
      }
    }
  };
  if (fs.existsSync(root)) {
    walk(root);
  }
  return results;
}
