#!/usr/bin/env node
// App identity + lifecycle CLI: install | appid | launch | clear.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveEnv } from '../lib/env.mjs';
import {
  apkPath, clearApp, detectAppId, detectLaunchActivity, installApk, launchApp, persistAppId, resolveAppId
} from './device-lib.mjs';

function printHelp() {
  console.log(`Usage:
  node scripts/device/app.mjs install   install app.apk (adb install -r -g), detect appId, persist it
  node scripts/device/app.mjs appid     detect appId from the APK (no install) and persist it
  node scripts/device/app.mjs launch    launch the app on the emulator
  node scripts/device/app.mjs clear     pm clear the app's state`);
}

function runCli() {
  const [command] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    printHelp();
    return;
  }
  const { env } = resolveEnv();

  switch (command) {
    case 'install': {
      const apk = apkPath(env);
      console.log(`Installing ${apk} ...`);
      installApk(env, apk);
      const appId = detectAppId(env, apk);
      const launchActivity = detectLaunchActivity(env, appId);
      const record = persistAppId(env, { appId, launchActivity, apk });
      console.log(`Installed. appId=${record.appId}${record.launchActivity ? ` activity=${record.launchActivity}` : ''}`);
      console.log(`Recorded to .android-runs/app-id.json and .env (APP_ID).`);
      break;
    }
    case 'appid': {
      const apk = apkPath(env);
      const appId = detectAppId(env, apk);
      const launchActivity = detectLaunchActivity(env, appId);
      persistAppId(env, { appId, launchActivity, apk });
      console.log(`appId=${appId}${launchActivity ? ` activity=${launchActivity}` : ''}`);
      break;
    }
    case 'launch': {
      const appId = resolveAppId(env);
      launchApp(env, appId);
      console.log(`Launched ${appId}.`);
      break;
    }
    case 'clear': {
      const appId = resolveAppId(env);
      clearApp(env, appId);
      console.log(`Cleared state for ${appId}.`);
      break;
    }
    default:
      console.error(`Unknown command: ${command}`);
      printHelp();
      process.exit(1);
  }
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  try {
    runCli();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
