# Flow: PsychicBook Advisors category filters

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-ADVISORS-CATEGORIES-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-advisors-categories.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a user browsing advisors, I want category filters to update the advisor list, so that I can find advisors by topic.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- The flow registers a fresh random account with `flows/_screens/pb-fresh-login.yaml`, which lands on the Advisors list.

## Out-of-scope
- Starting a chat from a filtered card.
- Asserting active chip selection by accessibility state; the app exposes all category chips as `selected=false`.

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
- flows/_screens/pb-fresh-login.yaml

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | Advisors screen exposes category chips and advisor cards | fresh login -> Advisors | n/a |
| RULE-002 | Tarot filter updates cards to Tarot readings | tap Tarot readings -> card category contains Tarot readings | n/a |
| RULE-003 | Love filter updates cards to Love & relationships | tap Love & relationships -> card category contains Love & relationships | n/a |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | Tarot readings, then Love & relationships | Filtered cards show the selected category text and Start free chat CTA | The same advisor names may appear under several categories on staging |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "filters": ["Tarot readings", "Love & relationships"] }, "expected": { "result": "Advisor cards refresh with filtered category labels", "salient": "Tarot readings" }, "notes": "Selection color is not exposed to automation, so assert filtered card category text instead." }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| filters | Tarot readings, Love & relationships | Stable category labels |

## Network
- App staging backend returns filtered advisor lists.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | runFlow | pb-fresh-login | n/a | Advisors list opens | Advisors + Start free chat visible |
| 2 | AC-001 | assertVisible | category chips | n/a | All category labels are exposed | All, Love, Tarot, Psychic, Life visible |
| 3 | AC-002 | tapOn | Tarot readings chip | n/a | Tarot advisors load | Tarot readings visible in a card |
| 4 | AC-003 | tapOn | Love & relationships chip | n/a | Love advisors load | Love & relationships visible in a card |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| none | n/a | n/a |

## Acceptance Criteria
- AC-001: A fresh random account lands on Advisors and sees All, Love & relationships, Tarot readings, Psychic readings, Life questions, and advisor cards with Start free chat.
- AC-002: Tapping Tarot readings refreshes the list and shows advisor cards categorized as Tarot readings.
- AC-003: Tapping Love & relationships refreshes the list and shows advisor cards categorized as Love & relationships.

## Selector Hints
- Category chip labels wrap across lines (`Tarot\nreadings\n`, `Love &\nrelationships\n`); use DOTALL regex such as `.*Tarot.*readings.*`.
- Do not rely on `selected=true` for category chips; all chips report `selected=false`.
- Advisor card content is one large text node; assert a category substring rather than an exact card string.

## Generated Test Requirements
- Output exactly one Maestro YAML flow with `appId: net.psychicbook.app`.
- Add the drift header comment as the first line after `---`.
- Declare tags equal to `generated regression`.
- Label each step group with its AC id.
- End with an assertion that the Love & relationships filtered card category is visible.

## Notes
- Verified on the emulator: Tarot and Love filters update the card category labels while advisor names may remain similar on staging.
