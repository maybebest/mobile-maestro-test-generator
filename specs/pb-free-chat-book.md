# Flow: PsychicBook existing login, free chat, API balance top-up, then book

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-CHATBOOK-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-free-chat-book.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As an existing PsychicBook user, I want to log in, start a free chat, and book a paid session, so that I can confirm booking works once my balance is topped up. The balance is added out-of-band via the admin API (`scripts/lib/admin-api.mjs` → `addBalance`), mirrored in-flow by `flows/_scripts/add-balance.js`.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- An EXISTING account exists; `TEST_PHONE` logs into it and its UUID equals `PB_DEFAULT_USER_ID` (so the balance top-up credits the same account that is logged in).
- Staging accepts verification code `1234`.
- `MAESTRO_FORWARD` includes `TEST_PHONE,BALANCE_AMOUNT,PB_ADMIN_USERNAME,PB_ADMIN_PASSWORD,PB_DEFAULT_USER_ID` so the runScript receives them.

## Out-of-scope
- New-account registration (covered by `pb-register-chat`).
- The advisor's reply; payment provider screens.

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | shared-account |
| Allowed Retries | 0 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | existing-user | standard |

## Includes
- none

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | A logged-in user with a topped-up balance can book a session | existing login + `addBalance(100)` | The booking action ("Book Now") is available and confirms |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | phone=${TEST_PHONE}; code=1234; balance=+${BALANCE_AMOUNT} via API | Free chat opens, balance credited, booking confirmed | Existing account; balance added out-of-band |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "phone": "${TEST_PHONE}", "code": "1234", "balance": "${BALANCE_AMOUNT}" }, "expected": { "result": "Booking confirmed after free chat + balance top-up" }, "notes": "Existing login; balance credited via admin API runScript" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| phone | ${TEST_PHONE} | existing account phone (forwarded; PII out of the flow) |
| code | 1234 | deterministic staging verification code |
| balance | ${BALANCE_AMOUNT} | amount credited via the admin API (100) |
| userId | ${PB_DEFAULT_USER_ID} | admin-API top-up target = the logged-in account |

## Network
- `POST /auth/oauth/token` (password grant, Basic client auth) — admin login for the top-up.
- `POST /admin-v3/user/{PB_DEFAULT_USER_ID}/balance/inc` — credits `${BALANCE_AMOUNT}`.
- Both run inside `flows/_scripts/add-balance.js` (Maestro `runScript`), not in the app.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp + arrow | landing -> phone | n/a | Phone entry shown | "Enter your phone number" visible |
| 2 | AC-001 | inputText + Continue | Phone field | ${TEST_PHONE} | Verification shown | "Verify your phone number" visible |
| 3 | AC-001 | inputText | Verification code | 1234 | Logged into existing account | advisors list shown ("Start free chat" reachable) |
| 4 | AC-002 | tapOn | Start free chat | n/a | Chat opens | message field shown |
| 5 | AC-003 | runScript | add-balance.js | +${BALANCE_AMOUNT} | Balance credited (HTTP 200) | step does not throw |
| 6 | AC-004 | tapOn | Book Now | n/a | Booking confirmed | confirmation visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | Admin API returns non-2xx | runScript throws; the flow step fails (no false pass) |

## Acceptance Criteria
- AC-001: An existing phone + code 1234 logs into the existing account and reaches the advisors list.
- AC-002: "Start free chat" opens a chat with an advisor (message field visible).
- AC-003: The admin-API runScript credits `${BALANCE_AMOUNT}` to `${PB_DEFAULT_USER_ID}` (HTTP 200); a non-2xx fails the step.
- AC-004: "Book Now" books a session and shows a confirmation.

## Selector Hints
- Phone field tappable by hint `text: "Enter your phone number"`; button `text: "Continue"`.
- Free chat button `text: "Start free chat"` (grounded in `pb-register-chat`).
- The landing arrow and OTP field have NO label — coordinate taps with `# selector-policy:exception`.
- **UNVERIFIED (needs an emulator discovery pass — `npm run ai:ui:discover`):** the existing-login landing marker, and the post-chat "Book Now" label + its confirmation text. These are best-effort placeholders pending on-device evidence.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document (`net.psychicbook.app`).
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC id.
- Perform the balance top-up via `- runScript: ../_scripts/add-balance.js` between the free-chat and booking steps.
- End with exactly one final `assertVisible` proving the booking outcome.
- Only the unlabeled arrow/OTP may use coordinate taps, each justified by `# selector-policy:exception`.

## Notes
- The balance top-up reuses the admin-API solution (`addBalance`) but, because Maestro flows
  cannot import node modules, `flows/_scripts/add-balance.js` re-implements the two calls
  (getToken + balance/inc) with Maestro's `http`. The OAuth token request uses
  `application/x-www-form-urlencoded` (verified to return 200) instead of the panel's multipart.
- Existing login + booking selectors need one on-device discovery pass to confirm/heal; the
  API step is the verified, reusable core.
