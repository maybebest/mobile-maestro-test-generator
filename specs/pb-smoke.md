# Flow: PsychicBook launch smoke

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-SMOKE-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P0 |
| Test Type | smoke |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/smoke/pb-smoke.yaml |
| Tags | generated smoke |
| Generation Mode | single |

## User Story
As a release gatekeeper, I want the PsychicBook app to cold-launch to its onboarding screen, so that I know the build installs and starts.

## Preconditions
- Emulator booted; PsychicBook installed (`APK_PATH=…/app-stage-pb.apk`, appId `net.psychicbook.app`).

## Out-of-scope
- Any interaction past the first onboarding screen.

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
| RULE-001 | A fresh launch reaches the onboarding screen | launchApp | The "Select from the Best Advisors" onboarding is visible |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | launch | Onboarding screen is visible | Cold-launch smoke |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "action": "launch" }, "expected": { "result": "Onboarding screen is visible", "salient": "Select from the Best Advisors" }, "notes": "Cold-launch smoke" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| onboardingMarker | Select from the Best Advisors | First onboarding slide heading |

## Network
- none

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp | app (fresh) | n/a | Onboarding shown | onboarding heading visible |
| 2 | AC-001 | assertVisible | onboarding heading | n/a | Onboarding is visible | "Select from the Best Advisors" visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: On a fresh launch, the onboarding screen "Select from the Best Advisors" is visible.

## Selector Hints
- Flutter view; use `text:` selectors. The heading is exposed as the accessibility label "Select from the Best Advisors" (rendered on two lines but matchable by its first line).

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document (`net.psychicbook.app`).
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated smoke`).
- Label the step group with its AC id (`# AC-001:`).
- End with exactly one final `assertVisible` for the onboarding marker.

## Notes
- PsychicBook staging app (net.psychicbook.app), the mobile sibling of the playwright web reference. Onboarding carousel is the first screen on a fresh launch.
