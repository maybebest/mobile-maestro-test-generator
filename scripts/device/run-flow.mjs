#!/usr/bin/env node
// Runs a Maestro flow on the booted emulator and writes a JUnit report.
// Used directly (`npm run mobile:flow:run -- flows/smoke/app-smoke.yaml`) and by the gate.

import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveEnv, toolPaths } from '../lib/env.mjs';
import { run } from '../lib/proc.mjs';
import { runsDir, serialOf } from './device-lib.mjs';
import {
  projectMaestroDebugEvidence,
  sanitizeMaestroProcessOutput,
  sanitizeMaestroJUnit,
  writePrivateAtomic
} from './maestro-evidence.mjs';

const PRIVATE_DIRECTORY_MODE = 0o700;
const MAX_RAW_JUNIT_BYTES = 8 * 1024 * 1024;
const MAX_MAESTRO_OUTPUT_BYTES = 64 * 1024;

// Builds `-e KEY=VALUE` args injected into every flow run:
//  - RUN_ID  (alphanumeric, unique per run) and RUN_NUM (numeric) so flows can build
//    UNIQUE test data per run, e.g. `qa.${RUN_ID}@example.com` or `415${RUN_NUM}` — keeps
//    each run a brand-new account without manual data cleanup.
//  - each forwarded test var that is set (default TEST_EMAIL,TEST_LOGIN_CODE via
//    MAESTRO_FORWARD), so PII like the email stays out of committed flows.
export function maestroEnvBindings(env, opts = {}) {
  const runId = opts.runId ?? `${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
  const runNum = opts.runNum ?? String(1000000 + (Date.now() % 9000000));
  const bindings = [{ key: 'RUN_ID', value: runId }, { key: 'RUN_NUM', value: runNum }];
  const keys = String(env.MAESTRO_FORWARD ?? 'TEST_EMAIL,TEST_LOGIN_CODE')
    .split(',').map((k) => k.trim()).filter(Boolean);
  for (const key of keys) {
    if (env[key] !== undefined && env[key] !== '') {
      bindings.push({ key, value: String(env[key]) });
    }
  }
  return bindings;
}

export function maestroEnvArgs(env, opts = {}) {
  return maestroEnvBindings(env, opts).flatMap(({ key, value }) => ['-e', `${key}=${value}`]);
}

function availableDebugDirectory(runDirectory) {
  const preferred = path.join(runDirectory, 'maestro-debug');
  if (!existsSync(preferred)) return preferred;
  for (let index = 2; index < 10_000; index += 1) {
    const candidate = path.join(runDirectory, `maestro-debug-${index}`);
    if (!existsSync(candidate)) return candidate;
  }
  throw new Error(`Could not allocate a unique Maestro debug directory under ${runDirectory}.`);
}

function readRawJUnit(rawReportPath) {
  if (!existsSync(rawReportPath)) {
    throw new Error('Maestro did not produce the required JUnit report.');
  }
  const stat = lstatSync(rawReportPath);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error('Maestro JUnit evidence must be a regular file, not a symlink.');
  }
  if (stat.size < 1 || stat.size > MAX_RAW_JUNIT_BYTES) {
    throw new Error(`Maestro JUnit evidence must contain 1-${MAX_RAW_JUNIT_BYTES} bytes.`);
  }
  return readFileSync(rawReportPath, 'utf8');
}

function writeSanitizedOutput(destination, value, sensitiveEnv) {
  const sanitized = sanitizeMaestroProcessOutput(value, {
    sensitiveEnv,
    maxBytes: MAX_MAESTRO_OUTPUT_BYTES
  });
  if (!sanitized) return;
  destination.write(sanitized.endsWith('\n') ? sanitized : `${sanitized}\n`);
}

// Runs `maestro test <flow> --format junit --output <reportPath>`. Raw process output,
// JUnit, and debug data stay behind a private temporary boundary; only bounded,
// sanitized terminal output and canonical durable evidence leave it.
// Returns { status, reportPath }.
export function runMaestroFlow(env, flowPath, {
  reportPath,
  runDir,
  runProcess = run,
  stdout = process.stdout,
  stderr = process.stderr
} = {}) {
  const tools = toolPaths(env);
  const dir = runDir ?? path.join(runsDir(), `flow-${Date.now()}`);
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  chmodSync(dir, PRIVATE_DIRECTORY_MODE);
  const report = reportPath ?? path.join(dir, 'report.xml');
  if (existsSync(report)) {
    throw new Error(`Refusing to reuse an existing Maestro JUnit report path: ${report}`);
  }
  const serial = serialOf(env);
  const bindings = maestroEnvBindings(env);
  const sensitiveEnv = Object.fromEntries(bindings.map(({ key, value }) => [key, value]));

  // --device is a global Maestro option and must precede the `test` subcommand.
  // Raw JUnit and debug output can contain every forwarded Maestro variable, resolved
  // input text, hierarchy PII, and full runScript source. They therefore live only in a
  // private OS temp directory. The durable run contains the sanitized projection.
  const rawRoot = mkdtempSync(path.join(os.tmpdir(), 'maestro-raw-evidence-'));
  chmodSync(rawRoot, PRIVATE_DIRECTORY_MODE);
  const rawReportPath = path.join(rawRoot, 'report.xml');
  const rawDebugDir = path.join(rawRoot, 'maestro-debug');
  const debugDir = availableDebugDirectory(dir);
  const args = [
    '--device', serial, 'test', flowPath, '--format', 'junit', '--output', rawReportPath,
    '--debug-output', rawDebugDir,
    ...bindings.flatMap(({ key, value }) => ['-e', `${key}=${value}`])
  ];

  try {
    const result = runProcess(tools.maestro, args, { env, maxBuffer: MAX_RAW_JUNIT_BYTES });
    writeSanitizedOutput(stdout, result?.stdout, sensitiveEnv);
    writeSanitizedOutput(stderr, result?.stderr, sensitiveEnv);
    const rawReport = readRawJUnit(rawReportPath);
    const sanitizedReport = sanitizeMaestroJUnit(rawReport, { sensitiveEnv, flowPath });
    projectMaestroDebugEvidence({ rawDebugDir, durableDebugDir: debugDir, sensitiveEnv });
    try {
      writePrivateAtomic(report, Buffer.from(sanitizedReport, 'utf8'));
    } catch (error) {
      rmSync(debugDir, { recursive: true, force: true });
      throw error;
    }
    const status = Number.isInteger(result?.status) ? result.status : 1;
    return { status, reportPath: report, runDir: dir, debugDir };
  } finally {
    // A cleanup failure is intentionally fatal: returning success while raw credentials
    // remain on disk would violate the evidence boundary.
    rmSync(rawRoot, { recursive: true, force: true });
  }
}

function printHelp() {
  console.log(`Usage:
  node scripts/device/run-flow.mjs <flow.yaml> [--report <path>]

Runs the Maestro flow on the booted emulator (serial from EMULATOR_SERIAL) and writes
a JUnit report. Exit code mirrors Maestro's.`);
}

function runCli() {
  const args = process.argv.slice(2);
  if (!args.length || args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }
  let flow;
  let reportPath;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--report') {
      reportPath = args[i + 1];
      i += 1;
    } else if (!flow) {
      flow = args[i];
    }
  }
  if (!flow) {
    printHelp();
    process.exit(1);
  }

  const { env } = resolveEnv();
  const result = runMaestroFlow(env, path.resolve(flow), { reportPath });
  console.log(`\nJUnit report: ${result.reportPath}`);
  process.exit(result.status);
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  runCli();
}
