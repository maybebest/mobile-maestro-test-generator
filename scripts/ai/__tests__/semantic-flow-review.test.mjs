import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { specSha256 } from '../lib/spec-parser.mjs';
import { inspectExternalRunFlowDependencies, lintMaestroFlow } from '../lib/maestro-yaml.mjs';
import { reviewFlow } from '../review-generated-flow.mjs';

const REPO_ROOT = process.cwd();

function automationContract() {
  return {
    requiredCommands: [
      { command: 'runScript', value: '../_scripts/require-test-phone.js' },
      { command: 'inputText', value: 'Hello advisor' },
      { command: 'runScript', value: '../_scripts/add-balance.js' },
      { command: 'runScript', value: '../_scripts/assign-chat.js' },
      { command: 'retry', maxRetries: 1 },
      { command: 'runFlow', text: '.*something went wrong.*', within: ['retry'] },
      { command: 'tapOn', text: 'OK', within: ['retry', 'runFlow'] },
      { command: 'tapOn', text: 'Book Now', within: ['retry'] },
      { command: 'extendedWaitUntil', text: '.*Book session.*', within: ['retry'], timeout: 8000 },
      { command: 'tapOn', text: '.*Book session.*' },
      { command: 'assertVisible', text: '.*Your session is booked for.*' },
      { command: 'assertVisible', text: '.*Session with.*' }
    ],
    finalAssertion: { command: 'assertVisible', text: '.*Session with.*' }
  };
}

function specContent(targetFlow) {
  return `# Flow: semantic review fixture

## Metadata

| Field | Value |
| --- | --- |
| Spec Version | 1.0.0 |
| App Id | com.example.app |
| Launch State | fresh |
| Target Flow File | ${targetFlow} |
| Tags | generated regression |

## Stability Requirements

| Field | Value |
| --- | --- |
| Allowed Retries | 1 |

## Acceptance Criteria
- AC-001: Launches.
- AC-002: Types a message.
- AC-003: Sets booking prerequisites.
- AC-004: Opens and confirms booking.
- AC-005: Shows chat confirmation.
- AC-006: Shows a session.

## Data Cases as JSON
\`\`\`json
[{ "caseId": "DC-001", "expected": { "result": "Booked", "salient": "Your session is booked for" }, "automation": ${JSON.stringify(automationContract())} }]
\`\`\`
`;
}

function flowContent({ specPath, hash } = {}) {
  return `appId: com.example.app
tags:
  - generated
  - regression
---
# spec: ${specPath} version:1.0.0 sha256:${hash}
# AC-001: launch the app
- launchApp:
    clearState: true
- runScript: ../_scripts/require-test-phone.js
# AC-002: send the required message
- inputText: "Hello advisor"
# AC-003: establish the booking prerequisites
- runScript: ../_scripts/add-balance.js
- runScript: ../_scripts/assign-chat.js
# AC-004: recover one transient booking failure
- retry:
    maxRetries: 1
    commands:
      - runFlow:
          when:
            visible:
              text: ".*something went wrong.*"
          commands:
            - tapOn:
                text: "OK"
      - tapOn:
          text: "Book Now"
      - extendedWaitUntil:
          visible:
            text: ".*Book session.*"
          timeout: 8000
- tapOn:
    text: ".*Book session.*"
# AC-005: server confirmation is visible
- assertVisible:
    text: ".*Your session is booked for.*"
# AC-006: final booked session is visible
- assertVisible:
    text: ".*Session with.*"
`;
}

function withFixture(run) {
  const directory = mkdtempSync(path.join(REPO_ROOT, 'flows', '.semantic-flow-review-'));
  const flowPath = path.join(directory, 'flow.yaml');
  const specPath = path.join(directory, 'spec.md');
  const spec = specContent(flowPath);
  writeFileSync(specPath, spec);
  const specHeaderPath = path.relative(REPO_ROOT, specPath);
  writeFileSync(flowPath, flowContent({ specPath: specHeaderPath, hash: specSha256(spec) }));
  try {
    return run({ directory, flowPath, specPath });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function errors(result) {
  return result.filter((issue) => issue.severity === 'error').map((issue) => issue.message);
}

function updateSpecAndHeader({ specPath, flowPath }, transform) {
  const spec = transform(readFileSync(specPath, 'utf8'));
  writeFileSync(specPath, spec);
  const flow = readFileSync(flowPath, 'utf8')
    .replace(/sha256:[a-f0-9]{64}/, `sha256:${specSha256(spec)}`);
  writeFileSync(flowPath, flow);
}

function replaceRunScriptTarget({ specPath, flowPath }, from, to) {
  updateSpecAndHeader({ specPath, flowPath }, (spec) => spec.replace(
    `"command":"runScript","value":${JSON.stringify(from)}`,
    `"command":"runScript","value":${JSON.stringify(to)}`
  ));
  const flow = readFileSync(flowPath, 'utf8').replace(`- runScript: ${from}`, `- runScript: ${to}`);
  writeFileSync(flowPath, flow);
}

function attachExternalChild({ directory, flowPath }, childSource, childName = 'child.yaml') {
  const childPath = path.join(directory, childName);
  writeFileSync(childPath, childSource);
  const source = readFileSync(flowPath, 'utf8').replace(
    '# AC-006: final booked session is visible',
    `- runFlow: ${childName}\n# AC-006: final booked session is visible`
  );
  writeFileSync(flowPath, source);
  return childPath;
}

test('semantic review accepts a flow that satisfies its generic automation contract', () => {
  withFixture(({ flowPath, specPath }) => {
    assert.deepEqual(errors(reviewFlow({ specPath, flowPath })), []);
  });
});

test('semantic selector provenance validates external runFlow children from the reviewed flow path', () => {
  withFixture(({ directory, flowPath, specPath }) => {
    writeFileSync(path.join(directory, 'child.yaml'), '- tapOn:\n    text: "Invented Child Selector"\n');
    writeFileSync(flowPath, `${readFileSync(flowPath, 'utf8')}\n- runFlow: child.yaml\n`);

    const result = reviewFlow({
      specPath,
      flowPath,
      selectorProvenance: {
        uiArtifact: { elements: [] },
        appId: 'com.example.app',
        repoRoot: REPO_ROOT
      }
    });

    assert.ok(errors(result).some((message) => /Invented Child Selector/.test(message)));
  });
});

test('semantic review requires anchored AC step-label comments, not arbitrary mentions', () => {
  withFixture(({ flowPath, specPath }) => {
    const changed = readFileSync(flowPath, 'utf8').replace('# AC-004: recover one transient booking failure', '# AC-004 is mentioned but is not a step label');
    writeFileSync(flowPath, changed);
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /AC-004/.test(message)));
  });
});

test('semantic review rejects a landing-only fake that carries AC comments', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8');
    const header = source.match(/^# spec:.*$/m)[0];
    writeFileSync(flowPath, `appId: com.example.app\ntags: [generated, regression]\n---\n${header}\n# AC-001: mentioned\n# AC-002: mentioned\n# AC-003: mentioned\n# AC-004: mentioned\n# AC-005: mentioned\n# AC-006: mentioned\n- launchApp\n- assertVisible:\n    text: ".*Session with.*"\n`);
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /automation required command/i.test(message)));
  });
});

test('semantic review rejects missing or reordered automation helpers and booking actions', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8');
    writeFileSync(flowPath, source.replace('- runScript: ../_scripts/assign-chat.js\n', ''));
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /assign-chat\.js/.test(message)));

    writeFileSync(flowPath, source.replace(
      '- runScript: ../_scripts/add-balance.js\n- runScript: ../_scripts/assign-chat.js',
      '- runScript: ../_scripts/assign-chat.js\n- runScript: ../_scripts/add-balance.js'
    ));
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /automation required command/i.test(message)));

    writeFileSync(flowPath, source.replace('- tapOn:\n    text: ".*Book session.*"\n# AC-005', '# AC-005'));
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /Book session/.test(message)));
  });
});

test('semantic review enforces a contract-declared observable wait timeout', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace('timeout: 8000', 'timeout: 15000');
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /Book session.*timeout=8000/i.test(message)));
  });
});

test('automation requirements without within reject a conditionally hidden balance helper', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- runScript: ../_scripts/add-balance.js\n',
      `- runFlow:
    when:
      visible:
        text: "Never visible"
    commands:
      - runScript: ../_scripts/add-balance.js
`
    );
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /add-balance\.js.*top-level.*found 0/i.test(message)));
  });
});

test('automation requirements without within reject a conditionally hidden assignment helper', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- runScript: ../_scripts/assign-chat.js\n',
      `- runFlow:
    when:
      visible:
        text: "Never visible"
    commands:
      - runScript: ../_scripts/assign-chat.js
`
    );
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /assign-chat\.js.*top-level.*found 0/i.test(message)));
  });
});

test('automation cardinality rejects a duplicate fully specified top-level command', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8')
      .replace(
        '- runScript: ../_scripts/add-balance.js\n',
        '- runScript: ../_scripts/add-balance.js\n- runScript: ../_scripts/add-balance.js\n'
      );
    writeFileSync(flowPath, source);

    const reviewErrors = errors(reviewFlow({ specPath, flowPath }));
    assert.ok(reviewErrors.some((message) => /add-balance\.js.*top-level.*found 2/i.test(message)));
  });
});

test('automation matches a scalar runScript target by its canonical logical path', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- runScript: ../_scripts/add-balance.js',
      '- runScript: ../_scripts/./add-balance.js'
    );
    writeFileSync(flowPath, source);

    assert.deepEqual(errors(reviewFlow({ specPath, flowPath })), []);
  });
});

test('automation cardinality rejects a lexical-path alias duplicate', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- runScript: ../_scripts/add-balance.js\n',
      '- runScript: ../_scripts/add-balance.js\n- runScript: ../_scripts/./add-balance.js\n'
    );
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /state-changing runScript.*add-balance\.js.*globally.*found 2/i.test(message)));
  });
});

test('automation cardinality rejects a state-changing script duplicate across nesting depths', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- runScript: ../_scripts/add-balance.js\n',
      `- runScript: ../_scripts/add-balance.js
- runFlow:
    when:
      visible:
        text: "Never visible"
    commands:
      - runScript: ../_scripts/./add-balance.js
`
    );
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /state-changing runScript.*add-balance\.js.*globally.*found 2/i.test(message)));
  });
});

test('semantic review rejects non-static or escaping runScript targets', async (t) => {
  const invalidTargets = [
    ['dynamic variable', '${SCRIPT_PATH}'],
    ['absolute path', '/tmp/add-balance.js'],
    ['repository escape', '../../../../outside.js'],
    ['missing script', '../_scripts/missing-semantic-review.js'],
    ['non-JavaScript extension', '../_scripts/add-balance.yaml'],
    ['URL', 'https://example.invalid/add-balance.js']
  ];

  for (const [name, invalidTarget] of invalidTargets) {
    await t.test(name, () => {
      withFixture(({ flowPath, specPath }) => {
        replaceRunScriptTarget(
          { specPath, flowPath },
          '../_scripts/add-balance.js',
          invalidTarget
        );

        assert.ok(errors(reviewFlow({ specPath, flowPath }))
          .some((message) => /runScript target.*static relative \.js path.*repository.*flows/i.test(message)));
      });
    });
  }
});

test('semantic review rejects a runScript symlink whose canonical target escapes flows', () => {
  const outsideDirectory = mkdtempSync(path.join(REPO_ROOT, '.semantic-flow-review-outside-'));
  const outsideScript = path.join(outsideDirectory, 'outside.js');
  writeFileSync(outsideScript, 'throw new Error("must not execute");\n');
  try {
    withFixture(({ directory, flowPath, specPath }) => {
      symlinkSync(outsideScript, path.join(directory, 'escape.js'));
      replaceRunScriptTarget(
        { specPath, flowPath },
        '../_scripts/add-balance.js',
        'escape.js'
      );

      assert.ok(errors(reviewFlow({ specPath, flowPath }))
        .some((message) => /runScript target.*static relative \.js path.*repository.*flows/i.test(message)));
    });
  } finally {
    rmSync(outsideDirectory, { recursive: true, force: true });
  }
});

test('external dependency inspection records valid and invalid child runScript bodies with provenance', () => {
  withFixture(({ directory, flowPath }) => {
    const childPath = attachExternalChild(
      { directory, flowPath },
      `- runScript: ../_scripts/save-booked-time.js
- runFlow:
    commands:
      - runScript:
          file: invalid.js
`
    );

    const graph = inspectExternalRunFlowDependencies(readFileSync(flowPath, 'utf8'), { flowPath });
    assert.ok(Array.isArray(graph.runScripts), 'dependency inspection must return runScript records');
    const externalRunScripts = graph.runScripts.filter((record) => record.sourceKind === 'external');
    assert.equal(externalRunScripts.length, 2);
    assert.deepEqual(externalRunScripts.map((record) => record.rawValue), [
      '../_scripts/save-booked-time.js',
      { file: 'invalid.js' }
    ]);
    assert.deepEqual(externalRunScripts.map((record) => record.chain), [[], ['runFlow']]);
    for (const record of externalRunScripts) {
      assert.equal(record.sourceKind, 'external');
      assert.equal(record.flowPath, realpathSync(childPath));
      assert.match(record.displayPath, /child\.yaml$/);
    }
  });
});

test('semantic review rejects a required state-changing script invoked by an external child', () => {
  withFixture(({ directory, flowPath, specPath }) => {
    attachExternalChild(
      { directory, flowPath },
      '- runScript: ../_scripts/./add-balance.js\n'
    );

    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) =>
      /external runFlow dependency.*child\.yaml.*state-changing runScript.*add-balance\.js.*top-level/i.test(message)
    ));
  });
});

test('semantic review rejects invalid external child runScript targets', async (t) => {
  const cases = [
    ['dynamic target', '- runScript: ${SCRIPT_PATH}\n'],
    ['missing target', '- runScript: ../_scripts/missing-child-script.js\n'],
    ['non-JavaScript target', '- runScript: ../_scripts/save-booked-time.yaml\n'],
    ['escaping target', '- runScript: ../../../../outside.js\n'],
    ['non-scalar payload', '- runScript:\n    file: ../_scripts/save-booked-time.js\n']
  ];

  for (const [name, childSource] of cases) {
    await t.test(name, () => {
      withFixture(({ directory, flowPath, specPath }) => {
        attachExternalChild({ directory, flowPath }, childSource);

        assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) =>
          /external runFlow dependency.*child\.yaml.*runScript target.*static relative \.js path.*flows/i.test(message)
        ));
      });
    });
  }
});

test('semantic review rejects an external child runScript symlink escape', () => {
  const outsideDirectory = mkdtempSync(path.join(REPO_ROOT, '.semantic-child-script-outside-'));
  const outsideScript = path.join(outsideDirectory, 'outside.js');
  writeFileSync(outsideScript, 'throw new Error("must not execute");\n');
  try {
    withFixture(({ directory, flowPath, specPath }) => {
      symlinkSync(outsideScript, path.join(directory, 'child-escape.js'));
      attachExternalChild({ directory, flowPath }, '- runScript: child-escape.js\n');

      assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) =>
        /external runFlow dependency.*child\.yaml.*runScript target.*canonical target escapes.*flows/i.test(message)
      ));
    });
  } finally {
    rmSync(outsideDirectory, { recursive: true, force: true });
  }
});

test('semantic review allows a valid non-contract script in an external child', () => {
  withFixture(({ directory, flowPath, specPath }) => {
    attachExternalChild(
      { directory, flowPath },
      '- runScript: ../_scripts/save-booked-time.js\n'
    );

    assert.deepEqual(errors(reviewFlow({ specPath, flowPath })), []);
  });
});

test('an external pure guard does not satisfy the required top-level guard occurrence', () => {
  withFixture(({ directory, flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- runScript: ../_scripts/require-test-phone.js\n',
      ''
    );
    writeFileSync(flowPath, source);
    attachExternalChild(
      { directory, flowPath },
      '- runScript: ../_scripts/require-test-phone.js\n'
    );

    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) =>
      /require-test-phone\.js.*top-level.*found 0/i.test(message)
    ));
  });
});

test('automation cardinality rejects a duplicate fully specified nested command', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '            - tapOn:\n                text: "OK"',
      '            - tapOn:\n                text: "OK"\n            - tapOn:\n                text: "OK"'
    );
    writeFileSync(flowPath, source);

    const reviewErrors = errors(reviewFlow({ specPath, flowPath }));
    assert.ok(reviewErrors.some((message) => /text="OK".*retry > runFlow.*found 2/i.test(message)));
  });
});

test('automation cardinality respects intentional duplicate requirements', () => {
  withFixture(({ flowPath, specPath }) => {
    const requirement = '{"command":"runScript","value":"../_scripts/add-balance.js"}';
    updateSpecAndHeader({ specPath, flowPath }, (spec) => spec.replace(requirement, `${requirement},${requirement}`));
    const source = readFileSync(flowPath, 'utf8')
      .replace(
        '- runScript: ../_scripts/add-balance.js\n',
        '- runScript: ../_scripts/add-balance.js\n- runScript: ../_scripts/add-balance.js\n'
      );
    writeFileSync(flowPath, source);

    assert.deepEqual(errors(reviewFlow({ specPath, flowPath })), []);
  });
});

test('fresh launch state rejects a missing clear-state launch', () => {
  withFixture(({ flowPath, specPath }) => {
    const original = readFileSync(flowPath, 'utf8');
    const launch = '- launchApp:\n    clearState: true\n';
    writeFileSync(flowPath, original.replace(launch, ''));

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /Launch State.*fresh.*top-level.*launchApp.*clearState.*true/i.test(message)));
  });
});

test('fresh launch state rejects clearState false', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace('clearState: true', 'clearState: false');
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /Launch State.*fresh.*top-level.*launchApp.*clearState.*true/i.test(message)));
  });
});

test('fresh launch state rejects a clear-state launch nested in a conditional', () => {
  withFixture(({ flowPath, specPath }) => {
    const launch = '- launchApp:\n    clearState: true\n';
    const source = readFileSync(flowPath, 'utf8').replace(launch, `- runFlow:
    when:
      visible:
        text: "Never visible"
    commands:
      - launchApp:
          clearState: true
`);
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /Launch State.*fresh.*top-level.*launchApp.*clearState.*true/i.test(message)));
  });
});

test('fresh launch state rejects a clear-state launch after a UI command', () => {
  withFixture(({ flowPath, specPath }) => {
    const launch = '- launchApp:\n    clearState: true\n';
    const source = readFileSync(flowPath, 'utf8').replace(launch, `- tapOn: "Before launch"
${launch}`);
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /Launch State.*fresh.*top-level.*launchApp.*clearState.*true/i.test(message)));
  });
});

test('fresh launch state allows an approved canonicalized pure guard before clear-state launch', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- launchApp:\n    clearState: true\n- runScript: ../_scripts/require-test-phone.js',
      '- runScript: ../_scripts/./require-test-phone.js\n- launchApp:\n    clearState: true'
    );
    writeFileSync(flowPath, source);

    assert.deepEqual(errors(reviewFlow({ specPath, flowPath })), []);
  });
});

test('fresh launch state rejects an unapproved script before clear-state launch', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- launchApp:\n    clearState: true\n',
      '- runScript: ../_scripts/save-booked-time.js\n- launchApp:\n    clearState: true\n'
    );
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /Launch State.*fresh.*only.*pure guard.*precede/i.test(message)));
  });
});

test('fresh launch state rejects a state-changing contract script before clear-state launch', () => {
  withFixture(({ flowPath, specPath }) => {
    const launch = '- launchApp:\n    clearState: true\n';
    const source = readFileSync(flowPath, 'utf8')
      .replace('- runScript: ../_scripts/add-balance.js\n', '')
      .replace(launch, `- runScript: ../_scripts/./add-balance.js
${launch}`);
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /Launch State.*fresh.*only.*pure guard.*precede/i.test(message)));
  });
});

test('keep launch state does not require a clear-state launch', () => {
  withFixture(({ flowPath, specPath }) => {
    updateSpecAndHeader(
      { specPath, flowPath },
      (spec) => spec.replace('| Launch State | fresh |', '| Launch State | keep |')
    );
    const source = readFileSync(flowPath, 'utf8').replace('- launchApp:\n    clearState: true\n', '');
    writeFileSync(flowPath, source);

    assert.deepEqual(errors(reviewFlow({ specPath, flowPath })), []);
  });
});

test('semantic review rejects a root hard wait command', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '# AC-006: final booked session is visible',
      '- wait: 1000\n# AC-006: final booked session is visible'
    );
    writeFileSync(flowPath, source);

    assert.ok(errors(reviewFlow({ specPath, flowPath }))
      .some((message) => /hard `wait`.*forbidden/i.test(message)));
  });
});

test('semantic review allows condition-based Maestro wait commands', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '# AC-006: final booked session is visible',
      '- waitForAnimationToEnd:\n    timeout: 3000\n# AC-006: final booked session is visible'
    );
    writeFileSync(flowPath, source);

    assert.deepEqual(errors(reviewFlow({ specPath, flowPath })), []);
  });
});

test('semantic review rejects a self-referential YAML alias before command traversal', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- runScript: ../_scripts/require-test-phone.js',
      `- &recursive
  runFlow:
    commands:
      - *recursive
- runScript: ../_scripts/require-test-phone.js`
    );
    writeFileSync(flowPath, source);

    let reviewErrors;
    assert.doesNotThrow(() => {
      reviewErrors = errors(reviewFlow({ specPath, flowPath }));
    });
    assert.ok(reviewErrors.some((message) => /alias.*disabled/i.test(message)));
  });
});

test('semantic review rejects wrong app/header identity, target, and final outcome', () => {
  withFixture(({ directory, flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8');
    const cases = [
      ['wrong app id', source.replace('appId: com.example.app', 'appId: com.other.app'), /appId/i, flowPath],
      ['wrong header path', source.replace(/# spec: \S+/, '# spec: specs/wrong.md'), /header spec path/i, flowPath],
      ['wrong header version', source.replace('version:1.0.0', 'version:9.9.9'), /header spec version/i, flowPath],
      ['wrong header sha', source.replace(/sha256:[a-f0-9]{64}/, `sha256:${'0'.repeat(64)}`), /header sha256/i, flowPath],
      ['wrong target', source, /target flow file/i, path.join(directory, 'wrong-target.yaml')],
      ['wrong final outcome', source.replace('text: ".*Session with.*"\n', 'text: ".*Wrong outcome.*"\n'), /final assertion/i, flowPath]
    ];
    for (const [, candidate, expected, candidatePath] of cases) {
      writeFileSync(candidatePath, candidate);
      assert.ok(errors(reviewFlow({ specPath, flowPath: candidatePath })).some((message) => expected.test(message)), candidate);
    }
  });
});

test('semantic review rejects malformed automation contracts', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(specPath, 'utf8').replace('"requiredCommands"', '"requiredCommandz"');
    writeFileSync(specPath, source);
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /automation/i.test(message)));
  });
});

test('semantic review requires each data-case salient in an assertVisible selector', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace('text: ".*Your session is booked for.*"', 'text: ".*Different confirmation.*"');
    writeFileSync(flowPath, source);
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /salient.*assertVisible/i.test(message)));
  });
});

test('semantic review requires the drift header before every other command-document line', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace('---\n# spec:', '---\n# unrelated comment\n# spec:');
    writeFileSync(flowPath, source);
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /first non-blank line after.*---/i.test(message)));
  });
});

test('semantic review rejects retry ceilings above Allowed Retries even outside automation requirements', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace('# AC-006: final booked session is visible', '- retry:\n    maxRetries: 999\n    commands:\n      - tapOn: "irrelevant"\n# AC-006: final booked session is visible');
    writeFileSync(flowPath, source);
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /maxRetries.*999.*Allowed Retries.*1/i.test(message)));
  });
});

test('semantic review rejects detached, stacked, and out-of-order AC labels', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8');

    writeFileSync(flowPath, source.replace('# AC-006: final booked session is visible\n', '').replace(/\n$/, '\n# AC-006: detached\n'));
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /AC-006.*following top-level command/i.test(message)));

    writeFileSync(flowPath, source.replace('# AC-001: launch the app', '# AC-001: launch the app\n# AC-002: stacked').replace('# AC-002: send the required message', '# continuation'));
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /stacked.*AC-001.*AC-002/i.test(message)));

    writeFileSync(flowPath, source.replace('# AC-001: launch the app', '# AC-002: launch the app').replace('# AC-002: send the required message', '# AC-001: send the required message'));
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /AC command groups.*spec order/i.test(message)));
  });
});

test('staged candidate can declare the logical target while normal review rejects its physical path', () => {
  withFixture(({ directory, flowPath, specPath }) => {
    const stagedPath = path.join(directory, '.flow.candidate.yaml');
    writeFileSync(stagedPath, readFileSync(flowPath, 'utf8'));
    assert.ok(errors(reviewFlow({ specPath, flowPath: stagedPath })).some((message) => /Target Flow File/i.test(message)));
    assert.deepEqual(errors(reviewFlow({
      specPath,
      flowPath: stagedPath,
      expectedTargetPath: flowPath,
      enforcePhysicalTarget: false
    })), []);
  });
});

test('lint and semantic review reject nested visible as an assertVisible selector payload', () => {
  withFixture(({ flowPath, specPath }) => {
    const source = readFileSync(flowPath, 'utf8').replace(
      '- assertVisible:\n    text: ".*Your session is booked for.*"',
      '- assertVisible:\n    visible:\n      text: ".*Your session is booked for.*"'
    );
    writeFileSync(flowPath, source);
    assert.ok(lintMaestroFlow(source, { flowPath }).issues.some((message) => /assertVisible.*selector payload/i.test(message)));
    assert.ok(errors(reviewFlow({ specPath, flowPath })).some((message) => /salient.*assertVisible/i.test(message)));
  });
});

test('lint rejects empty and structurally invalid direct assertion selectors', () => {
  for (const assertion of [
    '- assertVisible: ""',
    '- assertVisible:\n    text: {}',
    '- assertVisible:\n    text:\n      nested: invalid',
    '- assertNotVisible:\n    id: []',
    '- assertVisible:\n    index: -1'
  ]) {
    const source = `appId: com.example.app\n---\n${assertion}\n`;
    assert.ok(
      lintMaestroFlow(source).issues.some((message) => /assert(?:Not)?Visible.*selector payload/i.test(message)),
      assertion
    );
  }
});
