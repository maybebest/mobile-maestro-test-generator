import crypto, { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const HEAL_EVENT_SCHEMA = 'mobile-heal-event/v2';
export const ARTIFACT_REF_SCHEMA = 'ai-run-artifact-ref/v2';
export const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function canonicalValue(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Canonical JSON does not support non-finite numbers.');
    return value;
  }
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => {
      if (value[key] === undefined) throw new Error(`Canonical JSON does not support undefined at ${key}.`);
      return [key, canonicalValue(value[key])];
    }));
  }
  throw new Error(`Canonical JSON does not support ${typeof value}.`);
}

export function canonicalJson(value) {
  return JSON.stringify(canonicalValue(value));
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function createRunId() {
  return randomUUID().toLowerCase();
}

export function assertRunId(runId) {
  if (typeof runId !== 'string' || !UUID_V4_PATTERN.test(runId)) {
    throw new Error('Heal run ID must be a canonical lowercase UUID v4.');
  }
  return runId;
}

function assertRegularFile(filePath) {
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`Unsafe non-regular file: ${filePath}`);
  return stat;
}

function assertDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error(`Unsafe directory: ${directory}`);
}

function writeDurableFile(filePath, bytes, { flag = 'wx' } = {}) {
  const fd = fs.openSync(filePath, flag, 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function atomicJson(filePath, value) {
  const temporary = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  writeDurableFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporary, filePath);
}

function eventHash(eventWithoutHash) {
  return sha256Hex(Buffer.from(canonicalJson(eventWithoutHash), 'utf8'));
}

function project(events) {
  const state = {
    schema: 'mobile-heal-projection/v2',
    runId: events[0]?.runId ?? null,
    status: 'new',
    subject: null,
    original: null,
    baseline: null,
    triage: null,
    hierarchy: null,
    providerHandoff: null,
    proposal: null,
    apply: null,
    closure: null,
    eventCount: events.length,
    lastEventHash: events.at(-1)?.eventHash ?? null
  };
  for (const event of events) {
    const payload = event.payload;
    if (event.type === 'run.started') state.status = 'running';
    else if (event.type === 'subject.bound') state.subject = payload;
    else if (event.type === 'original.archived') state.original = payload;
    else if (event.type === 'baseline.completed') state.baseline = payload;
    else if (event.type === 'triage.completed') state.triage = payload;
    else if (event.type === 'hierarchy.bound') state.hierarchy = payload;
    else if (event.type === 'provider.handoff_ready') state.providerHandoff = payload;
    else if (event.type === 'proposal.ready') {
      state.proposal = payload;
      state.status = 'proposal-ready';
    } else if (event.type === 'apply.started') {
      state.apply = { ...payload, status: 'started' };
      state.status = 'applying';
    } else if (event.type === 'apply.target_replaced') {
      state.apply = { ...(state.apply ?? {}), ...payload, status: 'target-replaced' };
    } else if (event.type === 'apply.post_gate_completed') {
      state.apply = { ...(state.apply ?? {}), postGate: payload, status: payload.passed ? 'verified' : 'post-gate-failed' };
    } else if (event.type === 'apply.rolled_back') {
      state.apply = { ...(state.apply ?? {}), rollback: payload, status: 'rolled-back' };
    } else if (event.type === 'run.closed') {
      state.closure = payload;
      state.status = payload.status;
    }
  }
  return state;
}

export function createHealRunStore({ repoRoot, runId = createRunId(), create = false, now = () => new Date().toISOString() }) {
  assertRunId(runId);
  const domainRoot = path.join(path.resolve(repoRoot), '.ai-runs', 'v2', 'heal');
  fs.mkdirSync(domainRoot, { recursive: true, mode: 0o700 });
  assertDirectory(domainRoot);
  const runDirectory = path.join(domainRoot, runId);
  const eventsPath = path.join(runDirectory, 'events.jsonl');
  const projectionPath = path.join(runDirectory, 'projection.json');
  const lockPath = path.join(runDirectory, '.writer.lock');

  if (create) {
    fs.mkdirSync(runDirectory, { recursive: false, mode: 0o700 });
    writeDurableFile(eventsPath, Buffer.alloc(0));
  } else {
    assertDirectory(runDirectory);
    assertRegularFile(eventsPath);
  }

  function loadVerified() {
    assertRegularFile(eventsPath);
    const text = fs.readFileSync(eventsPath, 'utf8');
    if (text && !text.endsWith('\n')) throw new Error('Heal event stream is truncated.');
    const lines = text.split('\n').filter(Boolean);
    const events = [];
    let previousHash = null;
    for (let index = 0; index < lines.length; index += 1) {
      let event;
      try { event = JSON.parse(lines[index]); } catch (error) {
        throw new Error(`Heal event ${index + 1} is invalid JSON: ${error.message}`);
      }
      const { eventHash: storedHash, ...unsigned } = event;
      if (event.schema !== HEAL_EVENT_SCHEMA
        || event.runId !== runId
        || event.sequence !== index + 1
        || event.previousEventHash !== previousHash
        || typeof event.type !== 'string'
        || !event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)
        || storedHash !== eventHash(unsigned)) {
        throw new Error(`Heal event ${index + 1} failed integrity verification.`);
      }
      previousHash = storedHash;
      events.push(event);
    }
    return { events, state: project(events) };
  }

  function append(type, payload) {
    if (!/^[a-z][a-z0-9_.-]+$/.test(type)) throw new Error(`Invalid heal event type: ${type}`);
    const lockFd = fs.openSync(lockPath, 'wx', 0o600);
    try {
      const { events } = loadVerified();
      const unsigned = {
        schema: HEAL_EVENT_SCHEMA,
        runId,
        sequence: events.length + 1,
        previousEventHash: events.at(-1)?.eventHash ?? null,
        occurredAt: now(),
        type,
        payload
      };
      const event = { ...unsigned, eventHash: eventHash(unsigned) };
      const fd = fs.openSync(eventsPath, 'a', 0o600);
      try {
        fs.writeFileSync(fd, `${canonicalJson(event)}\n`);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      const loaded = loadVerified();
      atomicJson(projectionPath, loaded.state);
      return event;
    } finally {
      fs.closeSync(lockFd);
      fs.unlinkSync(lockPath);
    }
  }

  return { runId, runDirectory, eventsPath, projectionPath, append, loadVerified };
}

const MEDIA_EXTENSIONS = new Map([
  ['application/json', 'json'],
  ['application/yaml', 'yaml'],
  ['text/plain', 'txt'],
  ['text/x-diff', 'diff'],
  ['application/xml', 'xml']
]);

export function createHealArtifactStore({ runDirectory }) {
  const root = path.join(path.resolve(runDirectory), 'artifacts');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  assertDirectory(root);

  function write({ kind, mediaType, bytes }) {
    if (!/^[a-z][a-z0-9-]+$/.test(kind)) throw new Error(`Invalid artifact kind: ${kind}`);
    if (!Buffer.isBuffer(bytes)) throw new Error('Artifact bytes must be a Buffer.');
    const extension = MEDIA_EXTENSIONS.get(mediaType);
    if (!extension) throw new Error(`Unsupported artifact media type: ${mediaType}`);
    const sha256 = sha256Hex(bytes);
    const kindDirectory = path.join(root, kind);
    fs.mkdirSync(kindDirectory, { recursive: true, mode: 0o700 });
    assertDirectory(kindDirectory);
    const absolute = path.join(kindDirectory, `${sha256}.${extension}`);
    if (fs.existsSync(absolute)) {
      assertRegularFile(absolute);
      if (!fs.readFileSync(absolute).equals(bytes)) throw new Error('Artifact hash collision detected.');
    } else {
      writeDurableFile(absolute, bytes);
    }
    return {
      schema: ARTIFACT_REF_SCHEMA,
      kind,
      mediaType,
      sha256,
      size: bytes.length,
      path: path.relative(path.resolve(runDirectory), absolute).split(path.sep).join('/')
    };
  }

  function read(reference) {
    if (!reference || reference.schema !== ARTIFACT_REF_SCHEMA
      || !/^[a-z][a-z0-9-]+$/.test(reference.kind)
      || !/^[a-f0-9]{64}$/.test(reference.sha256)
      || !Number.isSafeInteger(reference.size) || reference.size < 0) {
      throw new Error('Invalid heal artifact reference.');
    }
    const absolute = path.resolve(runDirectory, reference.path);
    const relative = path.relative(path.resolve(runDirectory), absolute);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Artifact path escapes the heal run.');
    assertRegularFile(absolute);
    const bytes = fs.readFileSync(absolute);
    if (bytes.length !== reference.size || sha256Hex(bytes) !== reference.sha256) {
      throw new Error(`Artifact failed integrity verification: ${reference.kind}`);
    }
    return bytes;
  }

  return { root, write, read };
}

export function artifactReferences(value, output = []) {
  if (!value || typeof value !== 'object') return output;
  if (value.schema === ARTIFACT_REF_SCHEMA) {
    output.push(value);
    return output;
  }
  for (const child of Array.isArray(value) ? value : Object.values(value)) artifactReferences(child, output);
  return output;
}
