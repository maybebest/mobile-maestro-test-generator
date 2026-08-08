# Flow: PsychicBook Chats → All advisors → Advisors list

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-ALLADVISORS-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P2 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-chats-all-advisors.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a new user, after starting a free chat I want to leave it, open the Chats tab, and use the "All advisors" shortcut, so that I land back on the Advisors list on the default "All" category.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- Each run registers a FRESH random account (unique phone `415${RUN_NUM}` + email `qa.${RUN_ID}@example.com`); staging accepts code `1234`.

## Out-of-scope
- The advisor's reply or any booking/payment.
- Category switching.
- Asserting the "All" chip's *selected* visual state — the app marks the active category by colour only and exposes no selected-state to automation (every category chip reports `selected=false`). The test instead verifies the navigation contract: the "All advisors" shortcut leaves the Chats screen and loads the Advisors list with the "All" chip shown (the default landing).

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | per-test (fresh account each run) |
| Allowed Retries | 0 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | new-user | standard |

## Includes
- flows/_screens/pb-fresh-login.yaml (fresh random register + login)

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | Exiting a chat returns to the Chats tab | back from chat → Chats | n/a |
| RULE-002 | The "All advisors" shortcut leaves the Chats screen and opens the Advisors list on the default "All" category | tap All advisors → Advisors list ("All" chip shown, Chats-only "All advisors" button gone) | n/a |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | Start a free chat, exit, Chats tab, All advisors | Left Chats; Advisors list loaded on the default "All" category (chip shown, cards loaded) | Pure UI |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "freeChat": true, "exit": "system-back", "shortcut": "All advisors" }, "expected": { "result": "Left Chats; Advisors list loaded on default All category", "salient": "Advisors" }, "notes": "Pure UI; no admin/agent API. The All chip's selected visual state is not assertable (colour-only)." }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| (none) | | pure navigation; no inputs needed |

## Network
- none (pure UI; no admin/agent API needed).

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | runFlow | pb-fresh-login | n/a | Fresh account; Advisors list | "Start free chat" visible |
| 2 | AC-001 | tapOn (index 0) | 1st advisor | n/a | Free chat opens | "Type your message here…" visible |
| 3 | AC-002 | pressKey Back | system back | n/a | Back on Chats tab | "All advisors" visible |
| 4 | AC-002 | tapOn (point) | bottom-nav chat icon | n/a | Stays on Chats tab | "All advisors" visible |
| 5 | AC-003 | tapOn (point) | All advisors button | n/a | Leaves Chats; Advisors list opens | "Advisors" title visible |
| 6 | AC-003 | assertVisible / assertNotVisible | Advisors list | n/a | Advisors list loaded on default "All"; Chats left | "Advisors" + "Start free chat" + "All\\s*" visible, "All advisors" not |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | Tap "All advisors" by its text label | No-op (label is hoisted to the full-screen root view; tap lands on dead screen-center) |

## Acceptance Criteria
- AC-001: A fresh random account registers, lands on Advisors, and opens a free chat with the first advisor.
- AC-002: The Android system back button exits the chat to the Chats tab; the chat icon keeps that tab active.
- AC-003: Tapping the "All advisors" button leaves the Chats screen and opens the Advisors list on the default "All" category — the "Advisors" title and advisor cards load and the "All" chip is shown, while the Chats-only "All advisors" button is gone. (The chip's selected visual state is colour-only and not assertable, so selection is verified via the navigation contract + chip presence, not an attribute.)

## Selector Hints
- Exit the chat with `pressKey: Back` — the advisor's auto-greeting fires a heads-up notification that covers the header back arrow, so a coordinate tap on the arrow is timing-dependent; system back is deterministic.
- The bottom-nav chat icon (Chats tab, 2nd of 5) is icon-only at `32%,96%` (with `# selector-policy:exception`). The five nav tabs sit at y≈96%: Home 14%, Chats 32%, Advisors 50%, Sessions 67%, Settings 85%.
- The "All advisors" button's accessibility label is hoisted to the full-screen root view (`bounds=[0,0][1080,2337]`), so a `text:` tap lands on dead screen-center and does nothing. Tap the button by coordinate (`50%,89%`, bottom-center above the nav bar) with `# selector-policy:exception`.
- Maestro matches `text:` as a FULL-STRING regex. The Advisors category chips wrap onto two lines, so their accessibility labels contain a newline ("All\n", "Love &\nrelationships", "Tarot\nreadings", "Psychic\nreadings", "Life\nquestions") — a plain `text: "Tarot readings"` will NOT match. Use clean single-word matchers: "Advisors" (screen title) and "Start free chat" (cards), and "All\\s*" for the "All" chip (the trailing `\s*` absorbs its newline).
- Assert the falsifiable state transition rather than always-present elements: after the tap, `assertNotVisible: "All advisors"` proves we left the Chats screen (the button is Chats-only), and `assertVisible: "Advisors"` proves the Advisors list loaded.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document (`net.psychicbook.app`).
- Add the drift header comment as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC id.
- End with assertions proving the navigation transition: the Advisors list loaded ("Advisors" + "Start free chat" + "All\\s*" visible) and the Chats screen was left ("All advisors" not visible).

## Notes
- VERIFIED END-TO-END on the emulator (3/3 stable, fresh account each run): system-back reliably returns to Chats; the "All advisors" text tap is a confirmed no-op (root-view label spans the whole screen); the `50%,89%` coordinate tap reliably opens the Advisors list (default "All" category).
- The five category chips are accessibility-identical (all `selected=false`, same class, no resource-id); the active one is distinguished by colour only, which Maestro cannot read. Hence the test does not — and cannot — assert the chip's selected state; it asserts the navigation contract (left Chats + Advisors list loaded + "All" chip present) instead.
