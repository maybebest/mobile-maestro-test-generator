// Durable, correlated evidence for the composite mobile:e2e pipeline.

import { closeSync, fsyncSync, mkdirSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

import { REPO_ROOT } from '../../lib/env.mjs';
import { redactArtifactDiagnostic } from './artifact-redactor.mjs';

const SCHEMA_VERSION = 1;
const MAX_REASON_LENGTH = 500;
const TERMINAL_STATUSES = new Set(['passed', 'failed']);
const REQUIRED_COUNTERS = Object.freeze({
  bootCount: 0,
  installCount: 0,
  discoveryAttempts: 0,
  generationAttempts: 0,
  reviewCount: 0,
  gateCount: 0,
  maestroRuns: 0
});

function toDate(now) {
  const value = now();
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TypeError('The pipeline clock must return a Date or finite millisecond timestamp.');
  }
  return date;
}

export function sanitizePipelineDiagnostic(value, limit = MAX_REASON_LENGTH) {
  return redactArtifactDiagnostic(value, limit);
}

function boundedReason(error) {
  return sanitizePipelineDiagnostic(error, MAX_REASON_LENGTH);
}

function detailsObject(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) {
    throw new TypeError('Pipeline stage details must be an object.');
  }
  return structuredClone(details);
}

function defaultOutputPath(runId) {
  return path.join(REPO_ROOT, '.ai-runs', 'e2e', runId, 'pipeline.json');
}

function atomicWriteFile(outputPath, content) {
  const directory = path.dirname(outputPath);
  mkdirSync(directory, { recursive: true });
  const temporaryPath = path.join(
    directory,
    `.${path.basename(outputPath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  );
  let descriptor;
  let directoryDescriptor;
  let failure;
  try {
    descriptor = openSync(temporaryPath, 'wx', 0o600);
    writeFileSync(descriptor, content);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = undefined;
    renameSync(temporaryPath, outputPath);
    directoryDescriptor = openSync(directory, 'r');
    fsyncSync(directoryDescriptor);
  } catch (error) {
    failure = error;
  } finally {
    if (descriptor !== undefined) {
      try {
        closeSync(descriptor);
      } catch (error) {
        failure ??= error;
      }
    }
    if (directoryDescriptor !== undefined) {
      try {
        closeSync(directoryDescriptor);
      } catch (error) {
        failure ??= error;
      }
    }
    try {
      unlinkSync(temporaryPath);
    } catch (error) {
      if (error?.code !== 'ENOENT') failure ??= error;
    }
  }
  if (failure) throw failure;
}

function applyEvidencePaths(evidence, details) {
  const supplied = details.evidence ?? {};
  if (supplied && (typeof supplied !== 'object' || Array.isArray(supplied))) {
    throw new TypeError('Pipeline evidence details must be an object.');
  }
  const aliases = {
    discovery: details.discoveryEvidencePath,
    task: details.taskEvidencePath,
    target: details.targetEvidencePath,
    gate: details.gateEvidencePath
  };
  for (const key of Object.keys(evidence)) {
    const value = supplied[key] ?? aliases[key];
    if (typeof value === 'string' && value.trim()) {
      evidence[key] = value;
    }
  }
}

export function createPipelineRecorder({ runId, specPath, outputPath = defaultOutputPath(runId), now = () => new Date(), writeFile = atomicWriteFile }) {
  if (!runId || typeof runId !== 'string') {
    throw new TypeError('Pipeline runId must be a non-empty string.');
  }
  if (!specPath || typeof specPath !== 'string') {
    throw new TypeError('Pipeline specPath must be a non-empty string.');
  }
  if (!outputPath || typeof outputPath !== 'string') {
    throw new TypeError('Pipeline outputPath must be a non-empty string.');
  }
  if (typeof now !== 'function' || typeof writeFile !== 'function') {
    throw new TypeError('Pipeline recorder now and writeFile options must be functions.');
  }

  const started = toDate(now);
  let record = {
    schemaVersion: SCHEMA_VERSION,
    runId,
    specPath,
    startedAt: started.toISOString(),
    endedAt: null,
    durationMs: null,
    status: 'running',
    failureStage: null,
    failureReason: null,
    stages: [],
    counters: { ...REQUIRED_COUNTERS },
    evidence: { discovery: null, task: null, target: null, gate: null },
    cleanup: null
  };

  const commit = (candidate) => {
    writeFile(outputPath, `${JSON.stringify(candidate, null, 2)}\n`);
    record = candidate;
  };

  const findStage = (candidate, name) => candidate.stages.find((stage) => stage.name === name);

  const assertMutable = () => {
    if (TERMINAL_STATUSES.has(record.status) || record.endedAt !== null) {
      throw new Error(`Pipeline record is terminal (${record.status}) and cannot be changed.`);
    }
  };

  const transition = (name, nextStatus, details, error) => {
    assertMutable();
    if (!name || typeof name !== 'string') {
      throw new TypeError('Pipeline stage name must be a non-empty string.');
    }
    const candidate = structuredClone(record);
    const stage = findStage(candidate, name);
    if (!stage) {
      throw new Error(`Pipeline stage was not started: ${name}.`);
    }
    if (stage.status !== 'running') {
      throw new Error(`Pipeline stage has already completed: ${name}.`);
    }
    const completed = toDate(now);
    const cleanDetails = detailsObject(details);
    stage.status = nextStatus;
    stage.endedAt = completed.toISOString();
    stage.elapsedMs = completed.getTime() - new Date(stage.startedAt).getTime();
    Object.assign(stage.details, cleanDetails);
    applyEvidencePaths(candidate.evidence, cleanDetails);
    if (nextStatus === 'failed') {
      stage.reason = boundedReason(error);
      if (!candidate.failureStage) {
        candidate.failureStage = name;
        candidate.failureReason = stage.reason;
      }
    }
    commit(candidate);
  };

  const buildSnapshot = (status) => {
    assertMutable();
    if (!['running', ...TERMINAL_STATUSES].includes(status)) {
      throw new TypeError('Pipeline status must be running, passed, or failed.');
    }
    if (status === 'passed') {
      const failedStage = record.stages.some((stage) => stage.status === 'failed');
      const runningStage = record.stages.some((stage) => stage.status === 'running');
      if (record.failureStage || record.failureReason || failedStage || runningStage) {
        throw new Error('Pipeline cannot be marked passed after a failure or while a stage is running.');
      }
    }
    if (status === 'failed') {
      const hasFailureIdentity = typeof record.failureStage === 'string' && record.failureStage.trim()
        && typeof record.failureReason === 'string' && record.failureReason.trim();
      const failedStage = record.stages.some(
        (stage) => stage.name === record.failureStage && stage.status === 'failed'
      );
      const failedCleanup = record.failureStage === 'cleanup' && record.cleanup?.outcome === 'failed';
      if (!hasFailureIdentity || (!failedStage && !failedCleanup)) {
        throw new Error('A failed terminal pipeline requires failureStage and failureReason from a failed stage or failed cleanup.');
      }
    }
    const candidate = structuredClone(record);
    candidate.status = status;
    if (TERMINAL_STATUSES.has(status)) {
      const ended = toDate(now);
      candidate.endedAt = ended.toISOString();
      candidate.durationMs = ended.getTime() - started.getTime();
    } else {
      candidate.endedAt = null;
      candidate.durationMs = null;
    }
    return candidate;
  };

  return Object.freeze({
    outputPath,
    startStage(name) {
      assertMutable();
      if (!name || typeof name !== 'string') {
        throw new TypeError('Pipeline stage name must be a non-empty string.');
      }
      if (findStage(record, name)) {
        throw new Error(`Pipeline stage was already started: ${name}.`);
      }
      const candidate = structuredClone(record);
      const startedAt = toDate(now).toISOString();
      candidate.stages.push({ name, status: 'running', startedAt, endedAt: null, elapsedMs: null, details: {} });
      commit(candidate);
    },
    finishStage(name, details = {}) {
      transition(name, 'passed', details);
    },
    failStage(name, error, details = {}) {
      transition(name, 'failed', details, error);
    },
    increment(counter, amount = 1) {
      assertMutable();
      if (!counter || typeof counter !== 'string' || !Number.isInteger(amount) || amount < 1) {
        throw new TypeError('Pipeline counters require a name and positive integer amount.');
      }
      const candidate = structuredClone(record);
      candidate.counters[counter] = (candidate.counters[counter] ?? 0) + amount;
      commit(candidate);
    },
    recordCleanup(details) {
      assertMutable();
      const candidate = structuredClone(record);
      candidate.cleanup = detailsObject(details);
      if (candidate.cleanup.reason !== undefined) {
        candidate.cleanup.reason = boundedReason(candidate.cleanup.reason);
      }
      if (candidate.cleanup.outcome === 'failed' && !candidate.failureStage) {
        candidate.failureStage = 'cleanup';
        candidate.failureReason = boundedReason(candidate.cleanup.reason);
      }
      commit(candidate);
    },
    snapshot(status) {
      if (status === undefined) return structuredClone(record);
      if (typeof status !== 'string') throw new TypeError('Pipeline status must be a string.');
      return buildSnapshot(status);
    },
    write(status = record.status) {
      const candidate = buildSnapshot(status);
      commit(candidate);
      return structuredClone(candidate);
    }
  });
}
