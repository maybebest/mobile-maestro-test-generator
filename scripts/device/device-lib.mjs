// Device primitives shared by the device CLIs (emulator.mjs / app.mjs / run-flow.mjs /
// doctor.mjs). Wraps adb / emulator / apkanalyzer with the resolved toolchain.

import { openSync, existsSync, mkdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

import { REPO_ROOT, buildToolEnv, resolveEnv, toolPaths } from '../lib/env.mjs';
import { run } from '../lib/proc.mjs';

export function runsDir() {
  const dir = path.join(REPO_ROOT, '.android-runs');
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function serialOf(env) {
  return (env.EMULATOR_SERIAL || 'emulator-5554').trim();
}

export function avdName(env) {
  return (env.AVD_NAME || 'apt_pixel6_api34').trim();
}

export function apkPath(env) {
  const raw = (env.APK_PATH || './app.apk').trim();
  return path.isAbsolute(raw) ? raw : path.resolve(REPO_ROOT, raw);
}

export function adb(args, { env, serial, timeout } = {}) {
  const resolvedEnv = env ?? resolveEnv().env;
  const tools = toolPaths(resolvedEnv);
  const target = serial ?? serialOf(resolvedEnv);
  return run(tools.adb, ['-s', target, ...args], { env: resolvedEnv, timeout });
}

export function adbGlobal(args, { env, timeout } = {}) {
  const resolvedEnv = env ?? resolveEnv().env;
  const tools = toolPaths(resolvedEnv);
  return run(tools.adb, args, { env: resolvedEnv, timeout });
}

// Parsed `adb devices`: [{ serial, state }].
export function listDevices(env = resolveEnv().env) {
  const result = adbGlobal(['devices'], { env });
  return result.stdout
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial, state] = line.split(/\s+/);
      return { serial, state };
    });
}

export function isBooted(env = resolveEnv().env, serial = serialOf(env)) {
  const present = listDevices(env).some((d) => d.serial === serial && d.state === 'device');
  if (!present) {
    return false;
  }
  const prop = adb(['shell', 'getprop', 'sys.boot_completed'], { env, serial });
  return prop.stdout.replace(/\r/g, '').trim() === '1';
}

export async function waitForBoot(env = resolveEnv().env, { serial = serialOf(env), timeoutMs } = {}) {
  const limit = Number.parseInt(env.EMULATOR_BOOT_TIMEOUT_MS ?? '', 10) || timeoutMs || 180000;
  const deadline = Date.now() + limit;
  // wait-for-device returns once the device node is present (before Android is up).
  adb(['wait-for-device'], { env, serial, timeout: limit });
  for (;;) {
    if (isBooted(env, serial)) {
      const pm = adb(['shell', 'pm', 'list', 'packages'], { env, serial });
      if (pm.ok) {
        return true;
      }
    }
    if (Date.now() > deadline) {
      throw new Error(`Emulator ${serial} did not finish booting within ${limit}ms. See ${path.join(runsDir(), 'emulator.log')}.`);
    }
    await delay(2000);
  }
}

// Quiets animations + dismisses the keyguard so flows are deterministic.
export function settleDevice(env = resolveEnv().env, serial = serialOf(env)) {
  adb(['shell', 'input', 'keyevent', '82'], { env, serial });
  for (const key of ['window_animation_scale', 'transition_animation_scale', 'animator_duration_scale']) {
    adb(['shell', 'settings', 'put', 'global', key, '0'], { env, serial });
  }
}

// Boots the AVD detached (survives this process exiting) and waits for boot. Reuses a
// running emulator on the same serial. Returns { reused, serial }.
export async function startEmulator(env = resolveEnv().env, { headless } = {}) {
  const serial = serialOf(env);
  if (isBooted(env, serial)) {
    return { reused: true, serial };
  }

  const tools = toolPaths(env);
  const port = (env.EMULATOR_PORT || '5554').trim();
  const gpu = (env.EMULATOR_GPU || 'swiftshader_indirect').trim();
  const wantHeadless = headless ?? String(env.EMULATOR_HEADLESS ?? 'true').toLowerCase() !== 'false';
  const extra = (env.EMULATOR_EXTRA_ARGS || '').split(/\s+/).filter(Boolean);

  const args = [
    '-avd', avdName(env),
    '-no-snapshot',
    '-no-boot-anim',
    '-gpu', gpu,
    '-no-audio',
    '-port', port,
    ...(wantHeadless ? ['-no-window'] : []),
    ...extra
  ];

  const logPath = path.join(runsDir(), 'emulator.log');
  const out = openSync(logPath, 'a');
  const child = spawn(tools.emulator, args, {
    env: buildToolEnv(env),
    detached: true,
    stdio: ['ignore', out, out]
  });
  child.unref();

  await waitForBoot(env, { serial });
  settleDevice(env, serial);
  return { reused: false, serial };
}

export function assertSuccessfulEmulatorStop(result, serial) {
  if (!result?.ok) {
    const reason = String(result?.stderr || result?.stdout || 'unknown adb failure').trim();
    throw new Error(`Failed to stop emulator ${serial}: ${reason.slice(0, 400)}`);
  }
  return { stopped: true };
}

export function stopEmulator(env = resolveEnv().env) {
  const serial = serialOf(env);
  const present = listDevices(env).some((d) => d.serial === serial);
  if (!present) {
    return { stopped: false };
  }
  const result = adb(['emu', 'kill'], { env, serial });
  return assertSuccessfulEmulatorStop(result, serial);
}

// Detects the app package id straight from the APK (no install needed) via apkanalyzer,
// falling back to aapt2 dump badging.
export function detectAppId(env = resolveEnv().env, apk = apkPath(env)) {
  const tools = toolPaths(env);
  const analyzer = run(tools.apkanalyzer, ['manifest', 'application-id', apk], { env });
  if (analyzer.ok) {
    const id = analyzer.stdout.trim().split(/\r?\n/).pop()?.trim();
    if (id && /^[A-Za-z][\w.]+$/.test(id)) {
      return id;
    }
  }
  const aapt = run(tools.aapt2, ['dump', 'badging', apk], { env });
  if (aapt.ok) {
    const match = aapt.stdout.match(/package:\s*name='([^']+)'/);
    if (match) {
      return match[1];
    }
  }
  throw new Error(`Could not detect appId from ${apk}. apkanalyzer: ${analyzer.stderr.slice(0, 200)}`);
}

// Resolves the launchable activity for an installed app via the package manager.
export function detectLaunchActivity(env = resolveEnv().env, appId, serial = serialOf(env)) {
  const result = adb(['shell', 'cmd', 'package', 'resolve-activity', '--brief', appId], { env, serial });
  if (result.ok) {
    const line = result.stdout.replace(/\r/g, '').trim().split(/\n/).pop()?.trim();
    if (line && line.includes('/')) {
      return line;
    }
  }
  return undefined;
}

export function installApk(env = resolveEnv().env, apk = apkPath(env)) {
  if (!existsSync(apk)) {
    throw new Error(`APK not found at ${apk}. Set APK_PATH in .env or drop app.apk in the project root.`);
  }
  const serial = serialOf(env);
  const result = adb(['install', '-r', '-g', apk], { env, serial, timeout: 300000 });
  if (!result.ok) {
    throw new Error(`adb install failed: ${(result.stderr || result.stdout).slice(0, 400)}`);
  }
  return { installed: true };
}

export function uninstallApp(env = resolveEnv().env, appId) {
  const serial = serialOf(env);
  // Tolerate "not installed" — the goal is a guaranteed-clean starting state.
  return adb(['uninstall', appId], { env, serial, timeout: 120000 });
}

// Maps a flow's appId to the APK that contains it, so a multi-app suite installs the
// right build per flow. Resolution order: env override APK_<APPID> -> ai/apps.json ->
// APK_PATH fallback. Paths may be absolute or relative to the repo root.
export function apksConfig() {
  const configPath = path.join(REPO_ROOT, 'ai', 'apps.json');
  if (existsSync(configPath)) {
    try {
      const parsed = JSON.parse(readFileSync(configPath, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

export function resolveApkForAppId(env = resolveEnv().env, appId) {
  const toAbs = (p) => (path.isAbsolute(p) ? p : path.resolve(REPO_ROOT, p));
  if (appId) {
    const envKey = `APK_${String(appId).replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`;
    if (env[envKey]) {
      return toAbs(env[envKey]);
    }
    const mapped = apksConfig()[appId];
    if (mapped) {
      return toAbs(mapped);
    }
  }
  return apkPath(env);
}

// Resolves the exact artifact that will be installed before any emulator work begins.
// A non-auto spec declaration is a hard contract: the package embedded in that APK
// must be the declared package, rather than merely whatever APP_ID was persisted by a
// previous run.
export function resolveAppIdentity(env = resolveEnv().env, {
  declaredAppId,
  appId,
  apkPath: explicitApkPath,
  resolveApk = resolveApkForAppId,
  detectAppId: detectAppIdImpl = detectAppId,
  hashApk = sha256File,
  serial = serialOf(env)
} = {}) {
  const declared = String(declaredAppId ?? '').trim();
  const expectedAppId = declared && declared.toLowerCase() !== 'auto'
    ? declared
    : String(appId ?? '').trim() || undefined;
  const apk = path.resolve(explicitApkPath ?? resolveApk(env, expectedAppId));
  if (!existsSync(apk)) {
    throw new Error(`APK_IDENTITY: APK not found at ${apk}.`);
  }
  const detectedAppId = detectAppIdImpl(env, apk);
  if (expectedAppId && detectedAppId !== expectedAppId) {
    throw new Error(`APK_IDENTITY: declared appId ${expectedAppId} does not match APK appId ${detectedAppId} (${apk}).`);
  }
  return {
    appId: detectedAppId,
    apkPath: apk,
    apkSha256: hashApk(apk),
    deviceSerial: serial
  };
}

export function classifyInstalledStateQuery(result, appId) {
  const stdout = String(result?.stdout ?? '').replace(/\r/g, '').trim();
  const stderr = String(result?.stderr ?? '').replace(/\r/g, '').trim();
  if (result?.ok !== true) {
    const reason = stderr || stdout || 'unknown adb failure';
    throw new Error(`Installed-state query failed for ${appId}: ${reason.slice(0, 400)}`);
  }
  if (stderr) {
    throw new Error(`Installed-state query failed for ${appId}: ${stderr.slice(0, 400)}`);
  }
  if (!stdout) return false;
  const lines = stdout.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length > 0 && lines.every((line) => /^package:\S+$/.test(line))) return true;
  throw new Error(`Installed-state query returned unexpected output for ${appId}: ${stdout.slice(0, 400)}`);
}

export function isAppInstalled(env = resolveEnv().env, appId) {
  const serial = serialOf(env);
  const result = adb(['shell', 'pm', 'path', appId], { env, serial, timeout: 120000 });
  return classifyInstalledStateQuery(result, appId);
}

export function assertSuccessfulUninstall(result, appId) {
  if (!result?.ok || !/^Success\s*$/mi.test(String(result.stdout ?? ''))) {
    const reason = String(result?.stderr || result?.stdout || 'unknown adb failure').trim();
    throw new Error(`adb uninstall failed for ${appId}: ${reason.slice(0, 400)}`);
  }
  return { uninstalled: true };
}

// Guarantees a clean app before a test run: uninstall (clears all local data/cache)
// then install fresh. So no cached state from a previous run can affect actions.
// Detects the appId from the APK being installed so it uninstalls the right app.
export function freshInstall(env = resolveEnv().env, apk = apkPath(env), dependencies = {}) {
  const {
    appId: suppliedAppId,
    detectAppId: detectAppIdImpl = detectAppId,
    isInstalled: isInstalledImpl = isAppInstalled,
    uninstall: uninstallImpl = uninstallApp,
    install: installImpl = installApk
  } = dependencies;
  const appId = String(suppliedAppId ?? detectAppIdImpl(env, apk)).trim();
  if (!appId) {
    throw new Error(`APK_IDENTITY: could not resolve appId for fresh install of ${apk}.`);
  }
  const wasInstalled = isInstalledImpl(env, appId);
  if (typeof wasInstalled !== 'boolean') {
    throw new Error(`Installed-state query returned an invalid result for ${appId}; expected true or false.`);
  }
  if (wasInstalled) {
    assertSuccessfulUninstall(uninstallImpl(env, appId), appId);
  }
  const installResult = installImpl(env, apk);
  if (!installResult || typeof installResult !== 'object' || installResult.installed !== true) {
    throw new Error(`adb install did not prove a successful installation for ${appId}.`);
  }
  if (installResult.appId !== undefined && installResult.appId !== appId) {
    throw new Error(`adb install result appId ${installResult.appId} does not match ${appId}.`);
  }
  return { appId, uninstalled: wasInstalled, installed: true };
}

export function launchApp(env = resolveEnv().env, appId) {
  const serial = serialOf(env);
  // Prefer an explicit activity start (more reliable than monkey on slow cold starts);
  // fall back to a monkey LAUNCHER intent when the activity is unknown.
  const activity = (env.LAUNCH_ACTIVITY || readAppIdRecord()?.launchActivity || '').trim();
  if (activity && activity.includes('/')) {
    const result = adb(['shell', 'am', 'start', '-n', activity], { env, serial });
    if (result.ok) {
      return result;
    }
  }
  return adb(['shell', 'monkey', '-p', appId, '-c', 'android.intent.category.LAUNCHER', '1'], { env, serial });
}

export function clearApp(env = resolveEnv().env, appId) {
  const serial = serialOf(env);
  return adb(['shell', 'pm', 'clear', appId], { env, serial });
}

export function appIdRecordPath() {
  return path.join(runsDir(), 'app-id.json');
}

export function sha256File(file) {
  return crypto.createHash('sha256').update(readFileSync(file)).digest('hex');
}

// Persists detected identity to .android-runs/app-id.json and upserts APP_ID +
// LAUNCH_ACTIVITY into <repo>/.env so flows + generation can reference them.
export function persistAppId(env, { appId, launchActivity, apk }) {
  const record = {
    appId,
    launchActivity: launchActivity ?? null,
    apkPath: apk,
    apkSha256: existsSync(apk) ? sha256File(apk) : null,
    detectedAt: new Date().toISOString()
  };
  writeFileSync(appIdRecordPath(), `${JSON.stringify(record, null, 2)}\n`);
  upsertEnvVar('APP_ID', appId);
  if (launchActivity) {
    upsertEnvVar('LAUNCH_ACTIVITY', launchActivity);
  }
  return record;
}

// Replaces or appends a KEY=value line in <repo>/.env (creates the file if absent).
export function upsertEnvVar(key, value) {
  const envPath = path.join(REPO_ROOT, '.env');
  let lines = existsSync(envPath) ? readFileSync(envPath, 'utf8').split(/\r?\n/) : [];
  const pattern = new RegExp(`^\\s*(export\\s+)?${key}\\s*=`);
  let replaced = false;
  lines = lines.map((line) => {
    if (pattern.test(line)) {
      replaced = true;
      return `${key}=${value}`;
    }
    return line;
  });
  if (!replaced) {
    if (lines.length && lines[lines.length - 1] !== '') {
      lines.push('');
    }
    lines.push(`${key}=${value}`);
  }
  writeFileSync(envPath, lines.join('\n').replace(/\n+$/, '\n'));
}

export function readAppIdRecord() {
  const file = appIdRecordPath();
  if (!existsSync(file)) {
    return undefined;
  }
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

// Resolves the appId to use: env APP_ID > app-id.json record > detect from APK.
export function resolveAppId(env = resolveEnv().env) {
  const fromEnv = (env.APP_ID || '').trim();
  if (fromEnv) {
    return fromEnv;
  }
  const record = readAppIdRecord();
  if (record?.appId) {
    return record.appId;
  }
  return detectAppId(env);
}

export function apkInfo(env = resolveEnv().env) {
  const apk = apkPath(env);
  if (!existsSync(apk)) {
    return { exists: false, path: apk };
  }
  return { exists: true, path: apk, sizeBytes: statSync(apk).size };
}
