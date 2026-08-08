# Flow: <flow name>

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-XXX-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | smoke |
| Platform | android |
| App Id | auto |
| Launch State | fresh |
| Initial Screen | <optional inferred screen label, e.g. landing> |
| Deep Link | none |
| Target Flow File | flows/smoke/<flow-name>.yaml |
| Tags | generated smoke |
| Generation Mode | single |

## User Story
As a <user>, I want to <action>, so that <business value>.

## Preconditions
- Emulator booted; app installed; appId resolved (`npm run mobile:up`).

## Out-of-scope
- <what this spec does NOT cover>

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | per-test |
| Allowed Retries | 0 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | guest | standard |

## Includes
- none

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | <rule> | <condition> | <observable result> |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | <inputs> | <expected> | <notes> |

## Data Cases as JSON

`automation` is optional per data case. When present, static review validates it as a
fail-closed executable contract:

- `requiredCommands` is a non-empty ordered sequence matched against the flow's depth-first
  Maestro command walk. Each entry has a supported `command`, plus an optional exact scalar
  `value` or selector/condition `text` (not both). A fully specified entry (one with `value`,
  `text`, `maxRetries`, or `timeout`) also has exact cardinality; repeat an identical requirement when the
  command must execute more than once.
- `within` is an exact enclosing-command chain, such as `["retry", "runFlow"]`. Omitting it
  means exactly `[]` (a top-level command), never any depth. `maxRetries` is allowed only on a
  `retry` entry and is exact. `timeout` is allowed only on `extendedWaitUntil` or
  `waitForAnimationToEnd`, is a positive integer in milliseconds, and is exact.
- `finalAssertion` is required whenever `automation` exists and must be exactly
  `{ "command": "assertVisible", "text": "<exact selector>" }`; the flow's last top-level
  command must match it exactly.

Malformed automation contracts and missing/reordered required commands are review errors.

```json
[{ "caseId": "DC-001", "inputs": {}, "expected": { "result": "<expected>", "salient": "<visible outcome>" }, "automation": { "requiredCommands": [{ "command": "assertVisible", "text": "<visible outcome>" }], "finalAssertion": { "command": "assertVisible", "text": "<visible outcome>" } }, "notes": "" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| <name> | <value> | <notes> |

## Network
- none

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp | app | n/a | First screen visible | <text> visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | <scenario> | <expected> |

## Acceptance Criteria
- AC-001: <criterion>.

## Selector Hints
- Prefer `id:` from a stable resource-id when one exists.
- Use `text:` (visible / accessibility label) when no stable id exists. Flutter screens usually expose text only.
- Never use index or point/coordinate selectors.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document.
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags.
- Label each step group with its AC id in a `# AC-00X:` comment.
- End with exactly one final `assertVisible` proving the business outcome.
- Ground every selector in the UI discovery evidence; never invent ids/text.

## Notes
- <assumptions / context>
