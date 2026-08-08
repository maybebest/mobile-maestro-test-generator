# Flow: Successful Paid Session Booking in PsychicBook

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | NEEDS_REVIEW |
| Spec Version | NEEDS_REVIEW |
| Owner | NEEDS_REVIEW |
| Priority | NEEDS_REVIEW |
| Test Type | NEEDS_REVIEW |
| Platform | android |
| App Id | auto |
| Launch State | fresh |
| Target Flow File | NEEDS_REVIEW |
| Tags | NEEDS_REVIEW |
| Review Status | ai-draft |

## User Story

As an existing PsychicBook staging user, I want to book and pay for the closest available session with an expert, so that the booking is confirmed in the chat and displayed in My Sessions.

## Preconditions

- The Android app is installed and connected to the staging environment.
- Existing staging-user phone `${TEST_PHONE}` is available.
- Verification code `1234` is valid.
- The user is associated with `${PB_DEFAULT_USER_ID}`.
- Approved runtime API variables for balance top-up and expert assignment are available.
- An expert chat exists or the user is eligible to start a free chat.
- Credentials, tokens, and personal data are supplied through approved runtime variables and are not committed to the flow.

## Out-of-scope

- Verifying the exact booked date or time.
- Comparing the displayed time between the chat and My Sessions.
- Manually selecting a booking slot.
- Validating timezone conversion behavior.
- NEEDS_REVIEW

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | NEEDS_REVIEW |
| Data Isolation | NEEDS_REVIEW |
| Allowed Retries | NEEDS_REVIEW |
| Hard Waits | prohibited |
| Dynamic Time Assertions | prohibited |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| NEEDS_REVIEW | existing staging user | NEEDS_REVIEW |

## Includes

- `add-balance.js`
- `assign-chat.js`
- Additional includes: NEEDS_REVIEW

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | The authenticated app user must be the staging user associated with `${PB_DEFAULT_USER_ID}`. | authenticated user UUID = `${PB_DEFAULT_USER_ID}` | Fail before API preparation or booking if the identities do not match. |
| RULE-002 | Balance top-up and expert assignment must complete successfully. | `200 <= API status < 300` | Any non-2xx response fails the test. |
| RULE-003 | Booking requires an available slot after the chat is assigned to an expert. | booking CTA visible after assignment | Absence of available slots or the booking CTA fails the test. |
| RULE-004 | The closest available slot selected automatically by the app must be used. | selected slot = automatically selected closest available slot | The generated flow must not tap or select a slot manually. |
| RULE-005 | Activating `Book session` books and pays for the session. | booking action = booking + payment | Failure to complete the paid booking fails the test. |
| RULE-006 | Booking validation is time-agnostic because chat and calendar timezones may differ. | exact time comparison = disabled | A time mismatch must not fail the test when the booking confirmation and session card are present. |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | `${TEST_PHONE}`, code `1234`, existing expert chat, booking message, successful balance top-up, successful expert assignment | The automatically selected session is booked and paid; confirmation appears in chat; a session card appears in My Sessions. | Use the existing-chat branch when it is available. |
| DC-002 | `${TEST_PHONE}`, code `1234`, no existing expert chat, free-chat entry, booking message, successful balance top-up, successful expert assignment | The automatically selected session is booked and paid; confirmation appears in chat; a session card appears in My Sessions. | Start a free chat only when an existing chat is unavailable. |

## Data Cases as JSON

```json
[
  {
    "caseId": "DC-001",
    "inputs": {
      "phone": "${TEST_PHONE}",
      "verificationCode": "1234",
      "userId": "${PB_DEFAULT_USER_ID}",
      "chatEntryMode": "existing-chat",
      "message": "Hello advisor I would love a short reading today",
      "slotSelection": "automatically-selected-closest-available"
    },
    "expected": {
      "apiPreparation": "success",
      "booking": "booked-and-paid",
      "chatConfirmation": "visible",
      "mySessionsCard": "visible"
    },
    "notes": "Do not assert an exact booking time."
  },
  {
    "caseId": "DC-002",
    "inputs": {
      "phone": "${TEST_PHONE}",
      "verificationCode": "1234",
      "userId": "${PB_DEFAULT_USER_ID}",
      "chatEntryMode": "free-chat-fallback",
      "message": "Hello advisor I would love a short reading today",
      "slotSelection": "automatically-selected-closest-available"
    },
    "expected": {
      "apiPreparation": "success",
      "booking": "booked-and-paid",
      "chatConfirmation": "visible",
      "mySessionsCard": "visible"
    },
    "notes": "Use this branch only when an existing chat is unavailable."
  }
]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| Test phone | `${TEST_PHONE}` | Existing staging user; supply at runtime. |
| Verification code | `1234` | Staging confirmation code. |
| User ID | `${PB_DEFAULT_USER_ID}` | Must identify the same user authenticated on the device. |
| Chat message | `Hello advisor I would love a short reading today` | Send exactly as specified. |
| Balance API variables | NEEDS_REVIEW | Supply through approved runtime variables. |
| Assignment API variables | NEEDS_REVIEW | Supply through approved runtime variables. |
| Assigned expert | NEEDS_REVIEW | Must have an available booking slot. |
| Booking slot | automatically selected closest available slot | Never select manually. |
| Post-test cleanup | NEEDS_REVIEW | The booked session changes persistent staging state. |

## Network

- Execute balance preparation through `add-balance.js`.
- Execute expert-chat assignment through `assign-chat.js`.
- Staging API endpoint details: NEEDS_REVIEW.
- Every API helper must fail closed on a non-2xx response.
- Do not log credentials, authorization headers, tokens, or personal data.
- Network mocking policy: NEEDS_REVIEW.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | Launch with cleared application state | PsychicBook app | fresh state | The initial authentication journey is visible. | Ground the initial-screen assertion in current UI discovery. |
| 2 | AC-001 | Authenticate | Phone and verification-code controls | `${TEST_PHONE}`, `1234` | The existing staging user is authenticated. | Assert a discovered post-login screen anchor. |
| 3 | AC-001 | Open an existing expert chat or start a free chat when none is available | Expert chat | n/a | The chat composer is visible. | Ground both conditional branches in current UI discovery. |
| 4 | AC-001 | Send message | Chat composer | `Hello advisor I would love a short reading today` | The message is sent to the expert chat. | Assert the sent message using discovered hierarchy evidence. |
| 5 | AC-002 | Execute API balance top-up | `add-balance.js` | Approved runtime API variables | Balance preparation completes with a 2xx response. | Script must throw on any non-2xx response. |
| 6 | AC-002 | Execute API expert assignment | `assign-chat.js` | `${PB_DEFAULT_USER_ID}` and approved runtime API variables | The chat is assigned successfully with a 2xx response. | Script must throw on any non-2xx response. |
| 7 | AC-003 | Open the booking form | `Book Now` | n/a | The booking form loads. | Confirm the visible label through current UI discovery. |
| 8 | AC-003 | Verify booking availability without selecting a slot | Booking form | automatically selected closest available slot | `Book session` is visible and the automatically selected slot remains unchanged. | Assert the discovered booking CTA; do not interact with the slot grid. |
| 9 | AC-004 | Activate booking | `Book session` | n/a | The session is booked and paid. | Use the discovered booking CTA selector. |
| 10 | AC-005 | Verify booking confirmation | Chat | dynamic confirmation beginning with `Your session is booked for` | A booking confirmation appears in the chat. | Match the stable confirmation text without asserting the dynamic date or time. |
| 11 | AC-006 | Leave the chat and open My Sessions | Android back navigation and `My Sessions` | n/a | My Sessions is visible. | Ground navigation and destination anchors in current UI discovery. |
| 12 | AC-006 | Verify the booked session | My Sessions | dynamic session card beginning with `Session with` | The newly booked session is displayed as a session card. | Final assertion must match the session-card label without asserting an exact time. |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | `add-balance.js` receives any non-2xx response. | Fail immediately; do not continue to booking. |
| NEG-002 | `assign-chat.js` receives any non-2xx response. | Fail immediately; do not continue to booking. |
| NEG-003 | No available booking slot exists or `Book session` does not appear. | Fail the test; do not attempt manual slot selection. |
| NEG-004 | Booking confirmation does not appear after activating `Book session`. | Fail the test. |
| NEG-005 | The booked session card does not appear in My Sessions. | Fail the test. |

## Acceptance Criteria

- AC-001: From a fresh application state, the existing staging user authenticates with `${TEST_PHONE}` and code `1234`, enters an expert chat, and sends the specified message.
- AC-002: Balance top-up and expert assignment complete successfully, and every API response is 2xx.
- AC-003: The booking form opens and displays `Book session` with the closest available slot selected automatically.
- AC-004: Activating `Book session` successfully books and pays for the session without manual slot selection.
- AC-005: A dynamic confirmation beginning with `Your session is booked for` appears in the chat without requiring an exact time match.
- AC-006: After leaving the chat and opening My Sessions, a dynamic card beginning with `Session with` is visible.

## Selector Hints

- Ground every selector in current UI-discovery hierarchy evidence.
- Do not invent resource IDs, accessibility labels, relative selectors, or text values.
- Confirm the visible labels `Book Now`, `Book session`, `My Sessions`, `Your session is booked for …`, and `Session with …` through UI discovery before using them.
- Treat dynamic confirmation and session-card labels as full-string, regex-aware text and avoid matching an exact date, time, or expert name.
- Prefer discovered semantic text or accessibility labels.
- Use a coordinate, point, index, or other fallback selector only when discovery proves that no semantic selector exists and include the required reviewed selector-policy exception.
- Do not copy selectors from an AI response without matching hierarchy evidence.

## Generated Test Requirements

- Output exactly one Maestro YAML flow with an `appId` configuration document.
- Launch the application with cleared state.
- Add the exact spec path, version, and SHA-256 drift header as the first line after `---`.
- Declare flow-level `tags:` exactly equal to the Metadata Tags value.
- Label each step group with its corresponding AC ID.
- Use only selectors grounded in bound UI-discovery evidence.
- Authenticate the device user represented by `${TEST_PHONE}` and ensure it matches `${PB_DEFAULT_USER_ID}` before API preparation.
- Keep API credentials and personal data in approved runtime variables.
- Execute `add-balance.js` and `assign-chat.js` in the specified order after entering the chat.
- Fail closed on any non-2xx API response.
- Do not tap or otherwise manually select a booking slot.
- Do not use hard waits.
- Use only bounded, observable-state synchronization when required.
- Handle transient chat-header interference without weakening assertions or increasing flow-level retries.
- Assert the chat confirmation without matching an exact date or time.
- End with exactly one final `assertVisible` tied to AC-006 and proving that a `Session with …` card is present in My Sessions.
- Run spec validation, AI review, the static gate, and spec-drift verification before acceptance.
- Do not claim device acceptance unless the Maestro execution and JUnit verdict satisfy the repository gate.

## Notes

- Booking slots are dynamic.
- Chat confirmation and My Sessions may display different timezones.
- The ellipsis in expected labels represents dynamic content and is not literal text.
- The expert name and session time must not be hard-coded.
- Cleanup of the created paid session is NEEDS_REVIEW.
- Metadata values marked `NEEDS_REVIEW` require human review before generation or acceptance.
