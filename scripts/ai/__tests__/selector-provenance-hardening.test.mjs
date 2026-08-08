import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import {
  collectSelectorProvenanceEntries,
  inspectSelectorProvenance,
  validateSelectorProvenance
} from '../lib/selector-provenance.mjs';

function flow(commands) {
  return `appId: example.app\n---\n${commands}`;
}

test('semantic provenance uses exact structured selectors or full-string DOTALL regex matching', () => {
  const uiArtifact = {
    elements: [{
      text: 'Book Now',
      accessibilityText: 'Continue',
      candidateSelectors: [
        { selector: { id: 'continue_button' } },
        { selector: { text: 'Book Now' } }
      ]
    }]
  };
  const specContent = '## Selector Hints\n- button `text: "Continue"`; resource `id: "continue_button"`\n';

  assert.deepEqual(validateSelectorProvenance({
    flowText: flow('- tapOn:\n    text: "Book Now"\n- assertVisible:\n    text: ".*Book.*"\n- tapOn:\n    id: continue_button\n'),
    specContent,
    uiArtifact,
    appId: 'example.app'
  }), []);

  const partial = validateSelectorProvenance({
    flowText: flow('- tapOn:\n    text: Book\n- tapOn:\n    id: continue\n- inputText: "Book"\n'),
    specContent,
    uiArtifact,
    appId: 'example.app'
  });
  assert.ok(partial.some((message) => /text "Book"/.test(message)));
  assert.ok(partial.some((message) => /id "continue"/.test(message)));
  assert.equal(partial.some((message) => /inputText/.test(message)), false);

  const invalidRegex = validateSelectorProvenance({
    flowText: flow('- assertVisible:\n    text: "(*"\n'), specContent, uiArtifact, appId: 'example.app'
  });
  assert.ok(invalidRegex.some((message) => /\(\*/.test(message)));
});

test('every nested selector-bearing shape is walked and index zero remains evidence-bearing', () => {
  const uiArtifact = {
    elements: [
      { text: 'Loaded', candidateSelectors: [{ selector: { text: 'Loaded' } }] },
      { text: 'Gone', candidateSelectors: [{ selector: { text: 'Gone' } }] },
      { text: 'Header', candidateSelectors: [{ selector: { text: 'Header' } }] },
      { text: 'CTA', candidateSelectors: [{ selector: { text: 'CTA' } }] },
      { candidateSelectors: [
        { selector: { id: 'spinner' } },
        { selector: { id: 'container' } },
        { selector: { traits: 'button' } }
      ] }
    ]
  };
  const specContent = '## Selector Hints\n- `point: "10%,20%"`\n- `index: 0`\n';
  const source = flow(`# selector-policy:exception icon-only target
- tapOn:
    point: "10%,20%"
# selector-policy:exception repeated cards require first match
- tapOn:
    text: CTA
    index: 0
- scrollUntilVisible:
    element:
      below:
        id: container
      text: Loaded
    direction: DOWN
- extendedWaitUntil:
    notVisible:
      text: Gone
    timeout: 1000
- runFlow:
    when:
      notVisible:
        id: spinner
    commands:
      - tapOn:
          below:
            text: Header
          text: CTA
- repeat:
    while:
      visible:
        text: Loaded
    max: 1
    commands:
      - tapOn:
          traits: button
`);
  const entries = collectSelectorProvenanceEntries(source);
  assert.ok(entries.some((entry) => entry.key === 'point' && entry.value === '10%,20%'));
  assert.ok(entries.some((entry) => entry.key === 'index' && entry.value === 0));
  assert.ok(entries.some((entry) => entry.key === 'id' && entry.value === 'container'));
  assert.ok(entries.some((entry) => entry.key === 'text' && entry.value === 'Gone'));
  assert.ok(entries.some((entry) => entry.key === 'id' && entry.value === 'spinner'));
  assert.ok(entries.some((entry) => entry.key === 'text' && entry.value === 'Header'));
  assert.ok(entries.some((entry) => entry.key === 'traits' && entry.value === 'button'));
  assert.deepEqual(validateSelectorProvenance({ sourcePath: undefined, flowText: source, specContent, uiArtifact, appId: 'example.app' }), []);

  const repeatedUnannotated = flow(`# selector-policy:exception first icon
- tapOn:
    point: "10%,20%"
- tapOn:
    point: "10%,20%"
`);
  const errors = validateSelectorProvenance({
    flowText: repeatedUnannotated, specContent, uiArtifact, appId: 'example.app'
  });
  assert.ok(errors.some((message) => /requires a reasoned/.test(message)));

  const borrowedException = flow(`# selector-policy:exception first semantic tap has no stable label
- tapOn:
    text: CTA
- tapOn:
    point: "10%,20%"
`);
  assert.ok(validateSelectorProvenance({
    flowText: borrowedException, specContent, uiArtifact, appId: 'example.app'
  }).some((message) => /requires a reasoned/.test(message)));

  const inventedSurfaces = flow(`- repeat:
    while:
      visible:
        text: Invented repeat condition
    max: 1
    commands:
      - tapOn:
          traits: invented-trait
`);
  const inventedSurfaceErrors = validateSelectorProvenance({
    flowText: inventedSurfaces, specContent, uiArtifact, appId: 'example.app'
  });
  assert.ok(inventedSurfaceErrors.some((message) => /Invented repeat condition/.test(message)));
  assert.ok(inventedSurfaceErrors.some((message) => /invented-trait/.test(message)));

  const catastrophic = validateSelectorProvenance({
    flowText: flow('- assertVisible:\n    text: "(a+)+$"\n'),
    specContent: 'text: "(a+)+$"',
    uiArtifact: { elements: [{ text: `${'a'.repeat(10_000)}!` }] },
    appId: 'example.app'
  });
  assert.ok(catastrophic.some((message) => /\(a\+\)\+\$/.test(message)));
});

test('external runFlow graph is canonical, every child is validated, and approved PB authorities bind evidence hashes', () => {
  const repoRoot = mkdtempSync(path.join(os.tmpdir(), 'selector-provenance-graph-'));
  mkdirSync(path.join(repoRoot, 'flows', '_screens'), { recursive: true });
  mkdirSync(path.join(repoRoot, 'flows', 'custom'), { recursive: true });
  mkdirSync(path.join(repoRoot, 'docs', 'ai-testing'), { recursive: true });
  writeFileSync(path.join(repoRoot, 'docs', 'ai-testing', 'app-knowledge.md'), '# Knowledge\nStable label "Knowledge Label".\n');

  const approvedPath = path.join(repoRoot, 'flows', '_screens', 'pb-approved.yaml');
  writeFileSync(approvedPath, 'appId: net.psychicbook.app\n---\n- assertVisible:\n    text: "Approved PB"\n');
  const customPath = path.join(repoRoot, 'flows', 'custom', 'child.yaml');
  writeFileSync(customPath, 'appId: net.psychicbook.app\n---\n- tapOn:\n    text: "Child Invention"\n');
  const fakeCorpusPath = path.join(repoRoot, 'flows', 'custom', 'pb-fake.yaml');
  writeFileSync(fakeCorpusPath, 'appId: net.psychicbook.app\n---\n- assertVisible:\n    text: "Untrusted Self Evidence"\n');
  const mainPath = path.join(repoRoot, 'flows', 'main.yaml');
  const main = `appId: net.psychicbook.app
---
- runFlow: _screens/pb-approved.yaml
- runFlow: custom/child.yaml
- runFlow: custom/pb-fake.yaml
- assertVisible:
    text: "Approved PB"
- assertVisible:
    text: "Knowledge Label"
`;
  writeFileSync(mainPath, main);

  const result = inspectSelectorProvenance({
    flowText: main,
    flowPath: mainPath,
    specContent: '',
    uiArtifact: { elements: [] },
    appId: 'net.psychicbook.app',
    repoRoot
  });
  assert.ok(result.errors.some((message) => /Child Invention/.test(message)));
  assert.ok(result.errors.some((message) => /Untrusted Self Evidence/.test(message)));
  assert.deepEqual(result.dependencies.map((entry) => entry.relativePath).sort(), [
    'flows/_screens/pb-approved.yaml',
    'flows/custom/child.yaml',
    'flows/custom/pb-fake.yaml'
  ]);
  assert.deepEqual(result.evidenceBindings.map((entry) => entry.relativePath), [
    'docs/ai-testing/app-knowledge.md',
    'flows/_screens/pb-approved.yaml'
  ]);
  assert.equal(result.evidenceBindings[1].sha256, createHash('sha256').update(
    'appId: net.psychicbook.app\n---\n- assertVisible:\n    text: "Approved PB"\n'
  ).digest('hex'));
});
