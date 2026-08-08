// Wraps `maestro hierarchy` (the mobile analog of agent-browser snapshot). Dumps the
// live Android view tree as JSON, walks it, and produces ranked selector candidates as
// grounding evidence for generation. The spawn is injectable so unit tests stay
// hermetic (no emulator / Maestro needed).

import { resolveEnv, toolPaths } from '../../lib/env.mjs';
import { run } from '../../lib/proc.mjs';
import { createDiscoveryElement } from './selector-policy.mjs';

// Runs `maestro hierarchy` and returns the parsed JSON tree. `runner` is injectable.
export function runMaestroHierarchy(env = resolveEnv().env, { serial, runner } = {}) {
  const tools = toolPaths(env);
  const target = serial ?? (env.EMULATOR_SERIAL || 'emulator-5554').trim();
  const exec = runner ?? ((file, args) => run(file, args, { env }));
  // --device is a global Maestro option and must precede the subcommand.
  const result = exec(tools.maestro, ['--device', target, 'hierarchy']);
  if (!result.ok) {
    throw new Error(`maestro hierarchy failed: ${(result.stderr || result.stdout || '').slice(0, 400)}`);
  }
  return parseHierarchyOutput(result.stdout);
}

// Maestro prints a banner before the JSON; find the first `{` and parse from there.
export function parseHierarchyOutput(output) {
  const trimmed = String(output ?? '').trim();
  if (!trimmed) {
    throw new Error('maestro hierarchy returned empty output.');
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    if (start < 0) {
      throw new Error('maestro hierarchy output did not contain JSON.');
    }
    return JSON.parse(trimmed.slice(start));
  }
}

// Depth-first walk over hierarchy nodes ({ attributes, children }).
export function walkHierarchy(node, visit, context = { androidContentDescendant: false }) {
  if (!node || typeof node !== 'object') {
    return;
  }
  let childContext = context;
  if (node.attributes && typeof node.attributes === 'object') {
    const resourceId = String(node.attributes['resource-id'] ?? '').trim().toLowerCase();
    childContext = {
      androidContentDescendant: context.androidContentDescendant || resourceId === 'android:id/content'
    };
    visit(node.attributes, childContext);
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      walkHierarchy(child, visit, childContext);
    }
  }
}

// Collects deduped discovery elements (those with at least one usable selector) from
// a hierarchy tree, preserving document order.
export function collectElements(tree) {
  const elements = [];
  let index = 0;
  walkHierarchy(tree, (attributes, context) => {
    const element = createDiscoveryElement(attributes, index, context);
    index += 1;
    if (element) {
      elements.push(element);
    }
  });
  return dedupeElements(elements);
}

export function dedupeElements(elements) {
  const seen = new Set();
  return elements.filter((element) => {
    const key = JSON.stringify(element.candidateSelectors.map((c) => c.maestro));
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
