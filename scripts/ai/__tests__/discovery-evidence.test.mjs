import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { REPO_ROOT } from '../../lib/env.mjs';
import {
  buildTask,
  findLatestUiArtifact,
  readValidatedUiArtifact,
  reviewedRepositoryEvidence
} from '../create-generation-task.mjs';
import {
  assessDiscoveryEvidence,
  assertArtifactIdentity,
  filterDiscoveryElements,
  inferObservedScreen
} from '../lib/discovery-evidence.mjs';
import { parseFlowSpec, specSha256 } from '../lib/spec-parser.mjs';
import { createDiscoveryElement } from '../lib/selector-policy.mjs';
import { collectElements } from '../lib/hierarchy-runner.mjs';
import { discover, parseForegroundAppId } from '../ui-discover.mjs';

function element({
  text = null,
  accessibilityText = null,
  resourceId = null,
  packageName = null,
  className = 'android.view.View',
  androidContentDescendant = true,
  candidateSelectors
} = {}) {
  return {
    text,
    accessibilityText,
    resourceId,
    packageName,
    class: className,
    androidContentDescendant,
    candidateSelectors: candidateSelectors ?? [{ maestro: `text: ${JSON.stringify(text ?? accessibilityText ?? 'label')}` }]
  };
}

function createSpec(directory, launchState = 'fresh', initialScreen = undefined) {
  const specPath = path.join(directory, 'flow.md');
  const initialScreenRow = initialScreen === undefined ? '' : `| Initial Screen | ${initialScreen} |\n`;
  writeFileSync(specPath, `# Flow: Discovery test

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-DISCOVERY-001 |
| Spec Version | 1.0.0 |
| Launch State | ${launchState} |
${initialScreenRow}

## Acceptance Criteria
- AC-001: content is visible.
`);
  return specPath;
}

function legacyBehavioralSpecSha256(content) {
  const parsed = parseFlowSpec(content);
  const metadataFields = [
    'Flow ID', 'Spec Version', 'Priority', 'Test Type', 'Platform', 'Launch State', 'Target Flow File', 'Tags'
  ];
  const sections = [
    'Stability Requirements', 'Variants', 'Includes', 'Business Rules', 'Data Cases',
    'Data Cases as JSON', 'Test Data', 'Flow Steps', 'Negative Cases', 'Acceptance Criteria', 'Selector Hints'
  ];
  const lines = [`# Flow: ${parsed.title}`, '## Metadata'];
  for (const field of metadataFields) {
    lines.push(`${field}: ${parsed.metadata[field] ?? ''}`);
  }
  for (const section of sections) {
    lines.push(`## ${section}`);
    lines.push((parsed.sections[section] ?? '').trim());
  }
  const behavioralContent = `${lines.join('\n').replace(/\r\n/g, '\n').trim()}\n`;
  return createHash('sha256').update(behavioralContent).digest('hex');
}

function fakeDiscoveryDependencies(calls, overrides = {}) {
  return {
    now: () => 100,
    checkBooted: () => { calls.push('boot'); return true; },
    clearTargetApp: () => { calls.push('clear'); return { ok: true, stdout: 'Success' }; },
    launchTargetApp: () => { calls.push('launch'); return { ok: true, stdout: 'Starting: Intent' }; },
    getForegroundAppId: () => { calls.push('foreground'); return 'net.psychicbook.app'; },
    resolveTargetAppId: () => 'net.psychicbook.app',
    resolveTargetApk: () => '/fixture/app.apk',
    hashApk: () => 'b'.repeat(64),
    captureHierarchy: () => { calls.push('hierarchy'); return [element({ accessibilityText: 'Chats' })]; },
    extractElements: (tree) => tree,
    wait: async () => { calls.push('wait'); },
    maxForegroundAttempts: 2,
    maxDiscoveryAttempts: 2,
    ...overrides
  };
}

function artifactForSpec(specPath, overrides = {}) {
  return {
    specPath: path.relative(REPO_ROOT, path.resolve(specPath)),
    specSha256: specSha256(readFileSync(specPath, 'utf8')),
    appId: 'net.psychicbook.app',
    apkSha256: 'b'.repeat(64),
    deviceSerial: 'emulator-test',
    source: 'maestro-hierarchy',
    capturedAt: '2026-08-07T00:00:00.000Z',
    observedScreen: 'chats',
    attempts: 1,
    durationMs: 25,
    appOwnedElementCount: 1,
    elementCount: 1,
    elements: [element({ accessibilityText: 'Chats' })],
    ...overrides
  };
}

test('filterDiscoveryElements rejects Android content, notifications, and selector-less nodes', () => {
  const result = filterDiscoveryElements([
    element({ resourceId: 'android:id/content', text: 'Select from the Best Advisors' }),
    element({ accessibilityText: 'Android System: Screen is locked' }),
    element({ accessibilityText: 'Serial console enabled' }),
    element({ resourceId: 'com.android.systemui:id/status_bar', text: '12:34' }),
    element({ text: 'Chats', candidateSelectors: [] }),
    element({ text: 'Chats' })
  ]);

  assert.equal(result.elements.length, 1);
  assert.equal(result.elements[0].text, 'Chats');
  assert.equal(result.rejectedElements.length, 5);
});

test('inferObservedScreen recognizes stable app anchors from text and accessibility labels', () => {
  assert.equal(inferObservedScreen([element({ text: 'Select from the Best Advisors' })]), 'landing');
  assert.equal(inferObservedScreen([element({ accessibilityText: 'Enter your phone number' })]), 'phone-login');
  assert.equal(inferObservedScreen([element({ text: 'Verify your phone number' })]), 'otp');
  assert.equal(inferObservedScreen([element({ accessibilityText: 'Chats' })]), 'chats');
  assert.equal(inferObservedScreen([element({ text: 'Type your message here…' })]), 'chat');
  assert.equal(inferObservedScreen([element({ accessibilityText: 'Book session' })]), 'booking');
  assert.equal(inferObservedScreen([element({ text: 'My Sessions' })]), 'sessions');
  assert.equal(inferObservedScreen([element({ text: 'Something entirely different' })]), 'unknown');
});

test('assessDiscoveryEvidence fails closed when no app-owned evidence remains', () => {
  assert.throws(() => assessDiscoveryEvidence([]), /EVIDENCE_GAP:/);
  assert.throws(
    () => assessDiscoveryEvidence([element({ resourceId: 'com.android.systemui:id/navigationBar', text: 'Back' })]),
    /EVIDENCE_GAP:/
  );
});

test('target-bound evidence rejects keyboard, permission, and foreign-package-only captures', () => {
  const ownership = {
    targetAppId: 'net.psychicbook.app',
    foregroundAppId: 'net.psychicbook.app'
  };
  const rejectedCaptures = [
    [element({
      resourceId: 'com.google.android.inputmethod.latin:id/key_pos_1',
      packageName: 'com.google.android.inputmethod.latin',
      text: '1'
    })],
    [element({
      resourceId: 'com.google.android.permissioncontroller:id/permission_allow_button',
      packageName: 'com.google.android.permissioncontroller',
      text: 'Allow'
    })],
    [element({ resourceId: 'com.example.foreign:id/chats', packageName: 'com.example.foreign', text: 'Chats' })]
  ];

  for (const capture of rejectedCaptures) {
    assert.throws(() => assessDiscoveryEvidence(capture, ownership), /EVIDENCE_GAP:/);
  }
});

test('target-bound evidence accepts target resource ids and foreground Flutter semantics', () => {
  const ownership = {
    targetAppId: 'net.psychicbook.app',
    foregroundAppId: 'net.psychicbook.app'
  };
  const result = assessDiscoveryEvidence([
    element({
      resourceId: 'net.psychicbook.app:id/login_button',
      packageName: 'net.psychicbook.app',
      text: 'Continue'
    }),
    element({ accessibilityText: 'Chats', className: 'android.view.View' })
  ], ownership);

  assert.equal(result.appOwnedElementCount, 2);
  assert.equal(result.observedScreen, 'chats');
  assert.throws(
    () => assessDiscoveryEvidence([element({ accessibilityText: 'Chats' })], {
      targetAppId: 'net.psychicbook.app', foregroundAppId: 'com.example.foreign'
    }),
    /EVIDENCE_GAP:/
  );
});

test('target-bound evidence accepts the real unowned Flutter landing ImageView and rejects Android notifications', () => {
  const ownership = {
    targetAppId: 'net.psychicbook.app',
    foregroundAppId: 'net.psychicbook.app'
  };
  const capture = [
    element({
      accessibilityText: 'Security & privacy notification: Set a screen lock',
      className: 'android.widget.ImageView',
      androidContentDescendant: false
    }),
    element({
      accessibilityText: 'Android System notification: Serial console enabled',
      className: 'android.widget.ImageView',
      androidContentDescendant: false
    }),
    element({
      resourceId: 'android:id/content',
      className: 'android.widget.FrameLayout',
      candidateSelectors: [{ maestro: 'id: "content"' }]
    }),
    element({
      accessibilityText: 'Select from\nthe Best Advisors',
      className: 'android.widget.ImageView'
    })
  ];

  const filtered = filterDiscoveryElements(capture, ownership);
  assert.equal(filtered.elements.length, 1);
  assert.equal(filtered.elements[0].accessibilityText, 'Select from\nthe Best Advisors');
  assert.equal(filtered.rejectedElements.length, 3);
  assert.equal(assessDiscoveryEvidence(capture, ownership).observedScreen, 'landing');
});

test('target-bound evidence never accepts an unowned notification anchor outside the app content subtree', () => {
  const ownership = {
    targetAppId: 'net.psychicbook.app',
    foregroundAppId: 'net.psychicbook.app'
  };
  const capture = [
    element({
      accessibilityText: 'Calendar notification: Book session available',
      className: 'android.widget.ImageView',
      androidContentDescendant: false
    }),
    element({
      accessibilityText: 'Select from the Best Advisors',
      className: 'android.widget.ImageView'
    })
  ];

  const filtered = filterDiscoveryElements(capture, ownership);
  assert.deepEqual(filtered.elements.map((candidate) => candidate.accessibilityText), [
    'Select from the Best Advisors'
  ]);
  assert.equal(assessDiscoveryEvidence(capture, ownership).observedScreen, 'landing');
});

test('hierarchy collection marks only descendants of android:id/content as app-content candidates', () => {
  const tree = {
    attributes: {},
    children: [
      {
        attributes: {
          class: 'android.widget.ImageView',
          accessibilityText: 'Calendar notification: Book session available',
          'resource-id': ''
        },
        children: []
      },
      {
        attributes: {
          class: 'android.widget.FrameLayout',
          accessibilityText: '',
          'resource-id': 'android:id/content'
        },
        children: [{
          attributes: {
            class: 'android.widget.ImageView',
            accessibilityText: 'Select from the Best Advisors',
            'resource-id': ''
          },
          children: []
        }]
      }
    ]
  };

  const elements = collectElements(tree);
  assert.equal(elements.find((candidate) => candidate.accessibilityText?.startsWith('Calendar'))?.androidContentDescendant, false);
  assert.equal(elements.find((candidate) => candidate.accessibilityText?.startsWith('Select'))?.androidContentDescendant, true);
});

test('hierarchy normalization preserves package ownership and foreground parsing finds the resumed app', () => {
  const normalized = createDiscoveryElement({
    class: 'android.widget.Button',
    packageName: 'net.psychicbook.app',
    'resource-id': 'net.psychicbook.app:id/continue_button',
    text: 'Continue',
    clickable: 'true',
    enabled: 'true'
  }, 3);
  assert.equal(normalized.packageName, 'net.psychicbook.app');
  assert.equal(
    parseForegroundAppId('mResumedActivity: ActivityRecord{abc u0 net.psychicbook.app/.MainActivity t42}'),
    'net.psychicbook.app'
  );
  assert.equal(parseForegroundAppId('mResumedActivity: null'), undefined);
});

test('assertArtifactIdentity requires exact, non-legacy spec, app, APK, and device identity', () => {
  const expected = {
    specPath: 'specs/example.md',
    specSha256: 'a'.repeat(64),
    appId: 'net.psychicbook.app',
    apkSha256: 'b'.repeat(64),
    deviceSerial: 'emulator-5554'
  };
  const artifact = { ...expected };

  assert.equal(assertArtifactIdentity(artifact, expected), artifact);
  assert.throws(() => assertArtifactIdentity({}, expected), /ARTIFACT_IDENTITY:/);
  assert.throws(() => assertArtifactIdentity({ ...artifact, appId: 'wrong.app' }, expected), /ARTIFACT_IDENTITY:/);
  assert.throws(() => assertArtifactIdentity({ ...artifact, apkSha256: 'c'.repeat(64) }, expected), /ARTIFACT_IDENTITY:/);
});

test('fresh discovery clears before launch, verifies foreground, records attempts/duration, and honors --out', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-fresh-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'fresh');
  const out = path.join(directory, 'requested.json');
  const calls = [];
  const times = [100, 475];
  const dependencies = fakeDiscoveryDependencies(calls, {
    now: () => times.shift(),
    captureHierarchy: () => {
      calls.push('hierarchy');
      return [element({ accessibilityText: 'Chats' })];
    }
  });

  const { artifact, outPath } = await discover({
    specPath, serial: 'emulator-test', env: {}, noLaunch: false, out
  }, dependencies);

  assert.deepEqual(calls, ['boot', 'clear', 'launch', 'foreground', 'hierarchy']);
  assert.equal(outPath, out);
  assert.equal(existsSync(out), true);
  assert.equal(artifact.launchStateApplied, 'fresh');
  assert.equal(artifact.attempts, 1);
  assert.equal(artifact.durationMs, 375);
  assert.equal(artifact.deviceSerial, 'emulator-test');
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).apkSha256, 'b'.repeat(64));
});

test('expanded behavioral contract intentionally invalidates legacy hashes', () => {
  const content = `# Flow: Metadata compatibility

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-METADATA-001 |
| Spec Version | 1.0.0 |
| Priority | P1 |
| Test Type | smoke |
| Platform | android |
| Launch State | fresh |
| Target Flow File | flows/smoke/metadata.yaml |
| Tags | generated smoke |

## Acceptance Criteria
- AC-001: Metadata compatibility is preserved.
`;

  assert.notEqual(specSha256(content), legacyBehavioralSpecSha256(content));
});

test('expected initial screen rejects fresh Chats evidence and writes no artifact', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-screen-mismatch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'fresh', 'landing');
  const out = path.join(directory, 'mismatch.json');
  const calls = [];
  const times = [100, 950];

  await assert.rejects(
    discover({ specPath, env: {}, out }, fakeDiscoveryDependencies(calls, {
      now: () => times.shift(),
      captureHierarchy: () => {
        calls.push('hierarchy');
        return [element({ accessibilityText: 'Chats' })];
      }
    })),
    (error) => /STATE_MISMATCH:/.test(error.message)
      && /expected screen landing/i.test(error.message)
      && /observed chats/i.test(error.message)
      && /attempts: 2/i.test(error.message)
      && /durationMs: 850/i.test(error.message)
  );

  assert.equal(calls.filter((call) => call === 'hierarchy').length, 2);
  assert.equal(existsSync(out), false);
});

test('expected initial screen accepts matching landing evidence and records both screens', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-screen-accepted-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'fresh', 'landing');
  const out = path.join(directory, 'landing.json');

  const { artifact } = await discover({ specPath, env: {}, out }, fakeDiscoveryDependencies([], {
    captureHierarchy: () => [element({ text: 'Select from the Best Advisors' })]
  }));

  assert.equal(artifact.expectedScreen, 'landing');
  assert.equal(artifact.observedScreen, 'landing');
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).expectedScreen, 'landing');
});

test('expected initial screen rejects unknown app-owned evidence', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-screen-unknown-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'keep', 'landing');
  const out = path.join(directory, 'unknown.json');

  await assert.rejects(
    discover({ specPath, env: {}, out }, fakeDiscoveryDependencies([], {
      captureHierarchy: () => [element({ text: 'App-owned but not a recognized screen' })]
    })),
    /STATE_MISMATCH: expected screen landing, observed unknown; attempts: 2/i
  );
  assert.equal(existsSync(out), false);
});

test('expected initial screen preserves the terminal evidence-gap reason', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-screen-gap-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'keep', 'landing');

  await assert.rejects(
    discover({ specPath, env: {}, out: path.join(directory, 'gap.json') }, fakeDiscoveryDependencies([], {
      captureHierarchy: () => [element({
        accessibilityText: 'Security & privacy notification: Set a screen lock',
        className: 'android.widget.ImageView',
        androidContentDescendant: false
      })]
    })),
    (error) => /STATE_MISMATCH: expected screen landing, observed unknown/i.test(error.message)
      && /attempts: 2/i.test(error.message)
      && /EVIDENCE_GAP: discovery contains no app-owned selector candidates/i.test(error.message)
  );
});

test('explicit --screen overrides the spec Initial Screen', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-screen-override-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'keep', 'chats');

  const { artifact } = await discover({ specPath, screen: 'landing', env: {}, out: path.join(directory, 'landing.json') }, fakeDiscoveryDependencies([], {
    captureHierarchy: () => [element({ text: 'Select from the Best Advisors' })]
  }));

  assert.equal(artifact.expectedScreen, 'landing');
  assert.equal(artifact.observedScreen, 'landing');
});

test('failed clear or launch writes no discovery artifact', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-state-fail-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'fresh');

  for (const failure of ['clear', 'launch']) {
    const out = path.join(directory, `${failure}.json`);
    const calls = [];
    const dependencies = fakeDiscoveryDependencies(calls, failure === 'clear'
      ? { clearTargetApp: () => ({ ok: false, stdout: 'Failed' }) }
      : { launchTargetApp: () => ({ ok: false, stderr: 'invalid activity' }) });
    await assert.rejects(
      discover({ specPath, env: {}, out }, dependencies),
      /STATE_MISMATCH:/
    );
    assert.equal(existsSync(out), false);
  }
});

test('thrown clear or launch errors are classified as state mismatches and write nothing', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-state-throw-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'fresh');

  for (const failure of ['clear', 'launch']) {
    const out = path.join(directory, `${failure}.json`);
    const calls = [];
    const dependencies = fakeDiscoveryDependencies(calls, failure === 'clear'
      ? { clearTargetApp: () => { throw new Error('clear helper failed'); } }
      : { launchTargetApp: () => { throw new Error('launch helper failed'); } });
    await assert.rejects(
      discover({ specPath, env: {}, out }, dependencies),
      /STATE_MISMATCH:/
    );
    assert.equal(existsSync(out), false);
  }
});

test('--no-launch preserves state while still verifying the target foreground before capture', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-preserved-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'fresh');
  const calls = [];

  const { artifact } = await discover({
    specPath, env: {}, noLaunch: true, out: path.join(directory, 'preserved.json')
  }, fakeDiscoveryDependencies(calls));

  assert.deepEqual(calls, ['boot', 'foreground', 'hierarchy']);
  assert.equal(artifact.launchStateExpected, 'fresh');
  assert.equal(artifact.launchStateApplied, 'preserved');
});

test('successful process launch with a foreign foreground package fails without writing evidence', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-foreground-fail-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'keep');
  const out = path.join(directory, 'stale.json');
  const calls = [];
  const dependencies = fakeDiscoveryDependencies(calls, {
    getForegroundAppId: () => { calls.push('foreground'); return 'com.example.stale'; }
  });

  await assert.rejects(
    discover({ specPath, env: {}, out }, dependencies),
    (error) => /STATE_MISMATCH:.*foreground/i.test(error.message)
      && /attempts: 2/i.test(error.message)
      && /durationMs: 0/i.test(error.message)
  );
  assert.equal(existsSync(out), false);
  assert.equal(calls.includes('hierarchy'), false);
});

test('exhausted evidence polling reports capture attempts and elapsed duration', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-gap-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'keep');
  const calls = [];
  const times = [100, 825];
  const dependencies = fakeDiscoveryDependencies(calls, {
    now: () => times.shift(),
    captureHierarchy: () => [element({
      resourceId: 'com.google.android.inputmethod.latin:id/key_pos_1',
      packageName: 'com.google.android.inputmethod.latin',
      text: '1'
    })]
  });

  await assert.rejects(
    discover({ specPath, env: {}, out: path.join(directory, 'gap.json') }, dependencies),
    (error) => /EVIDENCE_GAP:/.test(error.message) && /attempts: 2/i.test(error.message) && /durationMs: 725/i.test(error.message)
  );
});

test('a hierarchy runner failure reports the capture boundary it reached', async (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-hierarchy-failure-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory, 'keep');

  await assert.rejects(
    discover({ specPath, env: {}, out: path.join(directory, 'failed.json') }, fakeDiscoveryDependencies([], {
      captureHierarchy: () => { throw new Error('driver unavailable'); }
    })),
    (error) => error.message === 'driver unavailable' && error.captureAttempts === 1
  );
});

test('automatic artifact selection uses the newest exact spec/app/APK identity only', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-auto-select-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory);
  const baseDir = path.join(directory, 'ui-discovery');
  const identity = artifactForSpec(specPath);
  for (const [name, artifact] of [
    ['100-valid-old', identity],
    ['200-wrong-app', { ...identity, appId: 'com.example.foreign' }],
    ['300-valid-new', identity]
  ]) {
    const runDir = path.join(baseDir, name);
    mkdirSync(runDir, { recursive: true });
    const artifactPath = path.join(runDir, 'selector-candidates.json');
    writeFileSync(artifactPath, JSON.stringify(artifact), { flag: 'wx' });
  }

  const selected = findLatestUiArtifact(
    identity.specPath,
    identity.specSha256,
    identity.appId,
    identity.apkSha256,
    { baseDir }
  );
  assert.equal(selected, path.join(baseDir, '300-valid-new', 'selector-candidates.json'));
});

test('explicit artifact construction rejects mismatches and renders consistent selector sources', (t) => {
  const directory = mkdtempSync(path.join(os.tmpdir(), 'discovery-explicit-select-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const specPath = createSpec(directory);
  const identity = artifactForSpec(specPath);
  const validPath = path.join(directory, 'valid.json');
  const wrongPath = path.join(directory, 'wrong.json');
  writeFileSync(validPath, JSON.stringify(identity));
  writeFileSync(wrongPath, JSON.stringify({ ...identity, apkSha256: 'c'.repeat(64) }));

  assert.equal(readValidatedUiArtifact(validPath, identity).appId, identity.appId);
  assert.throws(() => readValidatedUiArtifact(wrongPath, identity), /ARTIFACT_IDENTITY:/);
  const { task } = buildTask({
    specPath,
    target: 'flows/regression/test.yaml',
    uiArtifact: validPath,
    mode: 'single',
    appId: identity.appId,
    apkSha256: identity.apkSha256
  });
  assert.match(task, /matching Live UI Discovery Evidence/);
  assert.match(task, /Reviewed Repository Evidence/);
  assert.doesNotMatch(task, /ONLY source of selectors/);
});

test('PsychicBook reviewed repository evidence contains required sources and stays capped', () => {
  const evidence = reviewedRepositoryEvidence('net.psychicbook.app');
  assert.ok(evidence.length <= 20_000);
  assert.match(evidence, /## 2\. Selector behaviour/);
  assert.match(evidence, /## 3\. Navigation map/);
  assert.match(evidence, /## 5\. Accounts, auth & login/);
  assert.match(evidence, /## 6\. Booking a session/);
  assert.match(evidence, /flows\/_screens\/pb-fresh-login\.yaml/);
});
