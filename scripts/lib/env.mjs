// Shared environment + toolchain-path resolution for every mobile script.
//
// Ported from the web framework's ai-client.mjs (parseDotEnv/resolveEnv/keySource/
// hasBinary) and extended with Android/Maestro tool-path resolution. Dependency-free
// (node: builtins only). The .env is merged UNDER the real environment — a variable
// already set in the real environment ALWAYS wins.
//
// Scripts never trust a bare PATH: toolPaths() computes ABSOLUTE binary paths for
// java / sdkmanager / avdmanager / apkanalyzer / adb / emulator / aapt2 / maestro,
// and buildToolEnv() returns a spawn env with JAVA_HOME + an augmented PATH so the
// scripts work even when the user has not sourced env.sh or edited their shell.

import { accessSync, constants, existsSync, readFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Repo root resolved relative to this file (scripts/lib/env.mjs), never cwd —
// agent threads reset cwd between bash calls.
export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Sensible machine defaults for this project (Apple Silicon + Homebrew openjdk@17).
// Every one is overridable via .env / the real environment.
const DEFAULT_JAVA_HOME = '/opt/homebrew/opt/openjdk@17';
const DEFAULT_ANDROID_HOME = path.join(os.homedir(), 'Library', 'Android', 'sdk');
const DEFAULT_MAESTRO_HOME = path.join(os.homedir(), '.maestro');

export function defaultDotEnvPath() {
  return path.join(REPO_ROOT, '.env');
}

// Tiny dependency-free .env parser: KEY=VALUE lines, `export ` prefix allowed,
// comments (#) and blank lines ignored, optional single/double quotes stripped.
export function parseDotEnv(content) {
  const values = {};

  for (const rawLine of String(content ?? '').split(/\r\n|\r|\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }

    const withoutExport = line.startsWith('export ') ? line.slice('export '.length).trim() : line;
    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }

    let value = withoutExport.slice(eqIndex + 1).trim();

    let quotedBlockConsumed = false;
    const quoteChar = value.startsWith('"') || value.startsWith("'") ? value[0] : null;
    if (quoteChar) {
      const closingIndex = value.indexOf(quoteChar, 1);
      if (closingIndex !== -1) {
        const rest = value.slice(closingIndex + 1).trim();
        if (rest === '' || rest.startsWith('#')) {
          value = value.slice(1, closingIndex);
          quotedBlockConsumed = true;
        }
      }
    }

    if (!quotedBlockConsumed) {
      const hashIndex = value.indexOf('#');
      if (hashIndex !== -1) {
        value = value.slice(0, hashIndex).trimEnd();
      }

      if (
        value.length >= 2 &&
        ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
      ) {
        value = value.slice(1, -1);
      }
    }

    values[key] = value;
  }

  return values;
}

// Merges <repoRoot>/.env (if present) UNDER the real environment. Returns the merged
// env plus a per-key source map ('environment' | '.env'). AI_DOTENV_PATH (real env
// only) overrides the .env location, keeping tests hermetic.
export function resolveEnv(env = process.env, { dotEnvPath } = {}) {
  const envPathOverride = typeof env.AI_DOTENV_PATH === 'string' ? env.AI_DOTENV_PATH.trim() : '';
  const resolvedDotEnvPath = dotEnvPath ?? (envPathOverride || defaultDotEnvPath());

  let dotEnvValues = {};
  let dotEnvLoaded = false;
  if (existsSync(resolvedDotEnvPath)) {
    try {
      dotEnvValues = parseDotEnv(readFileSync(resolvedDotEnvPath, 'utf8'));
      dotEnvLoaded = true;
    } catch {
      // An unreadable .env is treated as absent; the real environment still works.
    }
  }

  const merged = { ...env };
  const sources = {};

  for (const key of Object.keys(dotEnvValues)) {
    if (merged[key] === undefined || String(merged[key]).trim() === '') {
      merged[key] = dotEnvValues[key];
      sources[key] = '.env';
    }
  }

  for (const key of Object.keys(env)) {
    if (env[key] !== undefined && String(env[key]).trim() !== '') {
      sources[key] = 'environment';
    }
  }

  return { env: merged, sources, dotEnvPath: resolvedDotEnvPath, dotEnvLoaded };
}

// Reports where a key's value came from: 'environment' | '.env' | 'absent'.
// Whitespace-only values count as absent. Never returns key material.
export function keySource(resolved, name) {
  const value = resolved.env[name];
  if (value === undefined || String(value).trim() === '') {
    return 'absent';
  }

  return resolved.sources[name] === '.env' ? '.env' : 'environment';
}

// Checks whether an executable named `name` exists on the given PATH.
export function hasBinary(name, env = process.env) {
  const rawPath = env.PATH ?? env.Path ?? '';
  if (!rawPath) {
    return false;
  }

  const dirs = rawPath.split(path.delimiter).filter(Boolean);
  const candidates = process.platform === 'win32' ? [name, `${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];

  for (const dir of dirs) {
    for (const candidate of candidates) {
      const fullPath = path.join(dir, candidate);
      if (!existsSync(fullPath)) {
        continue;
      }
      if (process.platform === 'win32') {
        return true;
      }
      try {
        accessSync(fullPath, constants.X_OK);
        return true;
      } catch {
        // Not executable; keep looking.
      }
    }
  }

  return false;
}

export function androidHome(env = process.env) {
  return (env.ANDROID_HOME || env.ANDROID_SDK_ROOT || DEFAULT_ANDROID_HOME).trim();
}

export function javaHome(env = process.env) {
  return (env.JAVA_HOME || DEFAULT_JAVA_HOME).trim();
}

export function maestroHome(env = process.env) {
  return (env.MAESTRO_HOME || DEFAULT_MAESTRO_HOME).trim();
}

// Latest installed build-tools dir under $ANDROID_HOME/build-tools (lexical max),
// used to locate aapt2. Returns undefined when none installed.
function latestBuildToolsDir(sdk) {
  const base = path.join(sdk, 'build-tools');
  if (!existsSync(base)) {
    return undefined;
  }
  try {
    const versions = readdirSync(base).filter((name) => /^\d/.test(name)).sort();
    return versions.length ? path.join(base, versions[versions.length - 1]) : undefined;
  } catch {
    return undefined;
  }
}

// Picks the absolute tool path when it exists on disk, else falls back to the bare
// binary name (resolved via PATH at spawn time). This is what lets the framework run
// against the standard ~/Library/Android/sdk layout without any shell configuration.
function pick(absolute, fallbackName) {
  return absolute && existsSync(absolute) ? absolute : fallbackName;
}

// Absolute (or PATH-resolvable) locations of every tool the framework drives.
export function toolPaths(env = process.env) {
  const sdk = androidHome(env);
  const jdk = javaHome(env);
  const maestro = maestroHome(env);
  const cmdlineBin = path.join(sdk, 'cmdline-tools', 'latest', 'bin');
  const buildTools = latestBuildToolsDir(sdk);

  return {
    androidHome: sdk,
    javaHome: jdk,
    maestroHome: maestro,
    java: pick(path.join(jdk, 'bin', 'java'), 'java'),
    sdkmanager: pick(path.join(cmdlineBin, 'sdkmanager'), 'sdkmanager'),
    avdmanager: pick(path.join(cmdlineBin, 'avdmanager'), 'avdmanager'),
    apkanalyzer: pick(path.join(cmdlineBin, 'apkanalyzer'), 'apkanalyzer'),
    adb: pick(path.join(sdk, 'platform-tools', 'adb'), 'adb'),
    emulator: pick(path.join(sdk, 'emulator', 'emulator'), 'emulator'),
    aapt2: buildTools ? pick(path.join(buildTools, 'aapt2'), 'aapt2') : 'aapt2',
    maestro: pick(path.join(maestro, 'bin', 'maestro'), 'maestro')
  };
}

// Spawn env that guarantees the toolchain resolves: JAVA_HOME exported and the four
// required bin dirs prepended to PATH. Pass this as spawnSync's `env`.
export function buildToolEnv(env = process.env) {
  const tools = toolPaths(env);
  const extraPath = [
    path.join(tools.javaHome, 'bin'),
    path.join(tools.androidHome, 'cmdline-tools', 'latest', 'bin'),
    path.join(tools.androidHome, 'platform-tools'),
    path.join(tools.androidHome, 'emulator'),
    path.join(tools.maestroHome, 'bin')
  ];

  return {
    ...env,
    JAVA_HOME: tools.javaHome,
    ANDROID_HOME: tools.androidHome,
    ANDROID_SDK_ROOT: tools.androidHome,
    PATH: [...extraPath, env.PATH ?? ''].filter(Boolean).join(path.delimiter)
  };
}
