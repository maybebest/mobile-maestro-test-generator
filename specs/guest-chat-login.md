# Flow: Guest chat then passwordless email login

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-CHATLOGIN-001 |
| Spec Version | 1.1.0 |
| Owner | aqa-team@example.com |
| Priority | P0 |
| Test Type | regression |
| Platform | android |
| App Id | auto |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/guest-chat-login.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a guest, I want to start a chat then sign in with a passwordless email link, so that I land in the messages list as an authenticated user and the offline auto-reply confirms my message.

## Preconditions
- Emulator booted; app installed (`npm run mobile:up`).
- The staging backend accepts verification code `1234` for the test email, which already has an account (so no profile/name step appears).

## Out-of-scope
- New-account profile setup ("name" + "Let's go"): only appears for a brand-new email, not for the existing test account.

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | shared |
| Allowed Retries | 0 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | guest | standard |

## Includes
- none

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | A guest message triggers the sign-in funnel; passwordless email + code 1234 authenticates an existing account | email + code `1234` | The messages list opens and sending a message yields the offline auto-reply |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | email=${TEST_EMAIL}; code=1234; message=hello! my name is Den | Offline auto-reply is shown | Existing-account happy path |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "email": "${TEST_EMAIL}", "code": "1234", "guestMessage": "Hi there", "message": "hello! my name is Den" }, "expected": { "result": "Offline auto-reply is shown", "salient": "Your message is important to me and I will respond to you when I am back online" }, "notes": "Existing account: no name/Let's go step" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| email | ${TEST_EMAIL} | passwordless login email (existing account) |
| code | 1234 | deterministic staging verification code |
| guestMessage | Hi there | first guest message that triggers sign-in |
| message | hello! my name is Den | authenticated message |
| autoReply | Your message is important to me and I will respond to you when I am back online | offline auto-reply |

## Network
- none

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp | app (fresh) + accept age gate | n/a | Home is shown | Home visible |
| 2 | AC-002 | tapOn | messages icon (bottom-right nav, no label) | n/a | Messages screen | Chat Now visible |
| 3 | AC-002 | tapOn | Chat Now | n/a | Chat opens with a partner | Amber Quinn visible |
| 4 | AC-003 | inputText | Message field | Hi there | Guest message typed | sign-in prompt appears |
| 5 | AC-003 | tapOn | Get started | n/a | Sign-in options shown | Passwordless option visible |
| 6 | AC-004 | tapOn | Passwordless Email Login | n/a | Email entry shown | email field visible |
| 7 | AC-004 | inputText | Email field | ${TEST_EMAIL} | Email entered | email accepted |
| 8 | AC-004 | tapOn | Send Login Link | n/a | Code entry shown | Verify your email visible |
| 9 | AC-005 | inputText | Verification code | 1234 | Login completes | messages list shown |
| 10 | AC-006 | tapOn | conversation in the messages list | n/a | Chat opens | message field visible |
| 11 | AC-006 | inputText | Message field | hello! my name is Den | Message sent | auto-reply shown |
| 12 | AC-006 | assertVisible | offline auto-reply text | n/a | Auto-reply is shown | auto-reply visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: The app opens to the Home screen (age gate accepted on a fresh launch).
- AC-002: The bottom-right messages icon opens the messages screen and "Chat Now" opens a chat with a named partner.
- AC-003: Typing a guest message opens the "Get started" sign-in funnel.
- AC-004: "Passwordless Email Login" accepts ${TEST_EMAIL} and "Send Login Link" reaches code entry ("Verify your email").
- AC-005: Verification code 1234 completes login and the messages list is shown.
- AC-006: Opening the chat and sending "hello! my name is Den" shows the offline auto-reply.

## Selector Hints
- Most controls expose accessibility text — use `text:` (e.g. "Chat Now", "Get started", "Passwordless Email Login", "Send Login Link").
- The bottom-right messages icon and the text inputs (message/email/code) have NO accessibility labels; coordinate taps with a `# selector-policy:exception` comment are the only option.
- Match labels exactly (case-sensitive): "Get started", "Passwordless Email Login", "Send Login Link".

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document.
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC id (`# AC-00X:`).
- End with exactly one final `assertVisible` for the auto-reply text.
- Only the unlabeled icon/inputs may use coordinate taps, each justified by `# selector-policy:exception`.

## Notes
- "Dark - Girlfriend Experience" Flutter app (com.darkgfe). Guest chat -> passwordless login (code 1234) -> messages list -> auto-reply.
- DEVIATIONS from the original 14-step script (existing account ${TEST_EMAIL}): the "name" + "Let's go" profile step does not appear, and the post-login chat partner is not the guest-chat partner. To exercise the new-account/name path, use a brand-new email.
