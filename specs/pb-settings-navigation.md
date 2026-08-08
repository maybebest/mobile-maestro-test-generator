# Flow: PsychicBook Settings navigation surfaces

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-SETTINGS-NAV-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-settings-navigation.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As an authenticated user, I want Settings entry points to open the expected screens, so that account, support, payment, legal, and language surfaces are reachable.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- The flow registers a fresh random account and reveals bottom navigation with `flows/_screens/pb-fresh-login-with-nav.yaml`.

## Out-of-scope
- Mutating payment methods or launching Google Pay/Add New Card.
- Sending a support message or attaching files.
- Deleting the account, setting a passcode, changing language, or logging out.

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | per-test |
| Allowed Retries | 0 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | authenticated-user | standard |

## Includes
- flows/_screens/pb-fresh-login-with-nav.yaml

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | Settings shows account profile, balance, app version, and entry points | Settings tab | n/a |
| RULE-002 | Privacy and Security opens destructive/security options | tap Privacy and Security | Delete account must not be tapped |
| RULE-003 | Payments opens payment method and history surface | tap Payments | Payment intents must not be launched |
| RULE-004 | Support opens an inbox with message composer | tap Chat with Support | Message must not be sent |
| RULE-005 | Legal and language screens are reachable | Privacy Policy + Languages | Language must not be changed |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | Fresh authenticated user | Settings list and selected subpages open with stable headers | Non-mutating navigation only |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "account": "fresh", "subpages": ["Privacy and Security", "Payments", "Chat with Support", "Privacy Policy", "Languages"] }, "expected": { "result": "Settings subpages are reachable", "salient": "Languages" }, "notes": "The flow intentionally avoids destructive/payment/send/change-language actions." }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| appVersion | 1.0.0-stage | Visible in Settings |

## Network
- Support and legal/payment screens may load app/backend/web content.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | runFlow | pb-fresh-login-with-nav | n/a | Fresh user reaches Chats with bottom nav | All advisors visible |
| 2 | AC-001 | tapOn | Settings bottom nav | n/a | Settings opens | App Version + 1.0.0-stage visible |
| 3 | AC-002 | tapOn/back | Privacy and Security | n/a | Security screen opens | Set Passcode Lock + Delete my account visible |
| 4 | AC-003 | tapOn/back | Payments | n/a | Payments screen opens | Payment Method + Payment History visible |
| 5 | AC-004 | tapOn/back | Chat with Support | n/a | Support inbox opens | Type a message visible |
| 6 | AC-005 | tapOn/back | Privacy Policy | n/a | Legal content opens | Privacy Policy body visible |
| 7 | AC-005 | tapOn | Languages | n/a | Languages screen opens | English + Spanish + Portuguese visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: Settings opens for a fresh authenticated user and shows profile/account information, Balance, App Version 1.0.0-stage, and key entry points.
- AC-002: Privacy and Security opens and shows Set Passcode Lock plus Delete my account.
- AC-003: Payments opens and shows Payment Method, InApp purchases, Google Pay, Add New Card, and Payment History.
- AC-004: Chat with Support opens an inbox with Type a message and Send message controls.
- AC-005: Privacy Policy content opens, and Languages opens with English, Spanish, Spanish (Latin America), Portuguese, and Portuguese (Brazil).

## Selector Hints
- Settings rows are ImageView labels with stable text; prefer text selectors over coordinates.
- Bottom navigation labels appear in hierarchy but are not reliably tappable by Maestro; use the known Settings coordinate (`85%,96%`) with a selector-policy exception.
- Support is an embedded inbox with `Navigate up`; Android back returns to Settings on current builds.
- Do not tap destructive or external-intent actions: Delete my account, Add New Card, Google Pay, support Send message, language choices.
- Wrap texts with parentheses in regex form, for example `.*Spanish.*Latin America.*`.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with `appId: net.psychicbook.app`.
- Add the drift header comment as the first line after `---`.
- Declare tags equal to `generated regression`.
- Label each step group with its AC id.
- End with an assertion that the Languages screen is visible.

## Notes
- Verified on the emulator: Support opens an inbox, Payments opens payment method/history, Privacy and Security exposes delete/passcode actions, FAQ currently opens a mostly empty titled screen, Privacy Policy has full text, and Languages lists five choices.
- Candidate destructive/payment follow-ups: Delete my account should require explicit confirmation and Add New Card / Google Pay should launch the expected system/payment flow in a controlled environment.
