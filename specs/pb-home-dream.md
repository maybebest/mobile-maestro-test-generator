# Flow: PsychicBook Home Dream Book request

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-HOME-DREAM-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-home-dream.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a new user, I want to create a Dream Book request from Home, so that the app records my dream and routes it to a dream interpreter.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- The flow registers a fresh random account and reveals bottom navigation with `flows/_screens/pb-fresh-login-with-nav.yaml`.

## Out-of-scope
- Waiting for the eventual expert push notification or final AI/expert interpretation.
- Sharing to story, sharing externally, or assessment buttons.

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
| RULE-001 | Home exposes Dream Book entry | Home -> Get your dream interpretation | n/a |
| RULE-002 | Dream Book opens a dream entry form | Dream Book card -> My Dream form | n/a |
| RULE-003 | Entering text enables interpretation request | non-empty dream -> Get Interpretation enabled | Empty text keeps request unavailable |
| RULE-004 | Requesting interpretation creates a dream detail state | Get Interpretation -> dream detail with interpreter | n/a |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | Dream text: `river dream locked door` | Dream detail shows Dream, Interpretation, and Dream Interpreter | Do not wait for final expert response |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "dream": "river dream locked door" }, "expected": { "result": "Dream detail is created and routed to an interpreter", "salient": "Dream Interpreter" }, "notes": "The final interpretation can arrive later through push/chat, so the stable assertion is the created detail/interpreter state." }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| dreamText | river dream locked door | Short deterministic text |

## Network
- App staging backend creates the dream interpretation request.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | runFlow | pb-fresh-login-with-nav | n/a | Fresh user reaches Chats with bottom nav | All advisors visible |
| 2 | AC-001 | tapOn | Home bottom nav | n/a | Home opens | Get your dream interpretation visible |
| 3 | AC-002 | tapOn | Tell me your dreams card | n/a | Dream Book opens | Welcome to Dream Book visible |
| 4 | AC-002 | tapOn | dream input card | n/a | My Dream form opens | My Dream visible |
| 5 | AC-003 | inputText | dream text field | river dream locked door | Get Interpretation becomes enabled | characters remaining visible |
| 6 | AC-004 | tapOn | Get Interpretation | n/a | Dream detail opens | Dream Interpreter visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: A fresh random account can open Home and see the Dream Book entry module.
- AC-002: The Dream Book overview opens and the dream entry form is reachable.
- AC-003: Entering dream text updates the character counter and enables Get Interpretation.
- AC-004: Tapping Get Interpretation creates a dream detail page with Dream, Interpretation, and Dream Interpreter content.

## Selector Hints
- Home and Dream Book card labels are multiline ImageView labels; use DOTALL regex such as `.*Tell me your dreams.*`.
- Bottom navigation labels appear in hierarchy but are not reliably tappable by Maestro; use the known Home coordinate (`14%,96%`) with a selector-policy exception.
- The My Dream input exposes hint text `Tell me your dreams`; if a text selector is flaky, tap inside the field area with a justified coordinate exception.
- Hide the keyboard before tapping Get Interpretation so the button is not covered.
- Do not tap To story, Share, or Assess; those can invoke external/system surfaces.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with `appId: net.psychicbook.app`.
- Add the drift header comment as the first line after `---`.
- Declare tags equal to `generated regression`.
- Label each step group with its AC id.
- End with an assertion that Dream Interpreter is visible.

## Notes
- Verified on the emulator: Dream Book opens from Home, the form changes from `0/1000` to remaining characters after input, Get Interpretation creates a dream detail page, and the final expert interpretation may arrive asynchronously later via notification/chat.
- Candidate negative follow-up: empty dream text should keep Get Interpretation disabled.
