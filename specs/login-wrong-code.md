# Flow: Passwordless login rejects a wrong code

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-LOGINNEG-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | auto |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/login-wrong-code.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a security stakeholder, I want a wrong verification code to be rejected, so that an incorrect code never grants authenticated access.

## Preconditions
- Emulator booted; app installed (`npm run mobile:up`).
- `${TEST_EMAIL}` is injected at runtime (Maestro `-e`); the correct code is 1234, so 9999 is wrong.

## Out-of-scope
- The happy path (covered by FLOW-CHATLOGIN-001).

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
| RULE-001 | A wrong verification code denies access | code != 1234 | The user is returned to the sign-in screen and is not authenticated |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | email=${TEST_EMAIL}; code=9999 | Access denied; returned to the sign-in screen | Wrong code |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "email": "${TEST_EMAIL}", "code": "9999" }, "expected": { "result": "Access denied; returned to the sign-in screen", "salient": "Just One More Step" }, "notes": "Wrong code must not authenticate" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| email | ${TEST_EMAIL} | injected at runtime |
| wrongCode | 9999 | deliberately incorrect (correct is 1234) |
| signInMarker | Just One More Step | shown when not authenticated |

## Network
- none

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp + funnel | guest chat -> sign-in -> email | ${TEST_EMAIL} | Verification screen reached | Verify your email visible |
| 2 | NEG-001 | inputText | Verification code | 9999 | Wrong code rejected | returns to browse |
| 3 | NEG-001 | assertVisible | text: "Just One More Step" | n/a | Returned to browse, not authenticated | Home visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | An incorrect verification code (9999) is entered | Access is denied; the user is returned to the sign-in screen and the authenticated messages list is not shown |

## Acceptance Criteria
- AC-001: The sign-in funnel reaches the verification screen ("Verify your email") after submitting `${TEST_EMAIL}`.

## Selector Hints
- Funnel labels are exact: "Chat Now", "Get started", "Passwordless Email Login", "Send Login Link".
- The messages icon and chat message field are unlabeled (coordinate taps with `# selector-policy:exception`).
- The email field sits below "Sign In with Google" (relative selector).
- Post-rejection marker: `text: "Just One More Step"`. The app shows NO explicit error message on a wrong code (finding).

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document.
- Add the drift header comment (`# spec: ... sha256:...`) as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC/NEG id.
- End with exactly one final `assertVisible` proving the user was not authenticated (Home shown).

## Notes
- "Dark - Girlfriend Experience" Flutter app (com.darkgfe). FINDING: a wrong code (and an invalid email) silently returns the user to the sign-in screen with no error message — poor UX and hard to assert positively; this test asserts the security outcome (no access) instead.
