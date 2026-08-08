# Flow: PsychicBook paid session booking — framework real-case evaluation

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-BOOK-EVAL-001 |
| Spec Version | 1.1.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Initial Screen | landing |
| Deep Link | none |
| Target Flow File | flows/regression/pb-book-session-framework-eval.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As an existing PsychicBook staging user, I want to book and pay for the closest available session with an expert, so that the booking is confirmed in chat and visible in My Sessions.

## Preconditions
- Emulator booted; PsychicBook installed (net.psychicbook.app).
- ${TEST_PHONE} authenticates an existing staging user whose UUID is ${PB_DEFAULT_USER_ID}.
- `${TEST_LOGIN_CODE}` is configured to the staging verification code `1234`.
- MAESTRO_FORWARD provides `${TEST_PHONE}`, `${TEST_LOGIN_CODE}`, and the approved variables required by require-test-phone.js, add-balance.js, and assign-chat.js.
- The configured expert has at least one available session slot.

## Out-of-scope
- Registering a new account.
- Selecting an exact date or time.
- Comparing the time rendered in chat with the time rendered in My Sessions.
- Cancelling the booked session.
- Testing a real payment-provider surface.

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
The booking-CTA wait is the evidence-backed 8000 ms bound; increasing it does not add a retry.

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | existing-user | standard |

## Includes
- none

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | The UI user must match the API setup target | authenticated user UUID = ${PB_DEFAULT_USER_ID} | require-test-phone.js fails before setup when TEST_PHONE is absent |
| RULE-002 | Balance top-up and chat assignment must succeed | every helper response is 2xx | a helper throws and the flow stops on any non-2xx |
| RULE-003 | Chat assignment gates slot availability | assign-chat.js succeeds before Book Now | missing Book session CTA fails the flow |
| RULE-004 | The closest available slot is selected automatically | no slot-grid interaction | the generated flow must not tap a slot |
| RULE-005 | Book session books and pays in one action | tap Book session | booking confirmation is rendered in chat |
| RULE-006 | Booking validation is time-agnostic | session card present | exact date/time text is not asserted |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | phone=${TEST_PHONE}; code=1234; message=Hello advisor I would love a short reading today; balance=${BALANCE_AMOUNT}; assigned expert=${PB_DEFAULT_EXPERT_UUID} | booking confirmation appears and a Session with … card is visible in My Sessions | existing chat is preferred; free chat is the fallback |

## Data Cases as JSON
```json
[
  {
    "caseId": "DC-001",
    "inputs": {
      "phone": "${TEST_PHONE}",
        "verificationCode": "${TEST_LOGIN_CODE}",
      "message": "Hello advisor I would love a short reading today",
      "balance": "${BALANCE_AMOUNT}",
      "userId": "${PB_DEFAULT_USER_ID}",
      "expertId": "${PB_DEFAULT_EXPERT_UUID}",
      "slotSelection": "automatically-selected-closest-available"
    },
    "expected": {
      "result": "The session is booked and visible in My Sessions",
      "salient": "Session with"
    },
    "automation": {
      "requiredCommands": [
        { "command": "runScript", "value": "../_scripts/require-test-phone.js" },
        { "command": "inputText", "value": "${TEST_PHONE}" },
        { "command": "inputText", "value": "${TEST_LOGIN_CODE}" },
        { "command": "runFlow", "text": "Chats" },
        { "command": "inputText", "value": "Hello advisor I would love a short reading today" },
        { "command": "retry", "maxRetries": 3 },
        { "command": "assertVisible", "text": "Type your message here…" },
        { "command": "runScript", "value": "../_scripts/add-balance.js" },
        { "command": "runScript", "value": "../_scripts/assign-chat.js" },
        { "command": "waitForAnimationToEnd", "timeout": 6000 },
        { "command": "runFlow", "text": "Chats" },
        { "command": "extendedWaitUntil", "text": "Book Now", "within": ["runFlow"], "timeout": 8000 },
        { "command": "retry", "maxRetries": 1 },
        { "command": "runFlow", "text": ".*something went wrong.*", "within": ["retry"] },
        { "command": "tapOn", "text": "OK", "within": ["retry", "runFlow"] },
        { "command": "tapOn", "text": "Book Now", "within": ["retry"] },
        { "command": "extendedWaitUntil", "text": ".*Book session.*", "within": ["retry"], "timeout": 8000 },
        { "command": "tapOn", "text": ".*Book session.*" },
        { "command": "assertVisible", "text": ".*Your session is booked for.*" },
        { "command": "assertVisible", "text": ".*Session with.*" }
      ],
      "finalAssertion": { "command": "assertVisible", "text": ".*Session with.*" }
    },
    "notes": "Do not assert an exact date, time, or advisor name."
  }
]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| phone | ${TEST_PHONE} | existing staging user; runtime-only PII |
| verification code | ${TEST_LOGIN_CODE} | runtime-only value configured to deterministic staging code 1234 |
| message | Hello advisor I would love a short reading today | sent before API setup |
| balance amount | ${BALANCE_AMOUNT} | positive amount used by add-balance.js |
| user UUID | ${PB_DEFAULT_USER_ID} | must match TEST_PHONE account |
| expert UUID | ${PB_DEFAULT_EXPERT_UUID} | assigned by assign-chat.js |

## Network
- runScript ../_scripts/add-balance.js performs the approved admin balance increment and throws on any non-2xx.
- runScript ../_scripts/assign-chat.js performs the approved agent chat assignment and throws on any non-2xx.
- No network response is mocked.
- Credentials, tokens, authorization headers, and PII must not be written to the generated flow or durable logs.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp | PsychicBook | clearState=true | Login journey opens | Select from the Best Advisors visible |
| 2 | AC-001 | runScript + authenticate | login | ${TEST_PHONE}, ${TEST_LOGIN_CODE} | Existing user is authenticated | Chats or Advisors content visible |
| 3 | AC-002 | conditional navigation | existing chat or Start free chat | n/a | Chat composer opens | Type your message here… visible |
| 4 | AC-002 | inputText + send | chat composer | Hello advisor I would love a short reading today | Message appears in chat and leaves the composer | sent text visible, then Type your message here… visible |
| 5 | AC-003 | runScript | ../_scripts/add-balance.js | approved runtime variables | Balance setup succeeds | helper does not throw |
| 6 | AC-003 | runScript + normalize chat state | ../_scripts/assign-chat.js | approved runtime variables | Chat assignment succeeds; if assignment returns to Chats, the assigned chat is reopened | Book Now visible in the active chat |
| 7 | AC-004 | bounded retry (`maxRetries: 1`) | Book Now | n/a | After the initial attempt, dismiss the transient error modal through OK before the one recovery retry; booking sheet opens within 8000 ms | Book session visible |
| 8 | AC-004 | assertVisible | Book session | n/a | Automatically selected slot remains selected | Book session visible |
| 9 | AC-004 | tapOn | Book session | n/a | Session is booked and paid | server confirmation is awaited |
| 10 | AC-005 | assertVisible | chat confirmation | n/a | Your session is booked for … appears | regex without exact time |
| 11 | AC-006 | pressKey Back + navigate | My Sessions | n/a | My Sessions opens | My Sessions visible |
| 12 | AC-006 | assertVisible | booked session card | n/a | New session is listed | final Session with … assertion |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | add-balance.js or assign-chat.js receives a non-2xx response | The helper throws and the flow fails before booking |
| NEG-002 | No available slot exists after assignment | Book session does not appear and the bounded wait fails |

## Acceptance Criteria
- AC-001: From a fresh app state, the existing staging user logs in with ${TEST_PHONE} and `${TEST_LOGIN_CODE}` (configured to 1234).
- AC-002: The user opens an expert chat, sends the specified message, and the composer returns to `Type your message here…`, proving the text left the input.
- AC-003: Balance top-up and chat assignment complete successfully; any non-2xx response fails the flow.
- AC-004: Book Now opens the booking sheet; after the initial attempt, exactly one recovery retry may dismiss the transient "something went wrong" modal through OK before re-tapping Book Now and waiting for Book session. The automatically selected closest slot is booked and paid without slot-grid interaction.
- AC-005: Chat displays a confirmation beginning with Your session is booked for without an exact-time assertion.
- AC-006: My Sessions displays a booked-session card beginning with Session with; this is the final business assertion.

## Selector Hints
- PsychicBook is Flutter: use hierarchy-grounded text selectors with full-string DOTALL regex semantics.
- Prefer stable semantic labels from UI discovery; never invent resource IDs or labels.
- Use patterns such as .*Book session.*, .*Your session is booked for.*, and .*Session with.* only when the corresponding label is supported by current app evidence.
- The landing arrow, OTP field, chat-list row, send icon, and Sessions bottom-navigation icon can be unlabeled. Use a point or index only when repository evidence proves no semantic selector exists, and place a selector-policy:exception comment immediately above it.
- Do not tap the booking slot grid. Its slots are custom-drawn and the closest available slot is already selected.
- A heads-up notification can intercept Book Now, and staging can show a transient `.*something went wrong.*` modal. That transition has the narrower bound `maxRetries: 1`: conditionally dismiss the modal through `OK`, tap Book Now, then wait for `.*Book session.*`.
- `assign-chat.js` can leave the app on `Chats`. After assignment, use `waitForAnimationToEnd` with `timeout: 6000`; conditionally reopen the first assigned chat when `Chats` is visible and require `Book Now` within 8000 ms before entering the booking retry.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with appId net.psychicbook.app.
- Use target flows/regression/pb-book-session-framework-eval.yaml.
- Add the exact spec path/version/hash drift header as the first line after ---.
- Declare tags exactly equal to generated regression.
- Label every command group with its AC ID and reference NEG-001/NEG-002 where their fail-closed behavior is implemented.
- Call ../_scripts/require-test-phone.js before authentication.
- Enter the phone and verification code only through `${TEST_PHONE}` and `${TEST_LOGIN_CODE}`; do not emit the configured code as a YAML literal.
- After the send retry (`maxRetries: 3`), assert `Type your message here…` so an old bubble or still-filled composer cannot satisfy AC-002.
- Call ../_scripts/add-balance.js and then ../_scripts/assign-chat.js after the message is sent and before Book Now.
- After assignment, run `waitForAnimationToEnd` with `timeout: 6000`; if `Chats` is visible, reopen the first assigned chat and wait up to 8000 ms for `Book Now`.
- For the Book Now transition, use one `retry` block with `maxRetries: 1`; its ordered commands are conditional `.*something went wrong.*` → `OK` dismissal, `tapOn: "Book Now"`, then an 8000 ms wait for `.*Book session.*`.
- Do not put credentials, tokens, phone values, UUID values, or API response bodies in YAML literals.
- Do not select an exact booking slot and do not assert an exact time or advisor name.
- Do not use hard waits. Prefer implicit synchronization and bounded observable-state waits.
- End with exactly one final assertVisible tied to AC-006 and matching a Session with … card in My Sessions.

## Notes
- This is a deliberate duplicate used to evaluate the real prompt-to-emulator framework.
- The existing pb-book-session spec and flow are comparison controls and must not be used as the generation target.
- The imported draft remains unchanged as evidence of the current import stage.
- The user explicitly requested trusted-user automation without a separate human-approval gate; this executable spec was checked against the supplied case before generation.
