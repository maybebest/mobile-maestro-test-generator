# Flow: PsychicBook chat message persists after relaunch

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-CHAT-PERSIST-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-chat-persistence.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a user who sent a chat message, I want the chat list to retain the latest message after app relaunch, so that conversations are not lost between sessions.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- The flow registers a fresh random account with `flows/_screens/pb-fresh-login.yaml`.

## Out-of-scope
- Advisor reply correctness.
- Booking, payment, or chat assignment.

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | per-test |
| Allowed Retries | 3 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | new-user | standard |

## Includes
- flows/_screens/pb-fresh-login.yaml

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | A fresh user can start a free chat | Advisors -> Start free chat | n/a |
| RULE-002 | Chat messages must be sent with the footer send arrow | input + send arrow -> composer clears | Enter must not be used as send |
| RULE-003 | Latest chat message remains visible on Chats after relaunch | stopApp + launchApp -> Chats list | n/a |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | Message: `Persistence check message from mobile suite` | Message appears in chat and remains in Chats list after relaunch | Fresh account per run |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "message": "Persistence check message from mobile suite" }, "expected": { "result": "Latest message persists in the Chats list after relaunch", "salient": "Persistence check message from mobile suite" }, "notes": "The composer placeholder is asserted after send to avoid the old false-positive where Enter left text in the input." }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| message | Persistence check message from mobile suite | Deterministic chat text |

## Network
- App staging backend sends/stores the chat message.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | runFlow | pb-fresh-login | n/a | Fresh user lands on Advisors | Start free chat visible |
| 2 | AC-001 | tapOn | first Start free chat | n/a | Chat opens | Type your message here visible |
| 3 | AC-002 | inputText/tapOn | chat composer/send arrow | message | Message is sent and composer clears | message + placeholder visible |
| 4 | AC-003 | pressKey Back | chat | n/a | Chats tab opens | message visible in list |
| 5 | AC-003 | stopApp/launchApp | app | n/a | App restores authenticated state | Chats + message visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: A fresh random account can start a free chat with the first advisor.
- AC-002: A deterministic message is sent via the footer send arrow; the sent text appears and the composer placeholder returns.
- AC-003: After leaving the chat, stopping the app, and launching it again, the Chats list still shows the latest message.

## Selector Hints
- Advisor cards share the same Start free chat label; use `index: 0` with a selector-policy exception.
- `pressKey: Enter` does not send messages on current builds. Hide the keyboard and tap the icon-only send arrow at about `94%,92%`, then assert the composer placeholder returns.
- Opening chat can fire a heads-up push notification; use system Back to leave the chat.
- After relaunch the app usually restores to Chats for an authenticated user; wait for `Chats` and the message.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with `appId: net.psychicbook.app`.
- Add the drift header comment as the first line after `---`.
- Declare tags equal to `generated regression`.
- Label each step group with its AC id.
- End with an assertion that the latest message is visible after relaunch.

## Notes
- Verified manually on the emulator: a sent chat message appears in the Chats list, app relaunch restores authenticated chat state, and using Enter alone is a false-positive risk because it leaves the text in the composer.
- Candidate negative follow-up: pressing Enter should not be accepted as a sent-message proof because current builds leave the text in the composer.
