#!/usr/bin/env node
// Idempotent toolchain bootstrap. Each step is guarded by a probe so re-running is a
// no-op. Installs everything under the user-writable standard SDK root
// (~/Library/Android/sdk) with a LOCAL cmdline-tools install so avdmanager anchors to
// that root (the brew cmdline-tools anchor to /opt/homebrew and can't see the images).
// Writes a project-local .env + env.sh; never edits the user's shell profile.

import { existsSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { REPO_ROOT, androidHome, javaHome, maestroHome } from '../lib/env.mjs';
import { upsertEnvVar } from '../device/device-lib.mjs';

const API = process.env.ANDROID_API_LEVEL || '34';
const SYS_IMAGE = process.env.ANDROID_SYSTEM_IMAGE || `system-images;android-${API};google_apis;arm64-v8a`;
const AVD = process.env.AVD_NAME || 'apt_pixel6_api34';
const DEVICE = process.env.AVD_DEVICE || 'pixel_6';
const BREW_SDKMANAGER = '/opt/homebrew/share/android-commandlinetools/cmdline-tools/latest/bin/sdkmanager';

function sh(file, args, { input, env } = {}) {
  const result = spawnSync(file, args, { input, encoding: 'utf8', env: { ...process.env, ...env }, shell: false, stdio: input ? ['pipe', 'inherit', 'inherit'] : 'inherit' });
  return { status: result.status ?? 1, ok: (result.status ?? 1) === 0 };
}

function step(msg) {
  console.log(`\n──▶ ${msg}`);
}

function main() {
  const JAVA_HOME = javaHome(process.env);
  const ANDROID_HOME = androidHome(process.env);
  const MAESTRO_HOME = maestroHome(process.env);
  const env = { JAVA_HOME, ANDROID_HOME, ANDROID_SDK_ROOT: ANDROID_HOME, PATH: `${path.join(JAVA_HOME, 'bin')}:${process.env.PATH}` };

  // 1. Java.
  step('Checking Java (openjdk@17)');
  if (!existsSync(path.join(JAVA_HOME, 'bin', 'java'))) {
    console.error(`Java not found at ${JAVA_HOME}. Install with: brew install openjdk@17`);
    process.exit(1);
  }
  console.log(`JAVA_HOME=${JAVA_HOME}`);

  mkdirSync(ANDROID_HOME, { recursive: true });
  const localCmdline = path.join(ANDROID_HOME, 'cmdline-tools', 'latest', 'bin');
  const localSdkmanager = path.join(localCmdline, 'sdkmanager');
  const localAvdmanager = path.join(localCmdline, 'avdmanager');

  // 2. Local cmdline-tools (so avdmanager anchors to ANDROID_HOME).
  if (!existsSync(localSdkmanager)) {
    step('Installing cmdline-tools;latest into the SDK root');
    const sdkmgr = existsSync(BREW_SDKMANAGER) ? BREW_SDKMANAGER : 'sdkmanager';
    if (!sh(sdkmgr, [`--sdk_root=${ANDROID_HOME}`, 'cmdline-tools;latest'], { env }).ok) {
      console.error('Failed to install cmdline-tools. Install Android command-line tools (brew install --cask android-commandlinetools) and retry.');
      process.exit(1);
    }
  } else {
    console.log('cmdline-tools already present.');
  }

  // 3. Licenses.
  step('Accepting SDK licenses');
  sh(localSdkmanager, [`--sdk_root=${ANDROID_HOME}`, '--licenses'], { input: `${'y\n'.repeat(100)}`, env });

  // 4. SDK packages.
  const packages = ['platform-tools', 'emulator', `platforms;android-${API}`, SYS_IMAGE, 'build-tools;34.0.0'];
  const installed = {
    emulator: existsSync(path.join(ANDROID_HOME, 'emulator', 'emulator')),
    sysimage: existsSync(path.join(ANDROID_HOME, 'system-images', `android-${API}`, 'google_apis', 'arm64-v8a')),
    platform: existsSync(path.join(ANDROID_HOME, 'platforms', `android-${API}`)),
    buildtools: existsSync(path.join(ANDROID_HOME, 'build-tools')) && readdirSync(path.join(ANDROID_HOME, 'build-tools')).length > 0
  };
  if (!Object.values(installed).every(Boolean)) {
    step('Installing SDK packages (emulator, platform, arm64 system image, build-tools)');
    sh(localSdkmanager, [`--sdk_root=${ANDROID_HOME}`, ...packages], { env });
  } else {
    console.log('SDK packages already installed.');
  }

  // 5. AVD.
  const avdIni = path.join(os.homedir(), '.android', 'avd', `${AVD}.ini`);
  if (!existsSync(avdIni)) {
    step(`Creating AVD ${AVD}`);
    sh(localAvdmanager, ['create', 'avd', '--name', AVD, '--package', SYS_IMAGE, '--device', DEVICE], { input: 'no\n', env });
  } else {
    console.log(`AVD ${AVD} already exists.`);
  }

  // 6. Maestro.
  if (!existsSync(path.join(MAESTRO_HOME, 'bin', 'maestro'))) {
    step('Installing Maestro');
    spawnSync('bash', ['-lc', 'curl -Ls https://get.maestro.mobile.dev | bash'], { stdio: 'inherit', env });
  } else {
    console.log('Maestro already installed.');
  }

  // 7. Persist project-local env (no shell-profile edits).
  step('Writing .env + env.sh');
  upsertEnvVar('JAVA_HOME', JAVA_HOME);
  upsertEnvVar('ANDROID_HOME', ANDROID_HOME);
  upsertEnvVar('ANDROID_SDK_ROOT', ANDROID_HOME);
  upsertEnvVar('AVD_NAME', AVD);
  const envSh = [
    '#!/bin/sh',
    '# Source this to put the toolchain on PATH for ad-hoc adb/maestro/emulator use.',
    `export JAVA_HOME="${JAVA_HOME}"`,
    `export ANDROID_HOME="${ANDROID_HOME}"`,
    `export ANDROID_SDK_ROOT="${ANDROID_HOME}"`,
    `export PATH="$JAVA_HOME/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:${MAESTRO_HOME}/bin:$PATH"`,
    ''
  ].join('\n');
  writeFileSync(path.join(REPO_ROOT, 'env.sh'), envSh);

  console.log('\n✓ Bootstrap complete. Verify with: npm run mobile:doctor');
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  main();
}
