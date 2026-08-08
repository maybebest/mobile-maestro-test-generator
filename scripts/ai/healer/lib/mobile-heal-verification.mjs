import fs from 'node:fs';
import path from 'node:path';

import { REPO_ROOT } from '../../../lib/env.mjs';
import { freshInstall, isBooted, resolveApkForAppId, runsDir, serialOf } from '../../../device/device-lib.mjs';
import { runMaestroFlow } from '../../../device/run-flow.mjs';
import { verifyPhysicalMaestroGateResult } from '../../generated-flow-gate.mjs';
import { reviewFlow } from '../../review-generated-flow.mjs';
import { lintMaestroFlow, parseMaestroFlow } from '../../lib/maestro-yaml.mjs';

const MAX_EVIDENCE_BYTES = 64 * 1024;
const EVIDENCE_EXTENSIONS = new Set(['.log', '.txt', '.xml', '.json', '.yaml', '.yml']);

function boundedRead(filePath, remaining) {
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size === 0 || remaining <= 0) return '';
  const fd = fs.openSync(filePath, 'r');
  try {
    const bytes = Buffer.alloc(Math.min(stat.size, remaining));
    const count = fs.readSync(fd, bytes, 0, bytes.length, 0);
    return bytes.subarray(0, count).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function evidenceFiles(root) {
  if (!fs.existsSync(root)) return [];
  const files = [];
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) visit(absolute);
      else if (entry.isFile() && EVIDENCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) files.push(absolute);
    }
  };
  visit(root);
  return files.sort();
}

export function collectMaestroFailureEvidence({ reportXml = '', debugDirectory }) {
  let output = String(reportXml ?? '').slice(0, MAX_EVIDENCE_BYTES);
  for (const filePath of evidenceFiles(debugDirectory)) {
    const remaining = MAX_EVIDENCE_BYTES - Buffer.byteLength(output, 'utf8');
    if (remaining <= 0) break;
    const content = boundedRead(filePath, remaining);
    if (content) output += `\n--- ${path.basename(filePath)} ---\n${content}`;
  }
  return output.slice(0, MAX_EVIDENCE_BYTES);
}

export function classifyMaestroFailure(result) {
  if (result.passed) return { classification: 'passed', repairable: false, reasonCodes: ['PASSED'] };
  if (result.stage === 'static') {
    return { classification: 'static-policy', repairable: false, reasonCodes: ['BASELINE_STATIC_POLICY_FAILED'] };
  }
  if (result.stage === 'runtime-environment') {
    return { classification: 'runtime-environment', repairable: false, reasonCodes: ['RUNTIME_ENVIRONMENT_FAILED'] };
  }
  const evidence = String(result.evidence ?? '');
  if (/unauthori[sz]ed|forbidden|authentication failed|invalid credentials|verification code (rejected|invalid|expired)|network (error|unavailable)|connection (refused|reset)|dns|socket|http\s*[45]\d\d/i.test(evidence)) {
    return { classification: 'auth-network-data', repairable: false, reasonCodes: ['AUTH_NETWORK_OR_DATA_FAILURE'] };
  }
  if (/element[^\n]{0,100}(not found|not visible)|no matching element|failed to find|could not find|view not found|unable to find/i.test(evidence)) {
    return { classification: 'selector-drift', repairable: true, reasonCodes: ['SELECTOR_DRIFT'] };
  }
  if (/timed?\s*out|timeout|wait[^\n]{0,80}(expired|failed)/i.test(evidence)) {
    return { classification: 'synchronization', repairable: true, reasonCodes: ['SYNCHRONIZATION_FAILURE'] };
  }
  return { classification: 'unclassified', repairable: false, reasonCodes: ['UNCLASSIFIED_RUNTIME_FAILURE'] };
}

function staticVerification({ source, flowPath, specPath, expectedTargetPath }) {
  const lint = lintMaestroFlow(source, { flowPath });
  const review = reviewFlow({
    specPath,
    flowPath,
    expectedTargetPath,
    enforcePhysicalTarget: expectedTargetPath === undefined
  });
  const reviewErrors = review.filter((issue) => issue.severity === 'error');
  return {
    passed: lint.issues.length === 0 && reviewErrors.length === 0,
    lintIssues: lint.issues,
    reviewIssues: review
  };
}

function flowAppId(source) {
  try { return parseMaestroFlow(source).config?.appId; } catch { return undefined; }
}

export function createMobileHealVerification({
  env,
  repoRoot = REPO_ROOT,
  booted = isBooted,
  install = freshInstall,
  execute = runMaestroFlow
}) {
  async function verify({ source, flowPath, specPath, expectedTargetPath, repeatCount, label }) {
    const staticResult = staticVerification({ source, flowPath, specPath, expectedTargetPath });
    if (!staticResult.passed) {
      return {
        passed: false,
        stage: 'static',
        checks: [{ kind: 'static', passed: false, report: staticResult }],
        evidence: JSON.stringify(staticResult)
      };
    }
    if (!booted(env, serialOf(env))) {
      return {
        passed: false,
        stage: 'runtime-environment',
        checks: [{ kind: 'runtime', passed: false, report: { reason: 'emulator-not-booted' } }],
        evidence: `Emulator ${serialOf(env)} is not booted.`
      };
    }

    const checks = [{ kind: 'static', passed: true, report: staticResult }];
    for (let index = 1; index <= repeatCount; index += 1) {
      const runDirectory = path.join(runsDir(), `heal-${label}-${Date.now()}-${index}`);
      fs.mkdirSync(runDirectory, { recursive: true });
      if (String(env.GATE_FRESH_INSTALL ?? 'true').toLowerCase() !== 'false') {
        try {
          install(env, resolveApkForAppId(env, flowAppId(source)));
        } catch (error) {
          return {
            passed: false,
            stage: 'runtime-environment',
            checks: [...checks, { kind: 'runtime', verificationIndex: index, passed: false, report: { reason: 'install-failed' } }],
            evidence: `Fresh APK install failed: ${error.message}`
          };
        }
      }
      const reportPath = path.join(runDirectory, 'report.xml');
      let execution;
      try {
        execution = execute(env, path.resolve(flowPath), { reportPath, runDir: runDirectory });
      } catch (error) {
        return {
          passed: false,
          stage: 'runtime-environment',
          checks: [...checks, { kind: 'runtime', verificationIndex: index, passed: false, report: { reason: 'maestro-spawn-failed' } }],
          evidence: `Maestro execution failed: ${error.message}`
        };
      }
      const reportXml = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : '';
      const gateResult = verifyPhysicalMaestroGateResult(execution.status, reportXml, flowPath, { repoRoot });
      const evidence = collectMaestroFailureEvidence({ reportXml, debugDirectory: execution.debugDir });
      checks.push({
        kind: 'runtime',
        verificationIndex: index,
        passed: gateResult.ok,
        report: { gateResult, verdict: gateResult.junit, maestroExitCode: execution.status }
      });
      if (!gateResult.ok) return { passed: false, stage: 'runtime-test', checks, evidence };
    }
    return { passed: true, stage: 'accepted', checks, evidence: '' };
  }

  return {
    verifyBaseline(context) {
      return verify({ ...context, repeatCount: 1, label: 'baseline' });
    },
    verifyCandidate(context) {
      return verify({ ...context, repeatCount: context.repeatCount ?? 2, label: 'candidate' });
    },
    runPostGate(context) {
      return verify({ ...context, repeatCount: context.repeatCount ?? 2, label: 'post-gate' });
    }
  };
}
