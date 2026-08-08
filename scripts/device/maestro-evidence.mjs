import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { redactArtifactText } from '../ai/lib/artifact-redactor.mjs';
import { verifyMaestroJUnitReport } from '../ai/lib/strict-junit.mjs';
import { REPO_ROOT } from '../lib/env.mjs';

const PRIVATE_DIRECTORY_MODE = 0o700;
const PRIVATE_FILE_MODE = 0o600;
const DEFAULT_LIMITS = Object.freeze({
  maxFiles: 256,
  maxFileBytes: 8 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024
});
const SAFE_VARIABLE_KEYS = new Set([
  'RUN_ID',
  'RUN_NUM',
  'BALANCE_AMOUNT',
  'PB_API_BASE',
  'MAESTRO_FORWARD',
  'MAESTRO_FILENAME',
  'MAESTRO_DEVICE_UDID',
  'MAESTRO_SHARD_ID',
  'MAESTRO_SHARD_INDEX'
]);
const SENSITIVE_VARIABLE_KEY = /(?:password|passwd|pwd|secret|credential|token|authorization|cookie|oauth|basic|phone|email|otp|code|uuid|session[_-]?id|user[_-]?(?:id|name)|expert|agent|(?:api|access|private|signing|encryption)[_-]?key)/i;
const TEXT_EXTENSIONS = new Set(['.log', '.txt', '.xml', '.yaml', '.yml', '.html', '.md', '.js']);
const SCREENSHOT_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const DEFAULT_PROCESS_OUTPUT_BYTES = 64 * 1024;

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function privateDirectory(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: PRIVATE_DIRECTORY_MODE });
  fs.chmodSync(directory, PRIVATE_DIRECTORY_MODE);
}

function privateFileParent(directory) {
  if (!fs.existsSync(directory)) {
    privateDirectory(directory);
    return;
  }
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error('Durable Maestro evidence parent must be a regular directory.');
  }
}

function privateFile(filePath, bytes, { hardenParent = true } = {}) {
  if (hardenParent) privateDirectory(path.dirname(filePath));
  else privateFileParent(path.dirname(filePath));
  const descriptor = fs.openSync(filePath, 'wx', PRIVATE_FILE_MODE);
  try {
    fs.writeFileSync(descriptor, bytes);
    fs.fsyncSync(descriptor);
  } finally {
    fs.closeSync(descriptor);
  }
}

function normalizedLimits(overrides = {}) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) {
    throw new TypeError('Maestro evidence limits must be an object.');
  }
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isInteger(value) || value < 1) {
      throw new TypeError(`Maestro evidence ${name} must be a positive integer.`);
    }
  }
  return limits;
}

function inventoryEvidence(rawDebugDir, limits) {
  if (!fs.existsSync(rawDebugDir)) return [];
  const rootStat = fs.lstatSync(rawDebugDir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error('Maestro raw debug root must be a regular directory, not a symlink.');
  }
  const files = [];
  let totalBytes = 0;
  let entryCount = 0;
  const visit = (directory) => {
    for (const name of fs.readdirSync(directory)) {
      entryCount += 1;
      const absolutePath = path.join(directory, name);
      const stat = fs.lstatSync(absolutePath);
      if (stat.isSymbolicLink()) {
        throw new Error(`Maestro raw debug evidence entry #${entryCount} is a forbidden symlink.`);
      }
      if (stat.isDirectory()) {
        visit(absolutePath);
        continue;
      }
      if (!stat.isFile()) {
        throw new Error(`Maestro raw debug evidence entry #${entryCount} is not a regular file.`);
      }
      if (stat.size > limits.maxFileBytes) {
        throw new Error(`Maestro raw debug evidence entry #${entryCount} exceeds the maximum file size.`);
      }
      files.push({
        absolutePath,
        relativePath: path.relative(rawDebugDir, absolutePath).split(path.sep).join('/'),
        size: stat.size
      });
      if (files.length > limits.maxFiles) {
        throw new Error(`Maestro raw debug evidence exceeds maximum file count ${limits.maxFiles}.`);
      }
      totalBytes += stat.size;
      if (totalBytes > limits.maxTotalBytes) {
        throw new Error(`Maestro raw debug evidence exceeds maximum total size ${limits.maxTotalBytes}.`);
      }
    }
  };
  visit(rawDebugDir);
  return files.sort((left, right) => left.relativePath.localeCompare(right.relativePath));
}

function normalizedSensitiveEnvironment(sensitiveEnv) {
  if (sensitiveEnv === undefined) return new Map();
  if (!sensitiveEnv || typeof sensitiveEnv !== 'object' || Array.isArray(sensitiveEnv)) {
    throw new TypeError('Maestro sensitiveEnv must be an object.');
  }
  return new Map(Object.entries(sensitiveEnv)
    .filter(([key, value]) => !SAFE_VARIABLE_KEYS.has(key) && typeof value === 'string' && value.length > 0));
}

function walkObjects(value, visitor) {
  if (Array.isArray(value)) {
    for (const child of value) walkObjects(child, visitor);
    return;
  }
  if (!value || typeof value !== 'object') return;
  visitor(value);
  for (const child of Object.values(value)) walkObjects(child, visitor);
}

function walkStrings(value, visitor) {
  if (typeof value === 'string') {
    visitor(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const child of value) walkStrings(child, visitor);
    return;
  }
  if (!value || typeof value !== 'object') return;
  for (const child of Object.values(value)) walkStrings(child, visitor);
}

function forwardedKeys(environment) {
  const raw = typeof environment?.MAESTRO_FORWARD === 'string' ? environment.MAESTRO_FORWARD : '';
  return new Set(raw.split(',').map((key) => key.trim()).filter(Boolean));
}

function collectSensitiveEnvironment(parsedArtifacts, suppliedEnvironment) {
  const sensitive = new Map(suppliedEnvironment);
  for (const parsed of parsedArtifacts.values()) {
    walkObjects(parsed, (object) => {
      const environment = object.defineVariablesCommand?.env;
      if (!environment || typeof environment !== 'object' || Array.isArray(environment)) return;
      const forwarded = forwardedKeys(environment);
      for (const [key, value] of Object.entries(environment)) {
        if (SAFE_VARIABLE_KEYS.has(key) || typeof value !== 'string' || value.length === 0) continue;
        if (forwarded.has(key) || SENSITIVE_VARIABLE_KEY.test(key)) sensitive.set(key, value);
      }
    });
  }
  return sensitive;
}

function exactValues(sensitiveEnvironment) {
  return [...new Set([...sensitiveEnvironment.values()])].sort((left, right) => right.length - left.length);
}

function redactText(value, sensitiveEnvironment) {
  return redactArtifactText(value, { exactValues: exactValues(sensitiveEnvironment) });
}

function boundedUtf8(value, maxBytes) {
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new TypeError('Maestro output maxBytes must be a positive integer.');
  }
  const source = String(value ?? '');
  if (Buffer.byteLength(source, 'utf8') <= maxBytes) return source;
  const suffix = '\n…[sanitized Maestro output truncated]…\n';
  const contentLimit = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  let prefix = '';
  let bytes = 0;
  for (const character of source) {
    const size = Buffer.byteLength(character, 'utf8');
    if (bytes + size > contentLimit) break;
    prefix += character;
    bytes += size;
  }
  return `${prefix}${suffix}`;
}

export function sanitizeMaestroProcessOutput(value, {
  sensitiveEnv,
  maxBytes = DEFAULT_PROCESS_OUTPUT_BYTES
} = {}) {
  return boundedUtf8(redactText(value, normalizedSensitiveEnvironment(sensitiveEnv)), maxBytes);
}

function scriptSourceMarker(source) {
  const bytes = Buffer.from(source, 'utf8');
  return `[REDACTED_SCRIPT_SOURCE sha256=${sha256(bytes)} bytes=${bytes.length}]`;
}

function sanitizeJson(value, sensitiveEnvironment, state = {}) {
  if (typeof value === 'string') return redactText(value, sensitiveEnvironment);
  if (Array.isArray(value)) {
    return value.map((child) => sanitizeJson(child, sensitiveEnvironment, state));
  }
  if (!value || typeof value !== 'object') return value;

  const output = {};
  for (const [key, child] of Object.entries(value)) {
    if (state.currentKey === 'runScriptCommand' && key === 'script' && typeof child === 'string') {
      output[key] = scriptSourceMarker(child);
      continue;
    }
    if (state.variableEnvironment) {
      if (SAFE_VARIABLE_KEYS.has(key)) {
        output[key] = key === 'PB_API_BASE' && typeof child === 'string'
          ? redactArtifactText(child)
          : child;
      } else if (sensitiveEnvironment.has(key) || SENSITIVE_VARIABLE_KEY.test(key)) {
        output[key] = '[REDACTED]';
      } else {
        output[key] = sanitizeJson(child, sensitiveEnvironment, { currentKey: key });
      }
      continue;
    }
    if (SENSITIVE_VARIABLE_KEY.test(key) && typeof child === 'string') {
      output[key] = '[REDACTED]';
      continue;
    }
    output[key] = sanitizeJson(child, sensitiveEnvironment, {
      currentKey: key,
      variableEnvironment: state.currentKey === 'defineVariablesCommand' && key === 'env'
    });
  }
  return output;
}

function inspectHierarchyEvidence(parsedArtifacts, sensitiveEnvironment) {
  let found = false;
  let sensitive = false;
  const inspectHierarchy = (hierarchy) => {
    found = true;
    walkStrings(hierarchy, (value) => {
      if (redactText(value, sensitiveEnvironment) !== value) sensitive = true;
    });
  };
  for (const parsed of parsedArtifacts.values()) {
    walkObjects(parsed, (object) => {
      if (object.hierarchyRoot && typeof object.hierarchyRoot === 'object') {
        inspectHierarchy(object.hierarchyRoot);
      }
    });
  }
  if (!found) return 'missing';
  return sensitive ? 'sensitive' : 'safe';
}

function parseJsonArtifacts(files) {
  const parsed = new Map();
  for (const file of files) {
    if (path.extname(file.relativePath).toLowerCase() !== '.json') continue;
    let value;
    try {
      value = JSON.parse(fs.readFileSync(file.absolutePath, 'utf8'));
    } catch {
      throw new Error('Maestro raw JSON evidence contains an invalid JSON artifact.');
    }
    parsed.set(file.absolutePath, value);
  }
  return parsed;
}

function projectedArtifactPath(file, index) {
  const extension = path.extname(file.relativePath).toLowerCase();
  const safeExtension = /^[.][a-z0-9]{1,8}$/.test(extension) ? extension : '.bin';
  return `artifact-${String(index + 1).padStart(3, '0')}${safeExtension}`;
}

function publishProjection(stagingDirectory, durableDebugDir) {
  if (fs.existsSync(durableDebugDir)) {
    throw new Error(`Durable Maestro debug directory already exists: ${durableDebugDir}`);
  }
  privateDirectory(path.dirname(durableDebugDir));
  fs.renameSync(stagingDirectory, durableDebugDir);
}

export function projectMaestroDebugEvidence({
  rawDebugDir,
  durableDebugDir,
  sensitiveEnv,
  limits: limitOverrides
}) {
  if (typeof rawDebugDir !== 'string' || !rawDebugDir ||
      typeof durableDebugDir !== 'string' || !durableDebugDir) {
    throw new TypeError('Raw and durable Maestro debug directories are required.');
  }
  const limits = normalizedLimits(limitOverrides);
  const files = inventoryEvidence(rawDebugDir, limits);
  const parsedArtifacts = parseJsonArtifacts(files);
  const sensitiveEnvironment = collectSensitiveEnvironment(
    parsedArtifacts,
    normalizedSensitiveEnvironment(sensitiveEnv)
  );
  const hierarchyEvidence = inspectHierarchyEvidence(parsedArtifacts, sensitiveEnvironment);
  const stagingDirectory = `${durableDebugDir}.stage-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const manifest = {
    schemaVersion: 1,
    status: 'sanitized',
    hierarchyEvidence,
    screenshots: { retained: 0, omitted: 0 },
    files: []
  };

  privateDirectory(stagingDirectory);
  try {
    for (const [index, file] of files.entries()) {
      const extension = path.extname(file.relativePath).toLowerCase();
      // Maestro filenames can include a rendered command label. Persist only an
      // ordinal name so a forwarded value cannot escape through a path or manifest.
      const projectedPath = projectedArtifactPath(file, index);
      const destination = path.join(stagingDirectory, projectedPath);
      if (extension === '.json') {
        const projected = sanitizeJson(parsedArtifacts.get(file.absolutePath), sensitiveEnvironment);
        const bytes = Buffer.from(`${JSON.stringify(projected, null, 2)}\n`, 'utf8');
        privateFile(destination, bytes);
        manifest.files.push({ path: projectedPath, action: 'sanitized', sha256: sha256(bytes) });
        continue;
      }
      if (TEXT_EXTENSIONS.has(extension)) {
        const bytes = Buffer.from(redactText(fs.readFileSync(file.absolutePath, 'utf8'), sensitiveEnvironment), 'utf8');
        privateFile(destination, bytes);
        manifest.files.push({ path: projectedPath, action: 'sanitized', sha256: sha256(bytes) });
        continue;
      }
      if (SCREENSHOT_EXTENSIONS.has(extension)) {
        // A hierarchy can prove that known semantic strings are unsafe, but it cannot
        // prove opaque WebView/canvas/image pixels are safe. Until an image-level masker
        // exists, fail closed while recording whether hierarchy evidence was available.
        manifest.screenshots.omitted += 1;
        manifest.files.push({
          path: projectedPath,
          action: 'omitted',
          reason: hierarchyEvidence === 'sensitive'
            ? 'sensitive-hierarchy-evidence'
            : hierarchyEvidence === 'missing'
              ? 'missing-hierarchy-evidence'
              : 'image-sanitizer-unavailable'
        });
        continue;
      }
      manifest.files.push({ path: projectedPath, action: 'omitted', reason: 'unsupported-artifact-type' });
    }
    privateFile(
      path.join(stagingDirectory, 'evidence-manifest.json'),
      Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
    );
    publishProjection(stagingDirectory, durableDebugDir);
    return Object.freeze({
      debugDir: durableDebugDir,
      hierarchyEvidence,
      screenshots: Object.freeze({ ...manifest.screenshots }),
      fileCount: manifest.files.length
    });
  } catch (error) {
    fs.rmSync(stagingDirectory, { recursive: true, force: true });
    throw error;
  }
}

function xmlAttribute(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function junitCounts(value) {
  return {
    total: value.total,
    passed: value.passed,
    failed: value.failed,
    errors: value.errors,
    skipped: value.skipped
  };
}

function sameJunitCounts(left, right) {
  return JSON.stringify(junitCounts(left)) === JSON.stringify(junitCounts(right));
}

function canonicalJUnit(verdict, targetPath) {
  const failures = verdict.failed - verdict.errors;
  const outcomes = [
    ...Array.from({ length: verdict.passed }, () => 'pass'),
    ...Array.from({ length: failures }, () => 'failure'),
    ...Array.from({ length: verdict.errors }, () => 'error'),
    ...Array.from({ length: verdict.skipped }, () => 'skipped')
  ];
  const cases = outcomes.map((outcome, index) => {
    const prefix = `    <testcase name="sanitized-case-${index + 1}" file="${xmlAttribute(targetPath)}"`;
    if (outcome === 'pass') return `${prefix}/>`;
    if (outcome === 'failure') {
      return `${prefix}><failure message="Sanitized Maestro failure">See sanitized debug evidence.</failure></testcase>`;
    }
    if (outcome === 'error') {
      return `${prefix}><error message="Sanitized Maestro error">See sanitized debug evidence.</error></testcase>`;
    }
    return `${prefix}><skipped message="Sanitized Maestro skip"/></testcase>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites tests="${verdict.total}" failures="${failures}" errors="${verdict.errors}" skipped="${verdict.skipped}">`,
    `  <testsuite name="sanitized-maestro" tests="${verdict.total}" failures="${failures}" errors="${verdict.errors}" skipped="${verdict.skipped}">`,
    ...cases,
    '  </testsuite>',
    '</testsuites>',
    ''
  ].join('\n');
}

export function sanitizeMaestroJUnit(value, { sensitiveEnv, flowPath } = {}) {
  // Validate the supplied map even though the canonical projection contains no raw
  // text. This keeps the public contract fail-closed for malformed caller input.
  normalizedSensitiveEnvironment(sensitiveEnv);
  if (typeof flowPath !== 'string' || !flowPath.trim()) {
    throw new TypeError('Maestro JUnit sanitization requires the executed flow path.');
  }
  const original = String(value ?? '');
  const sourceVerdict = verifyMaestroJUnitReport(original);
  if (sourceVerdict.total < 1) {
    throw new Error('Maestro raw JUnit is missing or structurally invalid.');
  }
  const targetPath = path.relative(REPO_ROOT, path.resolve(flowPath)).split(path.sep).join('/');
  const targetVerdict = verifyMaestroJUnitReport(original, { targetPath });
  if (!sameJunitCounts(sourceVerdict, targetVerdict) || sourceVerdict.reason !== targetVerdict.reason) {
    throw new Error('Maestro raw JUnit does not identify the executed flow.');
  }
  const failures = sourceVerdict.failed - sourceVerdict.errors;
  if (failures < 0 || sourceVerdict.passed + failures + sourceVerdict.errors + sourceVerdict.skipped !== sourceVerdict.total) {
    throw new Error('Maestro raw JUnit has inconsistent outcome counts.');
  }

  const sanitized = canonicalJUnit(sourceVerdict, targetPath);
  const sanitizedVerdict = verifyMaestroJUnitReport(sanitized, { targetPath });
  if (!sameJunitCounts(sourceVerdict, sanitizedVerdict)) {
    throw new Error('Sanitized Maestro JUnit changed its execution verdict.');
  }
  return sanitized;
}

export function writePrivateAtomic(filePath, bytes) {
  privateFileParent(path.dirname(filePath));
  const temporaryPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    privateFile(temporaryPath, bytes, { hardenParent: false });
    fs.renameSync(temporaryPath, filePath);
    fs.chmodSync(filePath, PRIVATE_FILE_MODE);
  } finally {
    fs.rmSync(temporaryPath, { force: true });
  }
}
