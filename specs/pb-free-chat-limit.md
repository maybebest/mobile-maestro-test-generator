# Flow: PsychicBook free-chat quota — 3 free chats then paid

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-FREECHAT-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-free-chat-limit.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a new user, I want to use my free chats with three different advisors, so that after the third (with a long-enough message) the app stops offering free chat and requires a paid session.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- Each run registers a FRESH random account (unique phone `415${RUN_NUM}` + email `qa.${RUN_ID}@example.com`); staging accepts code `1234`.

## Out-of-scope
- The advisor's reply; the paid booking flow itself (covered by pb-book-session).

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | per-test (fresh account each run) |
| Allowed Retries | 3 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | new-user | standard |

## Includes
- flows/_screens/pb-fresh-login.yaml (fresh random register + login)
- flows/_screens/pb-free-chat-once.yaml (send a 40+ char message, return to Advisors)

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | A user gets 3 free chats, each with a DIFFERENT advisor and a 40+ char message | 3 × (distinct advisor + message ≥ 40 chars) | After the 3rd, free chat is no longer offered |
| RULE-002 | Only 40+ character messages count toward the quota | message length ≥ 40 | Shorter messages do not consume a free chat |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | 3 free chats, 3 different advisors (nth pick), 48-char message each | "Start free chat" gone; advisors show "Book a session" at $/min | Quota exhausted |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "chats": 3, "distinctAdvisors": true, "messageChars": 48 }, "expected": { "result": "Free chat no longer offered; paid Book a session shown", "salient": "Book a session" }, "notes": "Each free chat uses a different advisor and a 40+ char message" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| message | Hello advisor I would love a short reading today | 48 chars (>= 40 required) |
| chats | 3 | one per distinct advisor |

## Network
- none (pure UI; no admin/agent API needed).

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | runFlow | pb-fresh-login | n/a | Fresh account; Advisors list | "Start free chat" visible |
| 2 | AC-002 | tapOn (index 0) + runFlow | 1st advisor | 48-char message | 1st free chat used | back on Advisors |
| 3 | AC-002 | tapOn (index 1) + runFlow | 2nd advisor | 48-char message | 2nd free chat used | back on Advisors |
| 4 | AC-002 | tapOn (index 2) + runFlow | 3rd advisor | 48-char message | 3rd free chat used | back on Advisors |
| 5 | AC-003 | assertVisible / assertNotVisible | Advisors list | n/a | Free chat gone; paid "Book a session" + $/min | "Book a session" + "/min" visible, "Start free chat" not |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | A free chat message < 40 chars | Does not consume a free chat (quota not reached) |
| NEG-002 | The 3 chats reuse the same advisor | Quota not reached; free chat still offered |

## Acceptance Criteria
- AC-001: A fresh random account registers and lands on the Advisors list with "Start free chat".
- AC-002: Three free chats are used, each with a DIFFERENT advisor (the Nth advisor on the Nth iteration) and a 40+ character message.
- AC-003: After the 3rd, free chat is no longer offered — advisors show "Book a session" at a per-minute price, and "Start free chat" is gone.

## Selector Hints
- Advisor cards share one "Start free chat" label, so select the Nth by `index` (justified with `# selector-policy:exception`). The list re-fetches on return and can briefly re-order, so `extendedWaitUntil "Start free chat"` AND `waitForAnimationToEnd` before each pick — otherwise two picks can hit the same advisor and the quota never exhausts.
- Sending the message: `pressKey: Enter` does NOT send on current builds; send via the footer send arrow (icon-only ImageView, centre ≈ `94%,92%`) and retry until the sent bubble appears. Don't assert `"Type your message here…"` after typing — that placeholder disappears once text is entered. (Handled in `pb-free-chat-once.yaml`.)
- Chat exit uses the Android system back button (`pressKey: Back`); the bottom-nav advisors icon is icon-only (coordinate tap with `# selector-policy:exception`).
- Maestro matches `text:` as a full-match DOTALL regex — assert the paid state as `.*Book a session.*` and the cost as `.*/min.*`.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document (`net.psychicbook.app`).
- Add the drift header comment as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC id.
- End with exactly one final `assertVisible` proving free chat is replaced by the paid CTA.

## Notes
- VERIFIED END-TO-END on the emulator. The free-chat quota counts only DISTINCT advisors with 40+ char messages that are actually SENT (via the footer send arrow — Enter no longer sends). The Nth-index pick + a load-wait + `waitForAnimationToEnd` settle hits 3 different advisors; without the settle the advisors list can occasionally re-order between chats and two picks collide on one advisor (quota then never exhausts).
