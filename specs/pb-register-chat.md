# Flow: PsychicBook phone registration then chat

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-REG-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P0 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-register-chat.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a new user, I want to register with my phone number and complete my profile, so that I can start a free chat with an advisor and send a message.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- The staging backend accepts verification code `1234` for any phone number.
- A UNIQUE phone number is generated per run (so each run is a brand-new account).

## Out-of-scope
- The advisor's reply; payment/booking.

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | per-test |
| Allowed Retries | 3 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | guest | standard |

## Includes
- none

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | Phone + code 1234 + profile creates an account that can chat | phone + `1234` + name/email/DOB | The advisors list and chat become available |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | phone=415XXXXXXX (unique); code=1234; name=denys; email=${TEST_EMAIL}; dob=01.01.1991; message=50 chars | The sent message appears in the chat | Happy-path registration + chat |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "phone": "415XXXXXXX", "code": "1234", "name": "denys", "email": "${TEST_EMAIL}", "dob": "01.01.1991", "message": "Hello advisor I would love a short career readings" }, "expected": { "result": "Sent message is visible in the chat", "salient": "Hello advisor I would love a short career readings" }, "notes": "Message is exactly 50 characters" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| code | 1234 | deterministic staging verification code |
| name | denys | profile name |
| email | ${TEST_EMAIL} | injected at runtime |
| dob | 01.01.1991 | format XX.XX.XXXX |
| message | Hello advisor I would love a short career readings | exactly 50 characters |

## Network
- none

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp + arrow | landing -> phone | n/a | Phone entry shown | "Enter your phone number" visible |
| 2 | AC-002 | inputText + Continue | Phone field | 415XXXXXXX | Verification shown | "Verify your phone number" visible |
| 3 | AC-002 | inputText | Verification code | 1234 | Registration shown | "Create New Account" visible |
| 4 | AC-003 | inputText x3 + Continue | Name / Email / DOB | denys / ${TEST_EMAIL} / 01.01.1991 | Account created | advisors list shown |
| 5 | AC-004 | tapOn | Start free chat | n/a | Chat opens | message field shown |
| 6 | AC-005 | inputText + send-arrow tap | Message field | 50-char message | Message sent | message bubble visible and composer clears |
| 7 | AC-005 | assertVisible | sent message + composer | n/a | Message is in the chat and no longer only in the input | message text + `Type your message here…` visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: From the landing screen, the proceed arrow opens phone entry ("Enter your phone number").
- AC-002: A phone number + Continue reaches verification, and code 1234 reaches "Create New Account".
- AC-003: Name, email, and date of birth + Continue create the account and show the advisors list.
- AC-004: "Start free chat" opens a chat with an advisor (message field visible).
- AC-005: A 50-character message sent in the chat appears in the conversation.

## Selector Hints
- Text fields are tappable by their HINT via `text:` (e.g. "Enter your phone number", "Name", "Email", "Date of Birth", "Type your message here…").
- Buttons by label: "Continue", "Start free chat".
- The landing arrow and the OTP field have NO label — coordinate taps with `# selector-policy:exception`.
- Generate a unique phone with inline JS: `415${Math.floor(Math.random() * 9000000 + 1000000)}`.
- Send the message with the footer send arrow (`point: "94%,92%"` with a selector-policy exception). `pressKey: Enter` does not send on current builds and can false-pass by leaving the message text in the composer.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document (`net.psychicbook.app`).
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC id.
- End with exactly one final `assertVisible` for the sent message.
- Only the unlabeled arrow/OTP may use coordinate taps, each justified by `# selector-policy:exception`.

## Notes
- PsychicBook staging app (net.psychicbook.app). Registration is phone-based; a unique phone per run keeps each run a brand-new account (deterministic). The message is exactly 50 characters.
