// Thin spawnSync wrappers used by every device/AI script. Always runs with
// buildToolEnv() so JAVA_HOME + the Android/Maestro bin dirs resolve even when the
// user has not configured their shell. shell:false everywhere (args are argv, never
// interpolated into a shell string).

import { spawnSync } from 'node:child_process';

import { buildToolEnv, resolveEnv } from './env.mjs';

// Captures stdout/stderr. Returns { status, stdout, stderr, ok }.
export function run(file, args = [], { env, cwd, input, timeout, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const toolEnv = buildToolEnv(env ?? resolveEnv().env);
  const result = spawnSync(file, args, {
    cwd,
    env: toolEnv,
    input,
    timeout,
    maxBuffer,
    encoding: 'utf8',
    shell: false
  });
  if (result.error) {
    return { status: 1, stdout: result.stdout ?? '', stderr: `${result.stderr ?? ''}${result.error.message}`, ok: false };
  }
  const status = result.status ?? 1;
  return { status, stdout: result.stdout ?? '', stderr: result.stderr ?? '', ok: status === 0 };
}

// Streams child output to the parent's stdio (for long-running commands like maestro
// test / emulator boot). Returns { status, ok }.
export function runInherit(file, args = [], { env, cwd, timeout } = {}) {
  const toolEnv = buildToolEnv(env ?? resolveEnv().env);
  const result = spawnSync(file, args, { cwd, env: toolEnv, timeout, stdio: 'inherit', shell: false });
  // Node reports `status: null` when the child terminates by signal. That is never
  // a successful execution, even when spawnSync itself did not produce an Error.
  const status = result.status ?? 1;
  return { status, ok: status === 0, error: result.error };
}
