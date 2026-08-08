# Flow: App launch smoke (age gate)

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-SMOKE-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P0 |
| Test Type | smoke |
| Platform | android |
| App Id | auto |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/smoke/app-smoke.yaml |
| Tags | generated smoke |
| Generation Mode | single |

## User Story
As a new user, I want the app to launch and present the age-verification screen, so that I can confirm the app starts correctly before any other flow runs.

## Preconditions
- Emulator booted; app installed; appId resolved (`npm run mobile:up`).

## Out-of-scope
- Completing age verification and any downstream screens.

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
| RULE-001 | A fresh launch presents the age gate before any content | launchApp (clearState) | The age-verification question is visible |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | n/a | Age-verification screen is visible | Cold launch happy path |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": {}, "expected": { "result": "Age-verification screen is visible", "salient": "Are You 18 Years or Older?" }, "notes": "Cold launch happy path" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| ageGateQuestion | Are You 18 Years or Older? | Visible heading on first screen |

## Network
- none

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp | app (fresh) | n/a | App starts | first screen renders |
| 2 | AC-001 | assertVisible | Age-gate question (text: "Are You 18 Years or Older?") | n/a | Age-verification screen is visible | age-gate question text is visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: On a fresh launch, the age-verification screen showing "Are You 18 Years or Older?" is visible.

## Selector Hints
- The first screen is a Flutter view; selectors must use `text:` from the semantics tree (no resource-ids are exposed for content).
- Assert on the stable heading text `Are You 18 Years or Older?`.
- Never use index or point/coordinate selectors.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document.
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated smoke`).
- Label the step with its AC id in a `# AC-001:` comment.
- End with exactly one final `assertVisible` for the age-gate question text.
- Ground the selector in the UI discovery evidence; never invent ids/text.

## Notes
- App under test is the "Dark - Girlfriend Experience" Flutter app (appId com.darkgfe). The first screen is an age gate.
