// Hermetic unit tests for the load-bearing pure logic. No emulator / Maestro / network.
// Run: npm run ai:test:self

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { parseDotEnv } from '../../lib/env.mjs';
import { runInherit } from '../../lib/proc.mjs';
import {
  inspectSelectorPolicyExceptions,
  isPlausibleMaestroYaml,
  lintMaestroFlow,
  parseMaestroFlow
} from '../lib/maestro-yaml.mjs';
import { buildSelectorCandidates, shortResourceId, isStableTestId } from '../lib/selector-policy.mjs';
import { extractCodeBlock } from '../lib/ai-client.mjs';
import { parseFlowSpec, parseSpecHeader, specSha256 } from '../lib/spec-parser.mjs';
import { selectBrain } from '../lib/ai-client.mjs';
import { verifyMaestroGateResult, verifyMaestroJUnitReport } from '../generated-flow-gate.mjs';

const GOOD_FLOW = `appId: com.darkgfe
tags:
  - generated
  - smoke
---
# spec: specs/app-smoke.md version:1.0.0 sha256:${'0'.repeat(64)}
- launchApp:
    clearState: true
- assertVisible:
    text: "Are You 18 Years or Older?"
`;

test('parseDotEnv handles quotes, exports, and inline comments', () => {
  const parsed = parseDotEnv([
    'export A=1',
    'B="two words" # trailing',
    'C=a#b',
    '# comment line',
    'D='
  ].join('\n'));
  assert.equal(parsed.A, '1');
  assert.equal(parsed.B, 'two words');
  assert.equal(parsed.C, 'a');
  assert.equal(parsed.D, '');
});

test('isPlausibleMaestroYaml accepts a real flow and rejects prose/truncation', () => {
  assert.equal(isPlausibleMaestroYaml(GOOD_FLOW), true);
  assert.equal(isPlausibleMaestroYaml('I cannot help with that.'), false);
  assert.equal(isPlausibleMaestroYaml('appId: x'), false); // no command sequence
});

test('parseMaestroFlow splits config + commands', () => {
  const { config, commands } = parseMaestroFlow(GOOD_FLOW);
  assert.equal(config.appId, 'com.darkgfe');
  assert.deepEqual(config.tags, ['generated', 'smoke']);
  assert.equal(commands.length, 2);
});

test('lintMaestroFlow flags forbidden point selectors and unknown commands', () => {
  const flow = `appId: c\n---\n- frobnicate\n- tapOn:\n    point: "1,2"\n`;
  const { issues } = lintMaestroFlow(flow);
  assert.ok(issues.some((i) => /Unknown Maestro command/.test(i)));
  assert.ok(issues.some((i) => /forbidden `point`/i.test(i)));
});

test('lintMaestroFlow allows a forbidden selector with a selector-policy:exception comment', () => {
  const flow = `appId: c\n---\n# selector-policy:exception icon has no accessibility label\n- tapOn:\n    point: "1,2"\n`;
  const { issues } = lintMaestroFlow(flow);
  assert.equal(issues.some((i) => /forbidden `point`/i.test(i)), false);
});

test('lintMaestroFlow binds selector-policy exceptions to the immediately following command', () => {
  const borrowedException = `appId: c
---
# selector-policy:exception semantic control has its own documented fallback
- tapOn:
    text: "Continue"
- tapOn:
    point: "1,2"
`;
  const nestedException = `appId: c
---
- runFlow:
    when:
      visible: "Continue"
    commands:
      # selector-policy:exception nested icon has no accessibility label
      - tapOn:
          point: "1,2"
`;
  const reasonlessException = `appId: c
---
# selector-policy:exception
- tapOn:
    point: "1,2"
`;
  const sameIndentInlineException = `appId: c
---
# explanatory comment remains part of the contiguous command comment block
# selector-policy:exception icon-only inline control
- tapOn: { point: "1,2" }
`;
  const wrongIndentInlineException = `appId: c
---
  # selector-policy:exception wrong indentation cannot bind the root command
- tapOn: { point: "1,2" }
`;
  const blankSeparatedInlineException = `appId: c
---
# selector-policy:exception a blank line breaks the binding

- tapOn: { point: "1,2" }
`;
  const reasonlessInlineException = `appId: c
---
# selector-policy:exception
- tapOn: { childOf: { text: "Card" } }
`;
  const nearestReasonlessException = `appId: c
---
# selector-policy:exception an older marker cannot override the nearest policy marker
# selector-policy:exception
- tapOn: { point: "1,2" }
`;

  assert.equal(
    lintMaestroFlow(borrowedException).issues.some((issue) => /forbidden `point`/i.test(issue)),
    true
  );
  assert.equal(
    lintMaestroFlow(nestedException).issues.some((issue) => /forbidden `point`/i.test(issue)),
    false
  );
  assert.equal(
    lintMaestroFlow(reasonlessException).issues.some((issue) => /forbidden `point`/i.test(issue)),
    true
  );
  assert.equal(
    lintMaestroFlow(sameIndentInlineException).issues.some((issue) => /forbidden `point`/i.test(issue)),
    false
  );
  for (const source of [wrongIndentInlineException, blankSeparatedInlineException]) {
    assert.equal(
      lintMaestroFlow(source).issues.some((issue) => /forbidden `point`/i.test(issue)),
      true
    );
  }
  assert.equal(
    lintMaestroFlow(reasonlessInlineException).issues.some((issue) => /forbidden `childOf`/i.test(issue)),
    true
  );
  assert.equal(
    lintMaestroFlow(nearestReasonlessException).issues.some((issue) => /forbidden `point`/i.test(issue)),
    true
  );
});

test('all 18 maintained PsychicBook flows preserve valid selector exception bindings', () => {
  const collect = (directory) => readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      // Other test files create short-lived hidden fixtures under flows/ so their
      // physical paths exercise repository-bound resolution. They are not maintained
      // suite members and can disappear while node:test files run concurrently.
      return entry.name.startsWith('.') || entry.name === 'pr-2026-07-07' ? [] : collect(file);
    }
    if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) return [];
    const source = readFileSync(file, 'utf8');
    return /^appId: net\.psychicbook\.app$/m.test(source) ? [{ file, source }] : [];
  });
  const maintained = collect('flows');

  assert.equal(maintained.length, 18);
  for (const { file, source } of maintained) {
    assert.deepEqual(inspectSelectorPolicyExceptions(source).issues, [], file);
  }
});

test('selector policy prefers stable id, rejects hashes, derives short id', () => {
  assert.equal(shortResourceId('com.darkgfe:id/login_button'), 'login_button');
  assert.equal(isStableTestId('login_button'), true);
  assert.equal(isStableTestId('a1b2c3d4e5f6a7b8'), false); // hex-like
  const cands = buildSelectorCandidates({ resourceId: 'com.app:id/submit_btn', text: 'Submit', accessibilityText: null });
  assert.equal(cands[0].type, 'id');
  assert.equal(cands[0].maestro, 'id: "submit_btn"');
});

test('extractCodeBlock pulls one yaml fence and throws on prose/unclosed', () => {
  const resp = 'Sure:\n\n```yaml\n' + GOOD_FLOW + '```\n';
  assert.ok(extractCodeBlock(resp).startsWith('appId: com.darkgfe'));
  assert.throws(() => extractCodeBlock('no fences here'));
  assert.throws(() => extractCodeBlock('```yaml\nappId: x\n')); // never closes
});

test('spec header parsing matches the YAML comment form', () => {
  const header = parseSpecHeader('# spec: specs/x.md version:2.0.0 sha256:' + 'a'.repeat(64));
  assert.equal(header.specPath, 'specs/x.md');
  assert.equal(header.specVersion, '2.0.0');
  assert.equal(header.sha256.length, 64);
  assert.equal(typeof specSha256('# Flow: X\n## Flow Steps\n| Step |\n'), 'string');
});

test('behavioral spec hash changes for app, precondition, network, and generated requirements', () => {
  const base = `# Flow: Hash fixture\n## Metadata\n| Field | Value |\n| --- | --- |\n| Flow ID | H-1 |\n| Spec Version | 1.0.0 |\n| App Id | com.example.one |\n## Preconditions\n- signed out\n## Network\n- POST /one\n## Generated Test Requirements\n- End with Done\n`;
  for (const changed of [
    base.replace('com.example.one', 'com.example.two'),
    base.replace('signed out', 'signed in'),
    base.replace('POST /one', 'POST /two'),
    base.replace('End with Done', 'End with Complete')
  ]) {
    assert.notEqual(specSha256(changed), specSha256(base));
  }
});

test('behavioral spec hash changes when Initial Screen changes', () => {
  const landing = `# Flow: Initial screen hash fixture\n## Metadata\n| Field | Value |\n| --- | --- |\n| Flow ID | H-2 |\n| Spec Version | 1.0.0 |\n| Initial Screen | landing |\n`;
  const chats = landing.replace('Initial Screen | landing', 'Initial Screen | chats');
  assert.notEqual(specSha256(landing), specSha256(chats));
});

test('maestroEnvArgs injects unique RUN_ID/RUN_NUM and forwards test vars', async () => {
  const { maestroEnvArgs } = await import('../../device/run-flow.mjs');
  const args = maestroEnvArgs({ TEST_EMAIL: 'a@b.com', MAESTRO_FORWARD: 'TEST_EMAIL' }, { runId: 'X', runNum: '4151234567' });
  assert.deepEqual(args, ['-e', 'RUN_ID=X', '-e', 'RUN_NUM=4151234567', '-e', 'TEST_EMAIL=a@b.com']);
  // unset forwarded vars are skipped; RUN_ID/RUN_NUM are always present
  assert.deepEqual(maestroEnvArgs({}, { runId: 'Y', runNum: '1' }), ['-e', 'RUN_ID=Y', '-e', 'RUN_NUM=1']);
});

test('selectorTextWarnings flags regex-metachar and newline text matchers', async () => {
  const { selectorTextWarnings } = await import('../lib/maestro-yaml.mjs');
  // the real bug: a literal "?" in an assertion text is a regex quantifier
  assert.equal(selectorTextWarnings('- assertVisible:\n    text: "this year? ok"').length, 1);
  // intentional regex and variables are not flagged
  assert.equal(selectorTextWarnings('- assertVisible:\n    text: ".*this year? ok.*"').length, 0);
  assert.equal(selectorTextWarnings('- extendedWaitUntil:\n    visible:\n      text: "(Chats|Start free chat)"').length, 0);
  assert.equal(selectorTextWarnings('- inputText: "${TEST_EMAIL}"\n- tapOn:\n    text: "${X}"').length, 0);
  // plain labels are fine
  assert.equal(selectorTextWarnings('- tapOn:\n    text: "Continue"').length, 0);
  // embedded newline warns
  assert.equal(selectorTextWarnings('- assertVisible:\n    text: "Select from\\nthe Best"').length, 1);
});

test('selectBrain supports the in-session agent brain and auto-selection order', () => {
  // agent must be explicitly forced (never auto-selected).
  assert.equal(selectBrain({ AI_BRAIN: 'agent' }, { hasBinary: () => false }).kind, 'agent');
  assert.equal(selectBrain({ AI_BRAIN: 'auto' }, { hasBinary: () => false }).kind, 'none');
  assert.equal(selectBrain({ ANTHROPIC_API_KEY: 'x' }, { hasBinary: () => false }).kind, 'anthropic');
  assert.throws(() => selectBrain({ AI_BRAIN: 'bogus' }, { hasBinary: () => false }));
});

test('verifyMaestroJUnitReport is fail-closed', () => {
  const pass = '<testsuites><testsuite tests="1"><testcase name="a"></testcase></testsuite></testsuites>';
  const failXml = '<testsuites><testsuite><testcase name="a"><failure>boom</failure></testcase></testsuite></testsuites>';
  const skipXml = '<testsuites><testsuite><testcase name="a"><skipped/></testcase></testsuite></testsuites>';
  assert.equal(verifyMaestroJUnitReport(pass).ok, true);
  assert.equal(verifyMaestroJUnitReport(failXml).ok, false);
  assert.equal(verifyMaestroJUnitReport(skipXml).ok, false);
  assert.equal(verifyMaestroJUnitReport('').ok, false);
  assert.equal(verifyMaestroJUnitReport('<testsuites></testsuites>').ok, false);
});

test('Maestro gate requires both a zero process exit and a passing JUnit report', () => {
  const passingXml = '<testsuites><testsuite tests="1"><testcase name="a"></testcase></testsuite></testsuites>';
  assert.equal(verifyMaestroGateResult(0, passingXml).ok, true);
  const nonzero = verifyMaestroGateResult(7, passingXml);
  assert.equal(nonzero.ok, false);
  assert.equal(nonzero.maestroExitCode, 7);
  assert.equal(nonzero.junit.ok, true);

  const wrongTarget = verifyMaestroGateResult(0,
    '<testsuite tests="1"><testcase name="a" file="flows/regression/other.yaml" status="SUCCESS"/></testsuite>',
    { targetName: 'expected.yaml' });
  assert.equal(wrongTarget.ok, false);
  assert.match(wrongTarget.junit.reason, /did not match target name/i);
});

test('runInherit maps signal termination to a nonzero process failure', () => {
  const result = runInherit(process.execPath, ['-e', 'process.kill(process.pid, "SIGTERM")'], { env: process.env });
  assert.notEqual(result.status, 0);
  assert.equal(result.ok, false);
});

test('booking control retries the Book Now transition once with modal recovery', () => {
  const controlFlow = readFileSync(new URL('../../../flows/regression/pb-book-session.yaml', import.meta.url), 'utf8');
  const { commands } = parseMaestroFlow(controlFlow);
  const bookingRetries = commands.filter(({ retry }) =>
    retry?.commands?.some(({ tapOn }) => tapOn?.text === 'Book Now'));

  assert.equal(bookingRetries.length, 1, 'booking control must contain exactly one Book Now retry');
  const [bookingRetry] = bookingRetries;
  assert.equal(bookingRetry.retry.maxRetries, 1);
  assert.equal(bookingRetry.retry.commands.length, 3);

  const [dismissModal, tapBookNow, waitForBooking] = bookingRetry.retry.commands;
  assert.equal(dismissModal.runFlow.when.visible.text, '.*something went wrong.*');
  assert.equal(dismissModal.runFlow.commands[0].tapOn.text, 'OK');
  assert.equal(tapBookNow.tapOn.text, 'Book Now');
  assert.equal(waitForBooking.extendedWaitUntil.visible.text, '.*Book session.*');
  assert.equal(waitForBooking.extendedWaitUntil.timeout, 8000);

  const addBalanceIndex = commands.findIndex(({ runScript }) => runScript === '../_scripts/add-balance.js');
  const assignChatIndex = commands.findIndex(({ runScript }) => runScript === '../_scripts/assign-chat.js');
  const bookingRetryIndex = commands.indexOf(bookingRetry);

  assert.ok(addBalanceIndex >= 0, 'booking control must top up balance');
  assert.equal(assignChatIndex, addBalanceIndex + 1, 'assign-chat must immediately follow add-balance');
  assert.ok(bookingRetryIndex > assignChatIndex, 'Book Now retry must follow both setup fixtures');
  assert.equal(commands[bookingRetryIndex + 1]?.tapOn?.text, '.*Book session.*',
    'Book Now retry must immediately precede the Book session action');

  assert.match(commands.at(-1).assertVisible.text, /Session with/);
});

test('booking specs preserve the global retry ceiling and final AC-006 contract', () => {
  const controlSpec = parseFlowSpec(readFileSync(
    new URL('../../../specs/pb-book-session.md', import.meta.url), 'utf8'));
  const evaluationSpec = parseFlowSpec(readFileSync(
    new URL('../../../specs/pb-book-session-framework-eval.md', import.meta.url), 'utf8'));

  assert.equal(controlSpec.stability.allowedRetries, '3');
  assert.equal(evaluationSpec.stability.allowedRetries, '3');
  assert.match(controlSpec.sections['Stability Requirements'], /Book Now[\s\S]*maxRetries: 1/);
  assert.match(evaluationSpec.sections['Stability Requirements'], /Book Now[\s\S]*maxRetries: 1/);
  assert.match(controlSpec.sections['Generated Test Requirements'],
    /End with exactly one final `assertVisible` tied to AC-006 and matching .*Session with/);

  for (const spec of [controlSpec, evaluationSpec]) {
    const [dataCase] = spec.dataCasesJson.value;
    const automation = dataCase.automation;
    assert.equal(automation.requiredCommands[0].value, '../_scripts/require-test-phone.js');
    assert.equal(automation.requiredCommands.some((entry) => entry.value === '../_scripts/add-balance.js'), true);
    assert.equal(automation.requiredCommands.some((entry) => entry.value === '../_scripts/assign-chat.js'), true);
    assert.equal(automation.requiredCommands.some((entry) => entry.command === 'retry' && entry.maxRetries === 1), true);
    assert.deepEqual(automation.finalAssertion.command, 'assertVisible');
    assert.match(automation.finalAssertion.text, /Session with/);
  }

  const evaluationCommands = evaluationSpec.dataCasesJson.value[0].automation.requiredCommands;
  assert.equal(evaluationCommands.some((entry) => entry.command === 'inputText' && entry.value === '${TEST_LOGIN_CODE}'), true);
  assert.equal(evaluationCommands.some((entry) => entry.command === 'assertVisible' && entry.text === 'Type your message here…'), true);
  assert.equal(evaluationCommands.filter((entry) => entry.command === 'runFlow' && entry.text === 'Chats').length, 2);
  assert.equal(evaluationCommands.some((entry) =>
    entry.command === 'waitForAnimationToEnd' && entry.timeout === 6000), true);
  assert.equal(evaluationCommands.some((entry) =>
    entry.command === 'extendedWaitUntil' && entry.text === '.*Book session.*'
      && entry.timeout === 8000 && entry.within?.join('>') === 'retry'), true);
});
