#!/usr/bin/env node
// Preflight doctor for the mobile toolchain. Reports status + an actionable fix for
// each dependency; never mutates. Mirrors ai-doctor.mjs structure (--require fails closed).

import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveEnv, toolPaths } from '../lib/env.mjs';
import { run } from '../lib/proc.mjs';
import { selectBrain } from '../ai/lib/ai-client.mjs';
import { apkInfo, avdName, detectAppId } from './device-lib.mjs';

function check(name, ok, detail, fix) {
  const mark = ok ? '✓' : '✗';
  console.log(`${mark} ${name}: ${detail}`);
  if (!ok && fix) {
    console.log(`    fix: ${fix}`);
  }
  return ok;
}

function runCli() {
  const requireAll = process.argv.includes('--require');
  const quiet = process.argv.includes('--quiet');
  const { env } = resolveEnv();
  const tools = toolPaths(env);
  let blocking = 0;

  if (!quiet) {
    console.log('Mobile toolchain doctor\n');
  }

  // 1. Java 17.
  const java = run(tools.java, ['-version'], { env });
  const javaText = `${java.stdout}${java.stderr}`;
  const javaOk = java.ok && /version "(1[7-9]|2\d)/.test(javaText);
  if (!check('Java (>=17)', javaOk, javaOk ? javaText.split('\n')[0].trim() : 'not found / wrong version', 'export JAVA_HOME=/opt/homebrew/opt/openjdk@17 (or npm run mobile:bootstrap)')) blocking += 1;

  // 2. ANDROID_HOME.
  const sdkOk = existsSync(tools.androidHome);
  if (!check('ANDROID_HOME', sdkOk, tools.androidHome, 'npm run mobile:bootstrap')) blocking += 1;

  // 3. SDK packages.
  const emuBin = path.join(tools.androidHome, 'emulator', 'emulator');
  const sysImg = path.join(tools.androidHome, 'system-images', 'android-34', 'google_apis', 'arm64-v8a');
  const platform = path.join(tools.androidHome, 'platforms', 'android-34');
  check('emulator package', existsSync(emuBin), existsSync(emuBin) ? emuBin : 'missing', 'npm run mobile:bootstrap') || (blocking += 1);
  check('system image (android-34 google_apis arm64-v8a)', existsSync(sysImg), existsSync(sysImg) ? 'installed' : 'missing', 'npm run mobile:bootstrap') || (blocking += 1);
  check('platform android-34', existsSync(platform), existsSync(platform) ? 'installed' : 'missing', 'npm run mobile:bootstrap');

  // 4. AVD.
  const avdIni = path.join(os.homedir(), '.android', 'avd', `${avdName(env)}.ini`);
  check(`AVD ${avdName(env)}`, existsSync(avdIni), existsSync(avdIni) ? 'present' : 'missing', 'npm run mobile:bootstrap') || (blocking += 1);

  // 5. adb.
  const adb = run(tools.adb, ['version'], { env });
  check('adb', adb.ok, adb.ok ? adb.stdout.split('\n')[0].trim() : 'not found', 'brew install --cask android-platform-tools') || (blocking += 1);

  // 6. maestro.
  const maestro = run(tools.maestro, ['--version'], { env });
  check('maestro', maestro.ok, maestro.ok ? maestro.stdout.trim().split('\n').pop() : 'not found', 'curl -Ls https://get.maestro.mobile.dev | bash') || (blocking += 1);

  // 7. APK.
  const apk = apkInfo(env);
  if (apk.exists) {
    let appId = '(not parsed)';
    try {
      appId = detectAppId(env, apk.path);
    } catch {
      appId = '(could not parse — check build-tools)';
    }
    check('APK', true, `${apk.path} (${(apk.sizeBytes / 1048576).toFixed(0)} MB, appId ${appId})`);
  } else {
    check('APK', false, `missing at ${apk.path}`, 'drop app.apk in the project root or set APK_PATH');
    blocking += 1;
  }

  // 8. AI brain.
  try {
    const brain = selectBrain(env);
    check('AI brain', brain.kind !== 'none', brain.label, 'set ANTHROPIC_API_KEY or OPENAI_API_KEY (env or .env), or install the claude/codex CLI');
  } catch (error) {
    check('AI brain', false, error.message);
  }

  if (!quiet) {
    console.log(`\n${blocking === 0 ? 'All blocking checks passed.' : `${blocking} blocking issue(s).`}`);
  }
  if (requireAll && blocking > 0) {
    process.exit(1);
  }
  process.exit(blocking > 0 && requireAll ? 1 : 0);
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli();
}
