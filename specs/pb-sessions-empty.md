# Flow: PsychicBook empty Sessions tab

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-SESSIONS-EMPTY-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P2 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-sessions-empty.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a new user with no bookings, I want the Sessions tab to clearly show that no sessions are scheduled.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- The flow registers a fresh random account and reveals bottom navigation with `flows/_screens/pb-fresh-login-with-nav.yaml`.

## Out-of-scope
- Booking a session.
- Cancelling a session.

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | per-test |
| Allowed Retries | 0 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | new-user | standard |

## Includes
- flows/_screens/pb-fresh-login-with-nav.yaml

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | A fresh user has no scheduled sessions | fresh account + Sessions tab | n/a |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | Fresh account, no booking setup | My Sessions title and empty state are visible | Pure UI |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "account": "fresh", "bookedSessions": 0 }, "expected": { "result": "Empty Sessions tab is shown", "salient": "You don't have any scheduled sessions yet" }, "notes": "Booking and cancellation are covered by dedicated flows." }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| account | fresh random | No API booking setup |

## Network
- none beyond normal app bootstrap.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | runFlow | pb-fresh-login-with-nav | n/a | Fresh user reaches Chats with bottom nav | All advisors visible |
| 2 | AC-001 | tapOn | Sessions bottom nav | n/a | Sessions tab opens | My Sessions visible |
| 3 | AC-001 | assertVisible | empty state | n/a | No sessions message is shown | You don't have any scheduled sessions yet |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: A fresh random account can open the Sessions tab and sees "My Sessions" plus "You don't have any scheduled sessions yet".

## Selector Hints
- Bottom navigation labels appear in hierarchy but are not reliably tappable by Maestro; use the known Sessions coordinate (`70%,93%`) with a selector-policy exception.
- The empty state text contains an apostrophe; quote it safely in YAML.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with `appId: net.psychicbook.app`.
- Add the drift header comment as the first line after `---`.
- Declare tags equal to `generated regression`.
- Label the step group with AC-001.
- End with an assertion for the empty-state copy.

## Notes
- Verified on the emulator: a fresh/no-booking user sees the empty My Sessions state.
