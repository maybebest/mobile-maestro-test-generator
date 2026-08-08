#!/usr/bin/env node
// Multi-screen explorer. Drives an existing/draft Maestro flow ONE command at a time
// against the running app and captures the selector catalog at EACH resulting screen.
// This is the discovery depth `ui-discover` (single screen) lacks: it produces a
// screen-by-screen map a generator can ground a multi-screen flow on.
//
// Usage: node scripts/ai/explore-flow.mjs --flow flows/<type>/<flow>.yaml
// The app for the flow's appId must already be installed on the booted emulator.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { stringify } from 'yaml';

import { resolveEnv } from '../lib/env.mjs';
import { runsDir } from '../device/device-lib.mjs';
import { runMaestroFlow } from '../device/run-flow.mjs';
import { parseMaestroFlow } from './lib/maestro-yaml.mjs';
import { collectElements, runMaestroHierarchy, walkHierarchy } from './lib/hierarchy-runner.mjs';

// System/keyboard chrome that is noise for app-screen discovery.
const NOISE = /status_bar|systemui|launcher|navigationBar|keyboard|key_pos|inputArea|keyboard_holder|parentPanel|input_method|Serial console/i;

function summarizeCommand(cmd) {
  if (!cmd || typeof cmd !== 'object') return String(cmd);
  const name = Object.keys(cmd)[0];
  const val = cmd[name];
  const detail = typeof val === 'string' ? val : val == null ? '' : JSON.stringify(val);
  return `${name} ${detail}`.trim().slice(0, 70);
}

export function exploreFlow(env, flowPath) {
  const parsed = parseMaestroFlow(readFileSync(flowPath, 'utf8'));
  const appId = parsed.config?.appId;
  if (!appId) {
    throw new Error(`Flow ${flowPath} has no appId config document.`);
  }
  const dir = path.join(runsDir(), `explore-${Date.now()}`);
  mkdirSync(dir, { recursive: true });

  const screens = [];
  for (let i = 0; i < parsed.commands.length; i += 1) {
    const cmd = parsed.commands[i];
    const tmp = path.join(dir, `step-${i}.yaml`);
    writeFileSync(tmp, `appId: ${appId}\n---\n${stringify([cmd])}`);
    const { status } = runMaestroFlow(env, tmp, { runDir: dir, reportPath: path.join(dir, `step-${i}.xml`) });

    let tree = null;
    try {
      tree = runMaestroHierarchy(env);
    } catch {
      tree = null;
    }
    const appElements = (tree ? collectElements(tree) : []).filter((e) => !NOISE.test(e.resourceId || ''));

    // #3: flag interactive elements with NO label (text / accessibility / hint) — these
    // force coordinate taps and are an app-accessibility bug as much as a test risk.
    const unlabeled = [];
    if (tree) {
      walkHierarchy(tree, (a) => {
        const labelled = a.accessibilityText || a.text || a.hintText;
        if (a.clickable === 'true' && !labelled && !NOISE.test(a['resource-id'] || '') && a.bounds) {
          unlabeled.push(a.bounds);
        }
      });
    }

    screens.push({
      step: i,
      command: summarizeCommand(cmd),
      stepPassed: status === 0,
      elementCount: appElements.length,
      topSelectors: appElements.map((e) => e.candidateSelectors?.[0]?.maestro).filter(Boolean).slice(0, 12),
      unlabeledInteractive: unlabeled.length,
      unlabeledBounds: unlabeled.slice(0, 6)
    });
  }

  const artifact = path.join(dir, 'screens.json');
  writeFileSync(artifact, JSON.stringify({ flow: flowPath, appId, screens }, null, 2));
  return { dir, artifact, screens };
}

function parseArgs(args) {
  const parsed = { flow: undefined };
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--flow' || args[i] === '--test') { parsed.flow = args[++i]; continue; }
    if (!args[i].startsWith('--') && !parsed.flow) { parsed.flow = args[i]; }
  }
  return parsed;
}

function runCli() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.flow || !existsSync(args.flow)) {
    console.error('Usage: node scripts/ai/explore-flow.mjs --flow flows/<type>/<flow>.yaml');
    process.exit(1);
  }
  const { env } = resolveEnv();
  const { artifact, screens } = exploreFlow(env, args.flow);
  for (const s of screens) {
    const a11y = s.unlabeledInteractive ? `  ⚠ ${s.unlabeledInteractive} unlabeled tappable (a11y/coordinate-tap risk)` : '';
    console.log(`\n— step ${s.step} [${s.stepPassed ? 'ok' : 'FAILED'}] ${s.command}  (${s.elementCount} labelled)${a11y}`);
    for (const sel of s.topSelectors) console.log(`    ${sel}`);
  }
  console.log(`\nScreen map: ${path.relative(process.cwd(), artifact)}`);
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli();
}
