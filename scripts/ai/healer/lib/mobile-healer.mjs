import crypto, { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

import { REPO_ROOT } from '../../../lib/env.mjs';
import {
  artifactReferences,
  canonicalJson,
  createHealArtifactStore,
  createHealRunStore,
  sha256Hex
} from './heal-run-store.mjs';
import {
  assertNoSecretLiterals,
  validateHierarchyArtifact,
  verifyHealCandidate
} from './heal-flow-policy.mjs';
import { classifyMaestroFailure, createMobileHealVerification } from './mobile-heal-verification.mjs';
import { readSpecFile, specSha256 } from '../../lib/spec-parser.mjs';

const YAML_MEDIA_TYPE = 'application/yaml';
const JSON_MEDIA_TYPE = 'application/json';
const MAX_HIERARCHY_BYTES = 512 * 1024;
const DEFAULT_VERIFICATION_COUNT = 2;

export const HEAL_OUTPUT_CONTRACT = `You repair one Maestro mobile flow in a proposal-only safety pipeline.

Output contract:
- Return EXACTLY ONE fenced yaml block containing the COMPLETE candidate flow.
- Preserve every existing line unless the requested repair requires it.
- Never delete, weaken, rename, or move an assertion.
- Never change appId, tags, spec header, AC/NEG labels, test data, business actions, or runFlow targets.
- For selector-drift, change exactly one id: or text: selector line owned by an action command. The new selector must be copied exactly from the supplied hierarchy evidence.
- For synchronization, insert exactly one extendedWaitUntil command with only visible and timeout. The timeout must be between 1000 and 10000 milliseconds and its selector must be copied exactly from hierarchy evidence.
- Do not add point, index, childOf, coordinates, sleeps, scripts, secrets, or environment values.
- Do not include commentary outside the yaml block.`;

export class MobileHealError extends Error {
  constructor(code, message, { runId, projectionPath, cause } = {}) {
    super(`${code}: ${message}`, cause ? { cause } : undefined);
    this.name = 'MobileHealError';
    this.code = code;
    this.runId = runId;
    this.projectionPath = projectionPath;
  }
}

function posixRelative(root, absolute) {
  return path.relative(path.resolve(root), path.resolve(absolute)).split(path.sep).join('/');
}

function resolveRegularWithin(repoRoot, suppliedPath, allowedDirectory, extensions) {
  if (typeof suppliedPath !== 'string' || !suppliedPath.trim()) throw new Error('A file path is required.');
  const allowedRoot = path.join(path.resolve(repoRoot), allowedDirectory);
  const absolute = path.resolve(repoRoot, suppliedPath);
  const relative = path.relative(allowedRoot, absolute);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`${suppliedPath} must live under ${allowedDirectory}/.`);
  }
  const stat = fs.lstatSync(absolute);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${suppliedPath} must be a regular file, not a symlink.`);
  if (!extensions.includes(path.extname(absolute).toLowerCase())) {
    throw new Error(`${suppliedPath} has an unsupported extension.`);
  }
  return { absolute, relative: posixRelative(repoRoot, absolute), stat };
}

function captureSnapshot(targetPath) {
  const stat = fs.lstatSync(targetPath, { bigint: true });
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Heal target is not a regular file.');
  const bytes = fs.readFileSync(targetPath);
  return {
    targetPath,
    bytes,
    sha256: sha256Hex(bytes),
    device: String(stat.dev),
    inode: String(stat.ino),
    size: String(stat.size),
    mtimeNs: String(stat.mtimeNs)
  };
}

function sameSnapshot(left, right) {
  return ['sha256', 'device', 'inode', 'size', 'mtimeNs'].every((key) => left[key] === right[key]);
}

function durableWrite(filePath, bytes, mode) {
  const fd = fs.openSync(filePath, 'wx', mode);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

function replaceIfUnchanged({ targetPath, expected, replacementBytes, operationId }) {
  const observed = captureSnapshot(targetPath);
  if (!sameSnapshot(observed, expected)) throw new MobileHealError('TARGET_CHANGED', 'Target changed after the proposal was created.');
  const mode = Number(fs.lstatSync(targetPath).mode & 0o777);
  const temporary = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.${operationId}.tmp`);
  durableWrite(temporary, replacementBytes, mode);
  try {
    const rechecked = captureSnapshot(targetPath);
    if (!sameSnapshot(rechecked, expected)) throw new MobileHealError('TARGET_CHANGED', 'Target changed during atomic replacement.');
    fs.renameSync(temporary, targetPath);
    const directoryFd = fs.openSync(path.dirname(targetPath), 'r');
    try { fs.fsyncSync(directoryFd); } finally { fs.closeSync(directoryFd); }
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
  return captureSnapshot(targetPath);
}

function secretValues(environment) {
  return Object.entries(environment ?? {})
    .filter(([key, value]) => /(secret|token|password|passwd|api[_-]?key|verification[_-]?code|test[_-]?email)/i.test(key)
      && typeof value === 'string' && value.length >= 4)
    .map(([, value]) => value)
    .sort((a, b) => b.length - a.length);
}

function redactText(value, secrets) {
  let output = String(value ?? '');
  for (const secret of secrets) output = output.split(secret).join('[REDACTED]');
  return output;
}

function redactValue(value, secrets) {
  if (typeof value === 'string') return redactText(value, secrets);
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, redactValue(child, secrets)]));
  }
  return value;
}

function jsonArtifact(artifacts, kind, value, secrets) {
  const safe = redactValue(value, secrets);
  return artifacts.write({
    kind,
    mediaType: JSON_MEDIA_TYPE,
    bytes: Buffer.from(`${canonicalJson(safe)}\n`, 'utf8')
  });
}

function textArtifact(artifacts, kind, value, mediaType, secrets) {
  return artifacts.write({ kind, mediaType, bytes: Buffer.from(redactText(value, secrets), 'utf8') });
}

function exactDiff(originalBytes, candidateBytes, targetPath) {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-heal-diff-'));
  try {
    const original = path.join(temporary, 'original.yaml');
    const candidate = path.join(temporary, 'candidate.yaml');
    fs.writeFileSync(original, originalBytes, { mode: 0o600 });
    fs.writeFileSync(candidate, candidateBytes, { mode: 0o600 });
    const result = spawnSync('git', ['diff', '--no-index', '--no-ext-diff', '--unified=3', '--', original, candidate], {
      encoding: 'utf8', shell: false, maxBuffer: 2 * 1024 * 1024
    });
    if (result.error || result.status !== 1 || !result.stdout) {
      throw new MobileHealError('CANDIDATE_DIFF_INVALID', 'Candidate does not contain one bounded source change.');
    }
    const header = `# mobile-heal-diff/v2 original=${sha256Hex(originalBytes)} candidate=${sha256Hex(candidateBytes)} target=${targetPath}\n`;
    return Buffer.from(header + result.stdout, 'utf8');
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

function close(store, status, reasonCodes) {
  store.append('run.closed', { status, reasonCodes });
}

function publicResult(store, target, status, extra = {}) {
  return {
    runId: store.runId,
    target,
    status,
    projectionPath: store.projectionPath,
    ...extra
  };
}

function failWithRun(store, code, message, cause) {
  try {
    const loaded = store.loadVerified();
    if (!loaded.state.closure || ['proposal-ready', 'applying'].includes(loaded.state.status)) {
      close(store, 'rejected', [code]);
    }
  } catch {
    // Preserve the original error when the stream itself is the problem.
  }
  throw new MobileHealError(code, message, {
    runId: store.runId,
    projectionPath: store.projectionPath,
    cause
  });
}

function loadHierarchy({ repoRoot, hierarchyPath, specPath, specHash }) {
  if (!hierarchyPath) return null;
  const allowedRoot = path.join(path.resolve(repoRoot), '.ai-runs', 'ui-discovery');
  const absolute = path.resolve(repoRoot, hierarchyPath);
  const relative = path.relative(allowedRoot, absolute);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Hierarchy evidence must live under .ai-runs/ui-discovery/.');
  }
  const stat = fs.lstatSync(absolute);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_HIERARCHY_BYTES) {
    throw new Error('Hierarchy evidence must be a regular JSON file no larger than 512 KiB.');
  }
  const bytes = fs.readFileSync(absolute);
  let parsed;
  try { parsed = JSON.parse(bytes.toString('utf8')); } catch (error) {
    throw new Error(`Hierarchy evidence is not valid JSON: ${error.message}`);
  }
  const verified = validateHierarchyArtifact(parsed, { specPath, specSha256: specHash });
  return { absolute, relative: posixRelative(repoRoot, absolute), bytes, parsed, verified, sha256: sha256Hex(bytes) };
}

function promptFor({ target, classification, originalSource, evidence, hierarchy, secrets }) {
  const hierarchyBody = redactText(JSON.stringify(hierarchy.parsed, null, 2), secrets).slice(0, 64 * 1024);
  const failureBody = redactText(evidence, secrets).slice(0, 32 * 1024);
  return `Repair classification: ${classification}\nTarget: ${target}\n\nFailure evidence:\n${failureBody}\n\nVerified hierarchy evidence:\n${hierarchyBody}\n\nOriginal complete flow:\n\`\`\`yaml\n${originalSource}\n\`\`\``;
}

async function defaultProvider({ prompt, env }) {
  const { extractCodeBlock, runBrain, selectBrain } = await import('../../lib/ai-client.mjs');
  const selected = selectBrain(env);
  if (selected.kind === 'agent') {
    return { handoff: true, provider: 'agent', model: 'in-session-agent' };
  }
  const result = await runBrain(prompt, { env, systemPrompt: HEAL_OUTPUT_CONTRACT });
  return {
    candidateSource: extractCodeBlock(result.text),
    provider: result.brain?.kind ?? 'unknown',
    model: result.brain?.model ?? 'unknown',
    usage: result.usage ?? null
  };
}

function normalizedCandidate(value) {
  const source = String(value ?? '').replace(/\r\n?/g, '\n');
  return source.endsWith('\n') ? source : `${source}\n`;
}

function temporaryCandidate(targetPath, runId, source) {
  const candidatePath = path.join(path.dirname(targetPath), `.${path.basename(targetPath)}.${runId}.candidate.yaml`);
  durableWrite(candidatePath, Buffer.from(source, 'utf8'), 0o600);
  return candidatePath;
}

function sourceContract(repoRoot, spec, specHash) {
  return {
    schema: 'mobile-heal-source-contract/v2',
    kind: 'markdown-spec',
    path: spec.relative,
    contentSha256: specHash,
    repoRootSha256: sha256Hex(Buffer.from(path.resolve(repoRoot), 'utf8'))
  };
}

async function finalizeCandidateProposal({
  store,
  artifacts,
  secrets,
  verifier,
  target,
  spec,
  originalSnapshot,
  originalSource,
  originalArtifact,
  specHash,
  hierarchy,
  hierarchyArtifact,
  classification,
  verificationCount,
  attemptId,
  provided
}) {
  if (typeof provided?.candidateSource !== 'string') {
    throw new MobileHealError('PROVIDER_OUTPUT_INVALID', 'Healer provider did not return a complete candidateSource.');
  }
  const candidateSource = normalizedCandidate(provided.candidateSource);
  const policy = verifyHealCandidate({
    originalSource: normalizedCandidate(originalSource),
    candidateSource,
    classification,
    hierarchy: hierarchy.verified
  });
  const candidateBytes = Buffer.from(candidateSource, 'utf8');
  const candidateArtifact = artifacts.write({ kind: 'candidate-source', mediaType: YAML_MEDIA_TYPE, bytes: candidateBytes });
  store.append('provider.attempt_completed', {
    attemptId,
    provider: String(provided?.provider ?? 'unknown').slice(0, 64),
    model: String(provided?.model ?? 'unknown').slice(0, 128),
    usage: redactValue(provided?.usage ?? null, secrets),
    candidateSha256: candidateArtifact.sha256,
    outputArtifact: candidateArtifact
  });

  const candidatePath = temporaryCandidate(target.absolute, store.runId, candidateSource);
  let candidateVerification;
  try {
    candidateVerification = await verifier.verifyCandidate({
      source: candidateSource,
      flowPath: candidatePath,
      expectedTargetPath: target.relative,
      specPath: spec.absolute,
      repeatCount: verificationCount
    });
  } finally {
    if (fs.existsSync(candidatePath)) fs.unlinkSync(candidatePath);
  }
  const verificationArtifact = jsonArtifact(artifacts, 'candidate-verification', candidateVerification, secrets);
  store.append('candidate.verified', {
    candidateSha256: candidateArtifact.sha256,
    passed: candidateVerification.passed === true,
    policy,
    reportArtifact: verificationArtifact
  });
  if (!candidateVerification.passed) {
    close(store, 'rejected', ['CANDIDATE_VERIFICATION_FAILED']);
    return publicResult(store, target.relative, 'rejected');
  }

  const current = captureSnapshot(target.absolute);
  if (!sameSnapshot(current, originalSnapshot)) {
    return failWithRun(store, 'TARGET_CHANGED', 'Target changed while the proposal was being verified.');
  }
  if (specSha256(readSpecFile(spec.absolute)) !== specHash) {
    return failWithRun(store, 'SOURCE_CONTRACT_CHANGED', 'Spec changed while the proposal was being verified.');
  }
  const diffBytes = exactDiff(originalSnapshot.bytes, candidateBytes, target.relative);
  const diffArtifact = artifacts.write({ kind: 'candidate-diff', mediaType: 'text/x-diff', bytes: diffBytes });
  const proposalId = randomUUID().toLowerCase();
  store.append('proposal.ready', {
    proposalId,
    classification,
    originalSha256: originalSnapshot.sha256,
    candidateSha256: candidateArtifact.sha256,
    sourceContractSha256: specHash,
    hierarchySha256: hierarchy.sha256,
    verificationCount,
    policy,
    originalArtifact,
    candidateArtifact,
    diffArtifact,
    hierarchyArtifact,
    verificationArtifact
  });
  close(store, 'proposal-ready', ['PASSED']);
  return publicResult(store, target.relative, 'proposal-ready', {
    diffPath: path.join(store.runDirectory, diffArtifact.path)
  });
}

export async function createMobileHealProposal({
  targetPath,
  specPath,
  hierarchyPath,
  repoRoot = REPO_ROOT,
  env = process.env,
  verification,
  provider = defaultProvider,
  classify = classifyMaestroFailure,
  verificationCount = DEFAULT_VERIFICATION_COUNT,
  runId,
  now
}) {
  const root = path.resolve(repoRoot);
  if (verificationCount !== DEFAULT_VERIFICATION_COUNT) {
    throw new Error(`Mobile healer verification count is fixed at ${DEFAULT_VERIFICATION_COUNT}.`);
  }
  const target = resolveRegularWithin(root, targetPath, 'flows', ['.yaml', '.yml']);
  const spec = resolveRegularWithin(root, specPath, 'specs', ['.md']);
  const originalSnapshot = captureSnapshot(target.absolute);
  const originalSource = originalSnapshot.bytes.toString('utf8').replace(/\r\n?/g, '\n');
  assertNoSecretLiterals(originalSource);
  const specContent = readSpecFile(spec.absolute);
  const specHash = specSha256(specContent);
  const store = createHealRunStore({ repoRoot: root, runId, create: true, now });
  const artifacts = createHealArtifactStore({ runDirectory: store.runDirectory });
  const secrets = secretValues(env);
  const verifier = verification ?? createMobileHealVerification({ env, repoRoot: root });

  try {
    const originalArtifact = artifacts.write({ kind: 'original-source', mediaType: YAML_MEDIA_TYPE, bytes: originalSnapshot.bytes });
    const contractArtifact = jsonArtifact(artifacts, 'source-contract', sourceContract(root, spec, specHash), secrets);
    store.append('run.started', { kind: 'mobile-maestro-heal', version: 2 });
    store.append('subject.bound', {
      targetPath: target.relative,
      specPath: spec.relative,
      verificationCount
    });
    store.append('original.archived', {
      sha256: originalSnapshot.sha256,
      fingerprint: {
        device: originalSnapshot.device,
        inode: originalSnapshot.inode,
        size: originalSnapshot.size,
        mtimeNs: originalSnapshot.mtimeNs
      },
      sourceArtifact: originalArtifact,
      sourceContractArtifact: contractArtifact,
      sourceContractSha256: specHash
    });

    const baseline = await verifier.verifyBaseline({
      source: originalSource,
      flowPath: target.absolute,
      expectedTargetPath: target.relative,
      specPath: spec.absolute
    });
    const baselineReport = jsonArtifact(artifacts, 'baseline-report', baseline.checks ?? [], secrets);
    const evidenceArtifact = textArtifact(artifacts, 'runtime-evidence', baseline.evidence ?? '', 'text/plain', secrets);
    store.append('baseline.completed', {
      passed: baseline.passed === true,
      stage: baseline.stage ?? 'unknown',
      originalSha256: originalSnapshot.sha256,
      reportArtifact: baselineReport,
      evidenceArtifact
    });
    if (baseline.passed) {
      close(store, 'already-green', ['PASSED']);
      return publicResult(store, target.relative, 'already-green');
    }

    const triage = classify({ ...baseline, evidence: redactText(baseline.evidence, secrets) });
    const triageArtifact = jsonArtifact(artifacts, 'triage-report', triage, secrets);
    store.append('triage.completed', {
      classification: triage.classification,
      repairable: triage.repairable === true,
      reasonCodes: triage.reasonCodes,
      reportArtifact: triageArtifact
    });
    if (!triage.repairable) {
      const status = triage.classification === 'runtime-environment' ? 'runtime-environment' : 'non-repairable';
      close(store, status, triage.reasonCodes);
      return publicResult(store, target.relative, status);
    }

    if (!hierarchyPath) {
      close(store, 'manual-evidence-required', ['HIERARCHY_EVIDENCE_REQUIRED']);
      return publicResult(store, target.relative, 'manual-evidence-required');
    }
    const hierarchy = loadHierarchy({ repoRoot: root, hierarchyPath, specPath: spec.relative, specHash });
    const hierarchyArtifact = artifacts.write({ kind: 'hierarchy-evidence', mediaType: JSON_MEDIA_TYPE, bytes: hierarchy.bytes });
    store.append('hierarchy.bound', {
      path: hierarchy.relative,
      sha256: hierarchy.sha256,
      sourceContractSha256: specHash,
      artifact: hierarchyArtifact
    });

    const prompt = promptFor({
      target: target.relative,
      classification: triage.classification,
      originalSource,
      evidence: baseline.evidence ?? '',
      hierarchy,
      secrets
    });
    const requestArtifact = textArtifact(artifacts, 'provider-request', prompt, 'text/plain', secrets);
    const attemptId = randomUUID().toLowerCase();
    store.append('provider.attempt_started', {
      attemptId,
      classification: triage.classification,
      requestSha256: sha256Hex(Buffer.from(prompt, 'utf8')),
      requestArtifact
    });
    const provided = await provider({
      prompt,
      env,
      targetPath: target.relative,
      classification: triage.classification,
      originalSource,
      hierarchy: hierarchy.parsed
    });
    if (provided?.handoff === true) {
      const candidatePath = path.join(store.runDirectory, 'agent-candidate.yaml');
      store.append('provider.handoff_ready', {
        attemptId,
        provider: 'agent',
        model: 'in-session-agent',
        requestArtifact,
        candidatePath: 'agent-candidate.yaml'
      });
      close(store, 'agent-action-required', ['AGENT_CANDIDATE_REQUIRED']);
      return publicResult(store, target.relative, 'agent-action-required', {
        handoffPath: path.join(store.runDirectory, requestArtifact.path),
        candidatePath
      });
    }
    return finalizeCandidateProposal({
      store,
      artifacts,
      secrets,
      verifier,
      target,
      spec,
      originalSnapshot,
      originalSource,
      originalArtifact,
      specHash,
      hierarchy,
      hierarchyArtifact,
      classification: triage.classification,
      verificationCount,
      attemptId,
      provided
    });
  } catch (error) {
    if (error instanceof MobileHealError && error.runId) throw error;
    return failWithRun(store, error.code ?? 'HEAL_PROPOSAL_FAILED', error.message, error);
  }
}

function verifyAllArtifacts(artifacts, events) {
  const unique = new Map();
  for (const event of events) {
    for (const reference of artifactReferences(event.payload)) unique.set(`${reference.kind}:${reference.sha256}`, reference);
  }
  for (const reference of unique.values()) artifacts.read(reference);
}

export async function submitMobileHealAgentCandidate({
  runId,
  repoRoot = REPO_ROOT,
  env = process.env,
  verification
}) {
  const root = path.resolve(repoRoot);
  const store = createHealRunStore({ repoRoot: root, runId, create: false });
  const loaded = store.loadVerified();
  const state = loaded.state;
  const artifacts = createHealArtifactStore({ runDirectory: store.runDirectory });
  verifyAllArtifacts(artifacts, loaded.events);
  if (state.status !== 'agent-action-required' || !state.providerHandoff
    || !state.subject || !state.original || !state.triage || !state.hierarchy) {
    throw new MobileHealError('AGENT_HANDOFF_NOT_READY', 'Run is not waiting for an in-session agent candidate.', {
      runId, projectionPath: store.projectionPath
    });
  }
  if (state.providerHandoff.candidatePath !== 'agent-candidate.yaml') {
    throw new MobileHealError('AGENT_HANDOFF_INVALID', 'Agent candidate path binding is invalid.', {
      runId, projectionPath: store.projectionPath
    });
  }
  const candidatePath = path.join(store.runDirectory, state.providerHandoff.candidatePath);
  if (!fs.existsSync(candidatePath)) {
    throw new MobileHealError('AGENT_CANDIDATE_MISSING', `Write the complete candidate to ${candidatePath} and submit again.`, {
      runId, projectionPath: store.projectionPath
    });
  }
  const candidateStat = fs.lstatSync(candidatePath);
  if (candidateStat.isSymbolicLink() || !candidateStat.isFile() || candidateStat.size > 128 * 1024) {
    throw new MobileHealError('AGENT_CANDIDATE_INVALID', 'Agent candidate must be a regular YAML file no larger than 128 KiB.', {
      runId, projectionPath: store.projectionPath
    });
  }

  const target = resolveRegularWithin(root, state.subject.targetPath, 'flows', ['.yaml', '.yml']);
  const spec = resolveRegularWithin(root, state.subject.specPath, 'specs', ['.md']);
  const originalBytes = artifacts.read(state.original.sourceArtifact);
  const originalSnapshot = captureSnapshot(target.absolute);
  if (originalSnapshot.sha256 !== state.original.sha256 || !originalSnapshot.bytes.equals(originalBytes)) {
    throw new MobileHealError('TARGET_CHANGED', 'Target changed while the agent handoff was pending.', {
      runId, projectionPath: store.projectionPath
    });
  }
  const contract = contractFromArtifact(artifacts, state);
  const specHash = specSha256(readSpecFile(spec.absolute));
  if (contract.path !== spec.relative || contract.contentSha256 !== specHash
    || contract.repoRootSha256 !== sha256Hex(Buffer.from(root, 'utf8'))) {
    throw new MobileHealError('SOURCE_CONTRACT_CHANGED', 'The bound spec changed while the agent handoff was pending.', {
      runId, projectionPath: store.projectionPath
    });
  }
  const hierarchyBytes = artifacts.read(state.hierarchy.artifact);
  if (sha256Hex(hierarchyBytes) !== state.hierarchy.sha256) {
    throw new MobileHealError('HIERARCHY_INVALID', 'Archived hierarchy evidence hash is invalid.', {
      runId, projectionPath: store.projectionPath
    });
  }
  let hierarchyJson;
  try { hierarchyJson = JSON.parse(hierarchyBytes.toString('utf8')); } catch (error) {
    throw new MobileHealError('HIERARCHY_INVALID', 'Archived hierarchy evidence is invalid JSON.', {
      runId, projectionPath: store.projectionPath, cause: error
    });
  }
  const hierarchy = {
    sha256: state.hierarchy.sha256,
    parsed: hierarchyJson,
    verified: validateHierarchyArtifact(hierarchyJson, { specPath: spec.relative, specSha256: specHash })
  };
  const verifier = verification ?? createMobileHealVerification({ env, repoRoot: root });
  const secrets = secretValues(env);
  try {
    return await finalizeCandidateProposal({
      store,
      artifacts,
      secrets,
      verifier,
      target,
      spec,
      originalSnapshot,
      originalSource: originalBytes.toString('utf8'),
      originalArtifact: state.original.sourceArtifact,
      specHash,
      hierarchy,
      hierarchyArtifact: state.hierarchy.artifact,
      classification: state.triage.classification,
      verificationCount: state.subject.verificationCount,
      attemptId: state.providerHandoff.attemptId,
      provided: {
        candidateSource: fs.readFileSync(candidatePath, 'utf8'),
        provider: 'agent',
        model: 'in-session-agent',
        usage: null
      }
    });
  } catch (error) {
    if (error instanceof MobileHealError && error.runId) throw error;
    return failWithRun(store, error.code ?? 'AGENT_CANDIDATE_REJECTED', error.message, error);
  }
}

function contractFromArtifact(artifacts, state) {
  const bytes = artifacts.read(state.original.sourceContractArtifact);
  let contract;
  try { contract = JSON.parse(bytes.toString('utf8')); } catch (error) {
    throw new MobileHealError('SOURCE_CONTRACT_INVALID', 'Archived source contract is invalid JSON.', { cause: error });
  }
  if (contract.schema !== 'mobile-heal-source-contract/v2' || contract.kind !== 'markdown-spec') {
    throw new MobileHealError('SOURCE_CONTRACT_INVALID', 'Archived source contract schema is unsupported.');
  }
  return contract;
}

async function verifyArchivedCandidate({ verifier, state, artifacts, target, spec, candidateBytes, hierarchy, verificationCount, runId }) {
  const originalBytes = artifacts.read(state.proposal.originalArtifact);
  const policy = verifyHealCandidate({
    originalSource: originalBytes.toString('utf8'),
    candidateSource: candidateBytes.toString('utf8'),
    classification: state.proposal.classification,
    hierarchy
  });
  const candidatePath = temporaryCandidate(target.absolute, `${runId}-apply`, candidateBytes.toString('utf8'));
  try {
    const result = await verifier.verifyCandidate({
      source: candidateBytes.toString('utf8'),
      flowPath: candidatePath,
      expectedTargetPath: target.relative,
      specPath: spec.absolute,
      repeatCount: verificationCount
    });
    return { ...result, policy };
  } finally {
    if (fs.existsSync(candidatePath)) fs.unlinkSync(candidatePath);
  }
}

export async function applyMobileHealProposal({
  runId,
  repoRoot = REPO_ROOT,
  env = process.env,
  verification
}) {
  const root = path.resolve(repoRoot);
  const store = createHealRunStore({ repoRoot: root, runId, create: false });
  let loaded = store.loadVerified();
  const artifacts = createHealArtifactStore({ runDirectory: store.runDirectory });
  verifyAllArtifacts(artifacts, loaded.events);
  const state = loaded.state;
  if (!state.subject || !state.original || !state.proposal) {
    throw new MobileHealError('PROPOSAL_NOT_READY', 'Run does not contain a verified healer proposal.', {
      runId, projectionPath: store.projectionPath
    });
  }
  const target = resolveRegularWithin(root, state.subject.targetPath, 'flows', ['.yaml', '.yml']);
  const spec = resolveRegularWithin(root, state.subject.specPath, 'specs', ['.md']);
  const candidateBytes = artifacts.read(state.proposal.candidateArtifact);
  const originalBytes = artifacts.read(state.proposal.originalArtifact);
  const diffBytes = artifacts.read(state.proposal.diffArtifact);
  if (sha256Hex(candidateBytes) !== state.proposal.candidateSha256
    || sha256Hex(originalBytes) !== state.proposal.originalSha256
    || !diffBytes.includes(Buffer.from(`original=${state.proposal.originalSha256}`))
    || !diffBytes.includes(Buffer.from(`candidate=${state.proposal.candidateSha256}`))) {
    throw new MobileHealError('PROPOSAL_INTEGRITY_FAILED', 'Proposal hashes or diff binding are invalid.', {
      runId, projectionPath: store.projectionPath
    });
  }
  const current = captureSnapshot(target.absolute);
  if (state.status === 'applied') {
    if (current.sha256 !== state.proposal.candidateSha256) {
      throw new MobileHealError('APPLIED_TARGET_DIVERGED', 'Applied proposal target no longer matches its archived candidate.', {
        runId, projectionPath: store.projectionPath
      });
    }
    return publicResult(store, target.relative, 'applied');
  }
  if (['rejected', 'manual-resolution-required'].includes(state.status)) {
    return publicResult(store, target.relative, state.status);
  }
  if (!['proposal-ready', 'applying'].includes(state.status)) {
    throw new MobileHealError('PROPOSAL_NOT_APPLICABLE', `Run status ${state.status} cannot be applied.`, {
      runId, projectionPath: store.projectionPath
    });
  }

  const contract = contractFromArtifact(artifacts, state);
  const currentSpecHash = specSha256(readSpecFile(spec.absolute));
  if (contract.path !== spec.relative || currentSpecHash !== contract.contentSha256
    || currentSpecHash !== state.proposal.sourceContractSha256
    || contract.repoRootSha256 !== sha256Hex(Buffer.from(root, 'utf8'))) {
    throw new MobileHealError('SOURCE_CONTRACT_CHANGED', 'The bound Markdown spec changed after proposal verification.', {
      runId, projectionPath: store.projectionPath
    });
  }
  const hierarchyBytes = artifacts.read(state.proposal.hierarchyArtifact);
  if (sha256Hex(hierarchyBytes) !== state.proposal.hierarchySha256
    || state.proposal.verificationCount !== DEFAULT_VERIFICATION_COUNT) {
    throw new MobileHealError('PROPOSAL_INTEGRITY_FAILED', 'Hierarchy or verification policy binding is invalid.', {
      runId, projectionPath: store.projectionPath
    });
  }
  let hierarchyJson;
  try { hierarchyJson = JSON.parse(hierarchyBytes.toString('utf8')); } catch (error) {
    throw new MobileHealError('HIERARCHY_INVALID', 'Archived hierarchy evidence is invalid JSON.', {
      runId, projectionPath: store.projectionPath, cause: error
    });
  }
  const hierarchy = validateHierarchyArtifact(hierarchyJson, {
    specPath: spec.relative,
    specSha256: currentSpecHash
  });
  const verifier = verification ?? createMobileHealVerification({ env, repoRoot: root });
  const secrets = secretValues(env);
  const verificationCount = state.proposal.verificationCount;
  let applyId = state.apply?.applyId;
  if (!applyId) {
    applyId = randomUUID().toLowerCase();
    store.append('apply.started', {
      applyId,
      proposalId: state.proposal.proposalId,
      originalSha256: state.proposal.originalSha256,
      candidateSha256: state.proposal.candidateSha256
    });
    loaded = store.loadVerified();
  }

  let observed = captureSnapshot(target.absolute);
  if (![state.proposal.originalSha256, state.proposal.candidateSha256].includes(observed.sha256)) {
    close(store, 'manual-resolution-required', ['TARGET_DIVERGED_DURING_APPLY']);
    return publicResult(store, target.relative, 'manual-resolution-required');
  }

  if (observed.sha256 === state.proposal.originalSha256) {
    const expected = observed;
    const preflight = await verifyArchivedCandidate({
      verifier,
      state,
      artifacts,
      target,
      spec,
      candidateBytes,
      hierarchy,
      verificationCount,
      runId
    });
    const preflightArtifact = jsonArtifact(artifacts, 'apply-preflight', preflight, secrets);
    store.append('apply.preflight_completed', {
      applyId,
      passed: preflight.passed === true,
      candidateSha256: state.proposal.candidateSha256,
      reportArtifact: preflightArtifact
    });
    if (!preflight.passed) {
      close(store, 'rejected', ['APPLY_PREFLIGHT_FAILED']);
      return publicResult(store, target.relative, 'rejected');
    }
    observed = replaceIfUnchanged({
      targetPath: target.absolute,
      expected,
      replacementBytes: candidateBytes,
      operationId: applyId
    });
    store.append('apply.target_replaced', {
      applyId,
      candidateSha256: observed.sha256,
      recovered: false
    });
  } else if (loaded.state.apply?.status !== 'target-replaced') {
    store.append('apply.target_replaced', {
      applyId,
      candidateSha256: observed.sha256,
      recovered: true
    });
  }

  const postGate = await verifier.runPostGate({
    source: candidateBytes.toString('utf8'),
    flowPath: target.absolute,
    expectedTargetPath: target.relative,
    specPath: spec.absolute,
    repeatCount: verificationCount
  });
  const postGateArtifact = jsonArtifact(artifacts, 'post-apply-gate', postGate, secrets);
  store.append('apply.post_gate_completed', {
    applyId,
    passed: postGate.passed === true,
    candidateSha256: state.proposal.candidateSha256,
    reportArtifact: postGateArtifact
  });
  if (postGate.passed) {
    close(store, 'applied', ['PASSED']);
    return publicResult(store, target.relative, 'applied');
  }

  const candidateSnapshot = captureSnapshot(target.absolute);
  if (candidateSnapshot.sha256 !== state.proposal.candidateSha256) {
    close(store, 'manual-resolution-required', ['TARGET_CHANGED_BEFORE_ROLLBACK']);
    return publicResult(store, target.relative, 'manual-resolution-required');
  }
  const rolledBack = replaceIfUnchanged({
    targetPath: target.absolute,
    expected: candidateSnapshot,
    replacementBytes: originalBytes,
    operationId: `${applyId}-rollback`
  });
  store.append('apply.rolled_back', {
    applyId,
    restoredSha256: rolledBack.sha256,
    failedGateArtifact: postGateArtifact
  });
  close(store, 'rejected', ['POST_APPLY_GATE_FAILED']);
  return publicResult(store, target.relative, 'rejected');
}
