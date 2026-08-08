# Flow: Age gate blocks under-18

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-AGEGATE-002 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | auto |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/age-gate-under18.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a minor, when I declare I am under 18 on the age gate, I should be blocked from using the app.

## Preconditions
- Emulator booted; app installed (`npm run mobile:up`).

## Out-of-scope
- Any in-app behaviour (the under-18 path never enters the app).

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
| RULE-001 | Declaring under 18 blocks access | tap "No, I’m Under 18" | The app exits and never reaches the home experience |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | choose=No, I’m Under 18 | Access is blocked (app exits) | Minor cannot enter |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "choose": "No, I’m Under 18" }, "expected": { "result": "Access is blocked; the app exits to the launcher" }, "notes": "Negative: under-18 is denied entry" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| ageGateQuestion | Are You 18 Years or Older? | First-screen heading |
| declineButton | No, I’m Under 18 | Under-18 declaration |
| confirmButton | Yes, I’m 18+ | Must NOT remain after declining |

## Network
- none

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp | app (fresh) | n/a | Age gate shown | age-gate question visible |
| 2 | AC-001 | assertVisible | text: "Are You 18 Years or Older?" | n/a | Age gate visible | question visible |
| 3 | NEG-001 | tapOn | text: "No, I’m Under 18" | n/a | App exits / blocks | confirm button no longer visible |
| 4 | NEG-001 | assertNotVisible | text: "Yes, I’m 18+" | n/a | The age gate (and app) is dismissed | confirm button gone |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | The user selects "No, I’m Under 18" | The app exits to the launcher; the age gate is no longer shown and Home is never reached |

## Acceptance Criteria
- AC-001: On a fresh launch, the age-verification screen "Are You 18 Years or Older?" is visible.

## Selector Hints
- Flutter view; use `text:` selectors. Decline: `text: "No, I’m Under 18"`; confirm: `text: "Yes, I’m 18+"`.
- The block is observable as the app exiting (the age gate's confirm button is no longer visible). Avoid asserting launcher-specific elements (device-coupled).

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document.
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC/NEG id (`# AC-001:`, `# NEG-001:`).
- End with exactly one final `assertNotVisible` proving the block.

## Notes
- "Dark - Girlfriend Experience" Flutter app (com.darkgfe). Selecting under-18 closes the app (returns to the Android launcher).
