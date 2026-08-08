#!/usr/bin/env node
// Emulator lifecycle CLI: start | stop | status | wait.

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveEnv } from '../lib/env.mjs';
import { isBooted, listDevices, serialOf, startEmulator, stopEmulator, waitForBoot } from './device-lib.mjs';

function printHelp() {
  console.log(`Usage:
  node scripts/device/emulator.mjs start [--window]   boot the AVD (headless by default) and wait for boot
  node scripts/device/emulator.mjs stop               adb emu kill the running emulator
  node scripts/device/emulator.mjs status             show attached devices + boot state
  node scripts/device/emulator.mjs wait               wait for the emulator to finish booting`);
}

async function runCli() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '--help' || command === '-h') {
    printHelp();
    return;
  }
  const { env } = resolveEnv();
  const serial = serialOf(env);

  switch (command) {
    case 'start': {
      const headless = !rest.includes('--window');
      console.log(`Starting emulator (AVD ${env.AVD_NAME || 'apt_pixel6_api34'}, serial ${serial}, ${headless ? 'headless' : 'windowed'})...`);
      const result = await startEmulator(env, { headless });
      console.log(result.reused ? `Reusing already-booted emulator ${serial}.` : `Emulator ${serial} booted.`);
      break;
    }
    case 'stop': {
      const result = stopEmulator(env);
      console.log(result.stopped ? `Stopped emulator ${serial}.` : `No emulator ${serial} running.`);
      break;
    }
    case 'status': {
      const devices = listDevices(env);
      if (!devices.length) {
        console.log('No devices attached.');
      } else {
        for (const d of devices) {
          console.log(`- ${d.serial}: ${d.state}`);
        }
      }
      console.log(`Target ${serial} booted: ${isBooted(env, serial) ? 'yes' : 'no'}`);
      break;
    }
    case 'wait': {
      await waitForBoot(env, { serial });
      console.log(`Emulator ${serial} is booted.`);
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
  runCli().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
