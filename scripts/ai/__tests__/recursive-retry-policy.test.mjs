import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { specSha256 } from '../lib/spec-parser.mjs';
import { inspectExternalRunFlowDependencies } from '../lib/maestro-yaml.mjs';
import { reviewFlow } from '../review-generated-flow.mjs';

function fixture(t, { allowedRetries = 0, dependencies = ['../_screens/child.yaml'] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'recursive-retry-policy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const flowsRoot = path.join(root, 'flows');
  const flowPath = path.join(flowsRoot, 'regression', 'main.yaml');
  const screensRoot = path.join(flowsRoot, '_screens');
  const scriptsRoot = path.join(flowsRoot, '_scripts');
  const specPath = path.join(root, 'specs', 'main.md');
  fs.mkdirSync(path.dirname(flowPath), { recursive: true });
  fs.mkdirSync(screensRoot, { recursive: true });
  fs.mkdirSync(scriptsRoot, { recursive: true });
  fs.mkdirSync(path.dirname(specPath), { recursive: true });
  const spec = `# Flow: Recursive retry fixture

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | RETRY-GRAPH-001 |
| Spec Version | 1.0.0 |
| App Id | com.example.app |
| Target Flow File | ${flowPath} |
| Tags | generated |

## Stability Requirements

| Field | Value |
| --- | --- |
| Allowed Retries | ${allowedRetries} |

## Acceptance Criteria
- AC-001: Done is visible.

## Data Cases as JSON
\`\`\`json
[]
\`\`\`
`;
  fs.writeFileSync(specPath, spec);
  const dependencyCommands = dependencies.map((dependency) => `- runFlow: ${dependency}`).join('\n');
  const headerPath = path.relative(process.cwd(), specPath).split(path.sep).join('/');
  fs.writeFileSync(flowPath, `appId: com.example.app
tags: [generated]
---
# spec: ${headerPath} version:1.0.0 sha256:${specSha256(spec)}
# AC-001: execute reusable setup and prove the outcome
${dependencyCommands}
- assertVisible:
    text: "Done"
`);
  return {
    root,
    flowsRoot,
    flowPath,
    screensRoot,
    scriptsRoot,
    specPath,
    writeScreen(name, source) {
      const target = path.join(screensRoot, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source);
      return target;
    },
    writeScript(name, source = 'output.result = true;\n') {
      const target = path.join(scriptsRoot, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, source);
      return target;
    }
  };
}

function child(commands) {
  return `appId: com.example.app
---
${commands}
`;
}

function errors(fixtureValue) {
  return reviewFlow({ specPath: fixtureValue.specPath, flowPath: fixtureValue.flowPath })
    .filter((issue) => issue.severity === 'error')
    .map((issue) => issue.message);
}

function inspect(fixtureValue) {
  return inspectExternalRunFlowDependencies(
    fs.readFileSync(fixtureValue.flowPath, 'utf8'),
    { flowPath: fixtureValue.flowPath }
  );
}

test('Allowed Retries zero rejects a retry declared by an external runFlow dependency', (t) => {
  const value = fixture(t, { allowedRetries: 0 });
  value.writeScreen('child.yaml', child('- retry:\n    maxRetries: 1\n    commands:\n      - tapOn: "Continue"'));
  assert.ok(errors(value).some((message) => /child\.yaml.*maxRetries 1.*Allowed Retries 0/i.test(message)));
});

test('canonical relative dependencies are visited once and valid child retries pass', (t) => {
  const dependency = '../_screens/./nested/../child.yaml';
  const value = fixture(t, { allowedRetries: 1, dependencies: [dependency, dependency] });
  value.writeScreen('child.yaml', child('- retry:\n    maxRetries: 1\n    commands:\n      - tapOn: "Continue"'));
  assert.deepEqual(errors(value), []);

  const rejected = fixture(t, { allowedRetries: 0, dependencies: [dependency, dependency] });
  rejected.writeScreen('child.yaml', child('- retry:\n    maxRetries: 1\n    commands:\n      - tapOn: "Continue"'));
  assert.equal(errors(rejected).filter((message) => /maxRetries 1.*Allowed Retries 0/i.test(message)).length, 1);
});

test('external runFlow dependency cycles fail closed without recursive looping', (t) => {
  const value = fixture(t, { dependencies: ['../_screens/a.yaml'] });
  value.writeScreen('a.yaml', child('- runFlow: b.yaml'));
  value.writeScreen('b.yaml', child('- runFlow: a.yaml'));
  assert.ok(errors(value).some((message) => /runFlow dependency cycle.*a\.yaml.*b\.yaml.*a\.yaml/i.test(message)));
});

test('external dependency command validation rejects malformed and unknown commands exactly once', async (t) => {
  await t.test('multi-key runScript shape', () => {
    const value = fixture(t);
    value.writeScreen('child.yaml', child(`- runScript: helper.js
  extra: ignored`));

    const graph = inspect(value);
    assert.deepEqual(graph.runScripts, []);
    assert.deepEqual(graph.issues, [
      'External runFlow dependency "_screens/child.yaml" contains an unrecognized command shape: ' +
      '{"runScript":"helper.js","extra":"ignored"}. Each command must be a bare string or a single-key mapping.'
    ]);
  });

  await t.test('unknown command name', () => {
    const value = fixture(t);
    value.writeScreen('child.yaml', child('- inventCommand: value'));

    const graph = inspect(value);
    assert.deepEqual(graph.runScripts, []);
    assert.deepEqual(graph.issues, [
      'External runFlow dependency "_screens/child.yaml" contains unknown Maestro command `inventCommand`. ' +
      'Use a documented Maestro command.'
    ]);
  });

  await t.test('valid child command', () => {
    const value = fixture(t);
    value.writeScreen('child.yaml', child('- tapOn: "Continue"'));

    const graph = inspect(value);
    assert.deepEqual(graph.issues, []);
    assert.deepEqual(graph.runScripts, []);
  });
});

test('external dependencies enforce the same command-scoped selector exceptions as root flows', async (t) => {
  await t.test('same-indent inline exception', () => {
    const value = fixture(t);
    value.writeScreen('child.yaml', child(`# context comment
# selector-policy:exception external icon-only control
- tapOn: { point: "1,2" }`));

    assert.deepEqual(inspect(value).issues, []);
  });

  for (const testCase of [
    {
      name: 'wrong-indent exception',
      commands: `  # selector-policy:exception wrong indentation
- tapOn: { point: "1,2" }`
    },
    {
      name: 'borrowed exception',
      commands: `# selector-policy:exception belongs only to the semantic tap
- tapOn: "Continue"
- tapOn: { point: "1,2" }`
    },
    {
      name: 'reasonless exception',
      commands: `# selector-policy:exception
- tapOn:
    childOf:
      text: "Card"`
    }
  ]) {
    await t.test(testCase.name, () => {
      const value = fixture(t);
      value.writeScreen('child.yaml', child(testCase.commands));

      assert.equal(
        inspect(value).issues.filter((issue) => /forbidden `(?:point|childOf)` selector/i.test(issue)).length,
        1
      );
    });
  }
});

test('one graph traversal records root, inline, and external runScripts with canonical provenance', (t) => {
  const value = fixture(t);
  value.writeScript('root.js');
  value.writeScript('inline.js');
  value.writeScript('external.js');
  value.writeScreen('child.yaml', child('- runScript: ../_scripts/external.js'));
  const source = fs.readFileSync(value.flowPath, 'utf8').replace(
    '# AC-001: execute reusable setup and prove the outcome',
    `# AC-001: execute reusable setup and prove the outcome
- runScript: ../_scripts/root.js
- runFlow:
    commands:
      - runScript: ../_scripts/inline.js`
  );
  fs.writeFileSync(value.flowPath, source);

  const graph = inspect(value);
  assert.deepEqual(graph.issues, []);
  assert.deepEqual(graph.runScripts.map((record) => ({
    script: path.basename(record.target.canonicalPath),
    sourceKind: record.sourceKind,
    declaringFlow: record.displayPath,
    chain: record.chain
  })), [
    { script: 'root.js', sourceKind: 'root', declaringFlow: 'regression/main.yaml', chain: [] },
    { script: 'inline.js', sourceKind: 'inline', declaringFlow: 'regression/main.yaml', chain: ['runFlow'] },
    { script: 'external.js', sourceKind: 'external', declaringFlow: '_screens/child.yaml', chain: [] }
  ]);
});

test('malformed runFlow payloads inside external dependencies fail closed once', async (t) => {
  const cases = [
    {
      name: 'scalar payload',
      command: '- runFlow: 17'
    },
    {
      name: 'list payload',
      command: '- runFlow:\n    - child.yaml'
    },
    {
      name: 'object with a non-string file',
      command: '- runFlow:\n    file: 17',
      dependencies: ['../_screens/./nested/../child.yaml', '../_screens/child.yaml']
    },
    {
      name: 'object without a file or inline commands',
      command: '- runFlow:\n    when:\n      visible: "Continue"'
    },
    {
      name: 'object with non-list inline commands',
      command: '- runFlow:\n    commands: invalid'
    }
  ];

  for (const testCase of cases) {
    await t.test(testCase.name, () => {
      const value = fixture(t, { dependencies: testCase.dependencies });
      value.writeScreen('child.yaml', child(testCase.command));

      const reviewErrors = errors(value);
      assert.equal(reviewErrors.length, 1);
      assert.match(reviewErrors[0], /invalid runFlow payload.*_screens\/child\.yaml/i);
    });
  }
});

test('valid inline and file runFlow objects inside an external dependency remain accepted', (t) => {
  const value = fixture(t);
  value.writeScreen('child.yaml', child(`- runFlow:
    when:
      visible: "Continue"
    commands:
      - tapOn: "Continue"
- runFlow:
    file: grandchild.yaml
    env:
      FIXTURE_VALUE: deterministic`));
  value.writeScreen('grandchild.yaml', child('- tapOn: "Continue"'));

  assert.deepEqual(errors(value), []);
});

test('a hard wait inside an external dependency fails closed', (t) => {
  const value = fixture(t);
  value.writeScreen('child.yaml', child('- wait: 1000'));

  assert.ok(errors(value).some((message) => /child\.yaml.*hard `wait`.*forbidden/i.test(message)));
});

test('condition-based waits inside an external dependency remain accepted', (t) => {
  const value = fixture(t);
  value.writeScreen('child.yaml', child(`- waitForAnimationToEnd:
    timeout: 3000
- extendedWaitUntil:
    visible:
      text: "Continue"
    timeout: 3000`));

  assert.deepEqual(errors(value), []);
});

test('an exponential YAML alias in an external dependency fails before traversal', (t) => {
  const value = fixture(t);
  value.writeScreen('child.yaml', child(`- &leaf
  tapOn: "Continue"
- &branch
  runFlow:
    commands:
      - *leaf
      - *leaf
      - *leaf
      - *leaf
- runFlow:
    commands:
      - *branch
      - *branch
      - *branch
      - *branch`));

  let reviewErrors;
  assert.doesNotThrow(() => {
    reviewErrors = errors(value);
  });
  assert.ok(reviewErrors.some((message) => /child\.yaml.*invalid YAML.*alias/i.test(message)));
});

test('unsafe, missing, and unparseable external dependencies fail closed', async (t) => {
  await t.test('unsafe escape', () => {
    const value = fixture(t, { dependencies: ['../../outside.yaml'] });
    fs.writeFileSync(path.join(value.root, 'outside.yaml'), child('- tapOn: "Continue"'));
    assert.ok(errors(value).some((message) => /unsafe external runFlow dependency.*outside\.yaml/i.test(message)));
  });

  await t.test('canonical symlink escape', (subtest) => {
    const value = fixture(t, { dependencies: ['../_screens/link.yaml'] });
    const outside = path.join(value.root, 'outside.yaml');
    fs.writeFileSync(outside, child('- tapOn: "Continue"'));
    try {
      fs.symlinkSync(outside, path.join(value.screensRoot, 'link.yaml'));
    } catch (error) {
      if (error.code === 'EPERM') {
        subtest.skip('symlink creation is unavailable on this platform');
        return;
      }
      throw error;
    }
    assert.ok(errors(value).some((message) => /unsafe external runFlow dependency.*canonical path escapes/i.test(message)));
  });

  await t.test('missing file', () => {
    const value = fixture(t, { dependencies: ['../_screens/missing.yaml'] });
    assert.ok(errors(value).some((message) => /external runFlow dependency.*missing\.yaml.*does not exist/i.test(message)));
  });

  await t.test('unparseable YAML', () => {
    const value = fixture(t, { dependencies: ['../_screens/broken.yaml'] });
    value.writeScreen('broken.yaml', 'appId: com.example.app\n---\n- retry: [unterminated\n');
    assert.ok(errors(value).some((message) => /external runFlow dependency.*broken\.yaml.*invalid YAML/i.test(message)));
  });

  await t.test('invalid file payload', () => {
    const value = fixture(t);
    const source = fs.readFileSync(value.flowPath, 'utf8')
      .replace('- runFlow: ../_screens/child.yaml', '- runFlow:\n    file: 17');
    fs.writeFileSync(value.flowPath, source);
    assert.ok(errors(value).some((message) => /external runFlow dependency.*file.*static relative/i.test(message)));
  });
});
