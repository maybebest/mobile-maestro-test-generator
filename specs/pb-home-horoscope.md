# Flow: PsychicBook Home horoscope setup and zodiac switch

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-HOME-HOROSCOPE-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-home-horoscope.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a new user, I want to enter the horoscope setup from Home, skip unknown birth time, and view another zodiac sign, so that the horoscope module is usable end to end.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- The flow registers a fresh random account and reveals bottom navigation with `flows/_screens/pb-fresh-login-with-nav.yaml`.

## Out-of-scope
- Exact birth date/time wheel manipulation.
- Sharing horoscope content to Instagram or external apps.
- Verifying personalized horoscope copy beyond stable screen anchors.

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | per-test |
| Allowed Retries | 0 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | new-user | standard |

## Includes
- flows/_screens/pb-fresh-login-with-nav.yaml

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | Home exposes the horoscope module for a fresh user | Home tab -> My Horoscope + Enter date | n/a |
| RULE-002 | Horoscope setup is a two-step flow | Date of Birth Confirm -> Time of Birth | n/a |
| RULE-003 | Unknown birth time still creates a horoscope result | I don't know this date -> Zodiac Sign result | n/a |
| RULE-004 | All Zodiac Signs opens a sign picker and choosing Aries changes the result | All Zodiac Signs -> Aries -> Aries result | n/a |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | Fresh account, default date wheel, unknown birth time, Aries sign switch | Aries horoscope result is visible | Uses stable anchors, not horoscope body copy |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "birthDate": "default", "birthTime": "unknown", "switchSign": "Aries" }, "expected": { "result": "Aries horoscope result is visible", "salient": "Aries" }, "notes": "Date/time wheel values are custom-rendered; the test uses default wheel state and the unknown-time fallback." }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| zodiacSign | Aries | Selected from All Zodiac Signs bottom sheet |

## Network
- App staging backend loads horoscope content.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | runFlow | pb-fresh-login-with-nav | n/a | Fresh user reaches Chats with bottom nav | All advisors visible |
| 2 | AC-001 | tapOn | Home bottom nav | n/a | Home opens | My Horoscope visible |
| 3 | AC-002 | tapOn | Enter date | n/a | Date of Birth setup opens | Date of Birth visible |
| 4 | AC-002 | tapOn | Confirm | default date | Time of Birth setup opens | Time of Birth visible |
| 5 | AC-003 | tapOn | I don't know this date | n/a | Horoscope result opens | Zodiac Sign visible |
| 6 | AC-004 | tapOn | All Zodiac Signs | n/a | Sign picker opens | Select Zodiac Sign visible |
| 7 | AC-004 | tapOn | Aries | Aries | Aries horoscope result opens | Aries + Zodiac Sign visible |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: A fresh random account can open the Home tab and see the My Horoscope module with an Enter date action.
- AC-002: Tapping Enter date opens Date of Birth setup; Confirm advances to Time of Birth setup.
- AC-003: Tapping "I don't know this date" creates a horoscope result with Zodiac Sign and Today/Tomorrow controls.
- AC-004: All Zodiac Signs opens the zodiac picker; selecting Aries updates the result to Aries.

## Selector Hints
- Bottom navigation labels appear in hierarchy but are not reliably tappable by Maestro; use the known Home coordinate (`14%,96%`) with a selector-policy exception.
- The date/time wheels are custom-rendered as one clickable view and should not be manipulated by coordinates in this flow.
- `I don't know this date`, `All Zodiac Signs`, and zodiac names are stable text selectors.
- Maestro `text:` is a full-string regex with DOTALL; wrap multiline labels with `.*`.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with `appId: net.psychicbook.app`.
- Add the drift header comment as the first line after `---`.
- Declare tags equal to `generated regression`.
- Label each step group with its AC id.
- End with an assertion that the Aries horoscope result is visible.

## Notes
- Verified on the emulator: Confirm from Date of Birth opens Time of Birth, `I don't know this date` opens a horoscope result, All Zodiac Signs opens a bottom sheet with all 12 signs, and Aries changes the result title.
