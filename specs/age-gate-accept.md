# Flow: Accept age gate and reach home

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-AGEGATE-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | auto |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/age-gate-accept.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a verified adult user, I want to confirm I am 18 or older on the age gate, so that I reach the home experience.

## Preconditions
- Emulator booted; app installed; appId resolved (`npm run mobile:up`).

## Out-of-scope
- Any interaction beyond reaching the home screen.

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
| RULE-001 | Confirming 18+ dismisses the age gate and reveals the home experience | tap "Yes, I’m 18+" | The Home navigation is visible |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | confirm=Yes, I’m 18+ | Home screen is visible | Adult confirmation happy path |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "confirm": "Yes, I’m 18+" }, "expected": { "result": "Home screen is visible", "salient": "Home" }, "notes": "Adult confirmation happy path" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| ageGateQuestion | Are You 18 Years or Older? | First-screen heading |
| confirmButton | Yes, I’m 18+ | Adult confirmation control |
| homeMarker | Home | Visible navigation label after confirmation |

## Network
- none

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp | app (fresh) | n/a | Age gate shown | age-gate question visible |
| 2 | AC-001 | assertVisible | text: "Are You 18 Years or Older?" | n/a | Age gate is visible | age-gate question visible |
| 3 | AC-002 | tapOn | text: "Yes, I’m 18+" | n/a | Age gate dismissed | navigation advances |
| 4 | AC-002 | assertVisible | text: "Home" | n/a | Home screen is visible | Home navigation visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: On a fresh launch, the age-verification screen showing "Are You 18 Years or Older?" is visible.
- AC-002: Confirming "Yes, I’m 18+" dismisses the age gate and the Home screen ("Home") is visible.

## Selector Hints
- First screen is a Flutter view; use `text:` selectors (no resource-ids for content).
- Age gate: `text: "Are You 18 Years or Older?"`; confirm button: `text: "Yes, I’m 18+"`.
- Home screen marker: `text: "Home"` (navigation label revealed after confirmation).
- Never use index or point/coordinate selectors.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document.
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC id (`# AC-001:`, `# AC-002:`).
- End with exactly one final `assertVisible` for the Home marker.
- Ground every selector in the UI discovery evidence; never invent ids/text.

## Notes
- "Dark - Girlfriend Experience" Flutter app (com.darkgfe). Age gate → Home after confirming 18+.
