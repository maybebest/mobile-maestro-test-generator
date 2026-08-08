# Flow: PsychicBook login, chat, API top-up + chat-assign, then book & pay a session

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-BOOK-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Initial Screen | landing |
| Deep Link | none |
| Target Flow File | flows/regression/pb-book-session.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As an existing PsychicBook user, I want to start a free chat, get my balance topped up and my chat assigned to an advisor (both via the admin/agent API), then book and pay for a session, so that I see the booking confirmation in the chat.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- An EXISTING account; `TEST_PHONE` logs into it and its UUID == `PB_DEFAULT_USER_ID` (so the API top-up + chat-assign target the logged-in user).
- Staging accepts verification code `1234`.
- `MAESTRO_FORWARD` forwards the admin + agent + default vars (see `.env.example`) so the runScripts get them.

## Out-of-scope
- New-account registration; the real payment provider screen; the advisor's reply.

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | shared-account |
| Allowed Retries | 3 |

The flow-wide ceiling preserves the existing message-send recovery. For the `Book Now` →
`Book session` transition, after its initial attempt, only one recovery retry (`maxRetries: 1`)
may conditionally dismiss the transient
`.*something went wrong.*` modal through `OK`, re-tap `Book Now`, and wait for `.*Book session.*`.

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | existing-user | standard |

## Includes
- none

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | A topped-up user whose chat is assigned to an advisor can book a session | login + `addBalance(100)` + `assignChat` | Booking time-slots appear and a session can be booked + paid |
| RULE-002 | Chat assignment gates slot availability | `assignChat` success | If no times appear at booking, the chat assignment failed |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | phone=${TEST_PHONE}; code=1234; message=1 sentence; balance=+${BALANCE_AMOUNT}; assign user→expert | "your session is booked for …" appears in the chat | Happy path; balance + assignment via API |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "phone": "${TEST_PHONE}", "code": "1234", "message": "Hello advisor I would love a short reading today", "balance": "${BALANCE_AMOUNT}" }, "expected": { "result": "Booking confirmation visible in chat", "salient": "Your session is booked for" }, "automation": { "requiredCommands": [{ "command": "runScript", "value": "../_scripts/require-test-phone.js" }, { "command": "inputText", "value": "Hello advisor I would love a short reading today" }, { "command": "runScript", "value": "../_scripts/add-balance.js" }, { "command": "runScript", "value": "../_scripts/assign-chat.js" }, { "command": "retry", "maxRetries": 1 }, { "command": "runFlow", "text": ".*something went wrong.*", "within": ["retry"] }, { "command": "tapOn", "text": "OK", "within": ["retry", "runFlow"] }, { "command": "tapOn", "text": "Book Now", "within": ["retry"] }, { "command": "extendedWaitUntil", "text": ".*Book session.*", "within": ["retry"] }, { "command": "tapOn", "text": ".*Book session.*" }, { "command": "assertVisible", "text": ".*Your session is booked for.*" }, { "command": "assertVisible", "text": ".*Session with.*Jane Marriott.*" }], "finalAssertion": { "command": "assertVisible", "text": ".*Session with.*Jane Marriott.*" } }, "notes": "Balance + chat-assignment done via the admin/agent API runScripts" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| phone | ${TEST_PHONE} | existing account phone (forwarded; PII out of the flow) |
| code | 1234 | deterministic staging verification code |
| message | Hello advisor I would love a short reading today | one sentence typed into the chat |
| balance | ${BALANCE_AMOUNT} | credited via add-balance.js (100) |

## Network
- `add-balance.js` runScript: admin login (`/auth/oauth/token`) + `POST /admin-v3/user/{PB_DEFAULT_USER_ID}/balance/inc`.
- `assign-chat.js` runScript: agent login (`/auth/oauth/token`) + `PUT /profile/agent/{PB_AGENT_UUID}/assign?userUuid=…&expertUuid=…`.
- Both run via Maestro `runScript`, not in the app.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp + phone + code | login | ${TEST_PHONE} / 1234 | Logged into existing account | advisors list shown |
| 2 | AC-002 | tapOn | Start free chat | n/a | Chat opens | message field shown |
| 3 | AC-002 | inputText + Enter | message field | one sentence | Message appears in chat | message text visible |
| 4 | AC-003 | runScript | add-balance.js | +${BALANCE_AMOUNT} | Balance credited (HTTP 200) | step does not throw |
| 5 | AC-003 | runScript | assign-chat.js | user→expert | Chat assigned (HTTP 2xx) | step does not throw |
| 6 | AC-004 | bounded retry (`maxRetries: 1`) | Book Now | n/a | After the initial attempt, dismiss the transient error modal through OK before the one recovery retry; booking sheet opens with time-slots | "Book session" CTA shown |
| 7 | AC-004 | (auto) | closest date + time | n/a | Closest slot auto-selected | slot highlighted (times are dynamic) |
| 8 | AC-004 | tapOn | Book session | n/a | Session booked AND paid (no separate Pay step) | confirmation appears |
| 9 | AC-005 | assertVisible | booking confirmation in chat | n/a | "Your session is booked for …" visible | confirmation text visible |
| 10 | AC-006 | copyTextFrom + runScript | save booked time | n/a | Booked time/date saved (output) | save-booked-time.js logs it |
| 11 | AC-006 | tapOn | chat back arrow | n/a | Chat closes; bottom nav visible | — |
| 12 | AC-006 | tapOn | bottom-nav Calendar icon | n/a | "My Sessions" calendar opens | "My Sessions" visible |
| 13 | AC-006 | assertVisible | booked session on calendar | n/a | Booked session listed | "Session with … Jane Marriott" visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | Admin/agent API returns non-2xx | The runScript throws; the flow step fails (no false pass) |
| NEG-002 | No time-slots appear at booking | Chat assignment (step 5) failed; booking cannot proceed |

## Acceptance Criteria
- AC-001: An existing phone + code 1234 logs into the existing account and reaches the advisors list.
- AC-002: "Start free chat" opens a chat and a one-sentence message appears in it.
- AC-003: The API runScripts credit `${BALANCE_AMOUNT}` and assign the user's chat to the expert (both HTTP 2xx); a non-2xx fails the step.
- AC-004: "Book Now" opens the booking sheet; after the initial attempt, exactly one recovery retry may dismiss the transient "something went wrong" modal through "OK" before re-tapping "Book Now" and waiting for "Book session". The closest slot is auto-selected; "Book session" books AND pays in one step (deducts from balance — there is no separate Pay button).
- AC-005: After booking, the chat shows "Your session is booked for …".
- AC-006: The booked time is saved; closing the chat and opening the Calendar tab ("My Sessions") shows the booked session ("Session with … Jane Marriott"). (The chat-confirmation time and the calendar render in different timezones on staging, so the check is the session's presence on the calendar, not an exact-time string match; the saved time is recorded for the test log.)

## Selector Hints
- Phone field by hint `text: "Enter your phone number"`; button `text: "Continue"`. Free chat `text: "Start free chat"`; message field hint `text: "Type your message here…"` (grounded in pb-register-chat).
- The landing arrow and OTP field have NO label — coordinate taps with `# selector-policy:exception`.
- **UNVERIFIED (needs an emulator discovery pass — `npm run ai:ui:discover`):** the existing-login landing marker, "Book Now", the date/time picker, "Book Session", "Pay", and the "your session is booked for …" confirmation. These are best-effort placeholders pending on-device evidence.
- Maestro matches `text:` as a regex — assert the confirmation as `.*your session is booked for.*`.
- The Book Now transition has the narrower bound `maxRetries: 1`, with conditional `.*something went wrong.*` → `OK` dismissal before `Book Now`, then a bounded wait for `.*Book session.*`.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document (`net.psychicbook.app`).
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC id.
- Do the balance top-up via `- runScript: ../_scripts/add-balance.js` and the chat assignment via `- runScript: ../_scripts/assign-chat.js`, both AFTER the chat message and BEFORE "Book Now".
- For the Book Now transition, use one `retry` block with `maxRetries: 1`; its ordered commands are conditional `.*something went wrong.*` → `OK` dismissal, `tapOn: "Book Now"`, then bounded wait for `.*Book session.*`.
- End with exactly one final `assertVisible` tied to AC-006 and matching a `Session with …` card in My Sessions.
- Only the unlabeled arrow/OTP may use coordinate taps, each justified by `# selector-policy:exception`.

## Notes
- VERIFIED END-TO-END on the Android emulator (Flow Passed). Reuses the admin/agent API solution:
  `add-balance.js` mirrors `addBalance`, `assign-chat.js` mirrors `assignChat` (agent OAuth login + PUT
  .../assign) — both confirmed live; balance shows on the booking screen and slots appear after assignment.
- Chat assignment is what makes booking slots available; no "Book session" CTA means it failed (RULE-002).
- `TEST_PHONE` logs into an existing phone account (the app prepends +1) whose UUID == `PB_DEFAULT_USER_ID`,
  and which the captured expert (`PB_DEFAULT_EXPERT_UUID`) validly assigns to. An existing account lands on
  the "Chats" list; a brand-new one is registered via the "Create New Account" form (both handled).
- Booking time-slots are dynamic (they shift with the clock); the flow relies on the auto-selected closest
  slot rather than a hardcoded time. "Book session" books AND pays (no separate Pay step).
