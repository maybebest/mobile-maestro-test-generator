# Flow: PsychicBook cancel a booked session

## Metadata

| Field | Value |
| --- | --- |
| Flow ID | FLOW-PB-CANCELSESSION-001 |
| Spec Version | 1.0.0 |
| Owner | aqa-team@example.com |
| Priority | P1 |
| Test Type | regression |
| Platform | android |
| App Id | net.psychicbook.app |
| Launch State | fresh |
| Deep Link | none |
| Target Flow File | flows/regression/pb-cancel-session.yaml |
| Tags | generated regression |
| Generation Mode | single |

## User Story
As a user with a booked session, I want to cancel it from the Sessions screen and confirm the cancellation, so that the session is removed and no longer scheduled.

## Preconditions
- Emulator booted; PsychicBook installed (`net.psychicbook.app`).
- An EXISTING fixed test account is used (`TEST_PHONE`), whose UUID is `PB_DEFAULT_USER_ID` and which validly assigns to expert `PB_DEFAULT_EXPERT_UUID`; staging accepts code `1234`.
- Admin + agent API credentials available via the git-ignored `.env` (forwarded through `MAESTRO_FORWARD`).

## Out-of-scope
- The advisor's reply; the booking-confirmation calendar timezone details (covered by pb-book-session).
- The "No" path of the cancel dialog.

## Why a fixed account (not a fresh random one)
Booking time-slots only become available after an API "assign chat" call, which requires the exact `userUuid` + `expertUuid`. The agent assign helper uses fixed UUIDs (`PB_DEFAULT_USER_ID` / `PB_DEFAULT_EXPERT_UUID`), so the device must log into that same fixed account for the booking to succeed. A fresh-random account would require resolving the randomly-chatted advisor's expert UUID from an API that is not currently available. This is the only test that intentionally uses the shared fixed account.

## Stability Requirements

| Field | Value |
| --- | --- |
| Parallel Safe | no |
| Data Isolation | shared fixed account; the re-assign cancels any prior session, and this test cancels the one it books, so it self-cleans |
| Allowed Retries | 4 |

## Variants

| Locale | Role | Plan |
| --- | --- | --- |
| en-US | existing-user | standard |

## Includes
- (none — inline fixed-account login, mirroring pb-book-session)

## Business Rules

| Rule ID | Rule | Formula | Blocking Behavior |
| --- | --- | --- | --- |
| RULE-001 | Booking time-slots appear only after the chat is assigned to an expert | assign-chat (user→expert) → slots available | No "Book session" CTA ⇒ assignment failed |
| RULE-002 | Cancelling a session requires confirming in the bottom-sheet dialog | tap card → "Do you really want to cancel…" → Yes | "No" keeps the session |
| RULE-003 | A cancelled session is removed from the Sessions list | confirm Yes → card gone; empty state shown | n/a |

## Data Cases

| Case ID | Inputs | Expected Result | Notes |
| --- | --- | --- | --- |
| DC-001 | Book a session (fixed account), then cancel it and confirm | Session removed; "You don't have any scheduled sessions yet" | End-to-end |

## Data Cases as JSON
```json
[{ "caseId": "DC-001", "inputs": { "book": true, "cancel": true, "confirm": "Yes" }, "expected": { "result": "Session removed; empty state shown", "salient": "scheduled sessions" }, "notes": "Fixed account; addBalance + assignChat via API" }]
```

## Test Data

| Name | Value | Notes |
| --- | --- | --- |
| message | Hello advisor I would love a short reading today | chat message before booking |
| TEST_PHONE | (from .env) | existing fixed account |
| BALANCE_AMOUNT | (from .env) | credited before booking |

## Network
- `add-balance.js` runScript: admin login (`/auth/oauth/token`) + `POST /admin-v3/user/{PB_DEFAULT_USER_ID}/balance/inc`.
- `assign-chat.js` runScript: agent login (`/auth/oauth/token`) + `PUT /profile/agent/{PB_AGENT_UUID}/assign?userUuid=…&expertUuid=…`.
- Both run via Maestro `runScript`, not in the app. Assigning the chat is what makes booking slots appear.

## Flow Steps

| Step | AC IDs | Action | Target | Input | Expected Result | Assertion Hint |
| ---: | --- | --- | --- | --- | --- | --- |
| 1 | AC-001 | launchApp + login | fixed account | TEST_PHONE, 1234 | Advisors/Chats list | "Select from the Best Advisors" then list |
| 2 | AC-002 | open chat + send message | assigned advisor chat | message | Message shown | message bubble visible |
| 3 | AC-003 | runScript ×2 | add-balance, assign-chat | n/a | Balance credited; chat assigned | (API; non-2xx fails) |
| 4 | AC-004 | retry tap + tap | Book Now → Book session | n/a | Session booked & paid | "Your session is booked for…" |
| 5 | AC-005 | back + Sessions tab | calendar nav | n/a | Booked session listed | "My Sessions" + "Session with…" |
| 6 | AC-006 | tap card + Yes | cancel dialog | n/a | Cancellation confirmed | "Do you really want to cancel…" then Yes |
| 7 | AC-007 | assertNotVisible | Sessions list | n/a | Session removed; empty state | "scheduled sessions"; "Session with…" gone |

## Negative Cases

| Case ID | Scenario | Expected Result |
| --- | --- | --- |
| NEG-001 | assign-chat fails | No "Book session" CTA; booking cannot proceed |
| NEG-002 | Tap "No" in the cancel dialog | Session is kept (not exercised by this flow) |

## Acceptance Criteria
- AC-001: The fixed test account logs in (phone + code 1234) and reaches the chats/advisors list.
- AC-002: The assigned-advisor chat opens and a one-sentence message is sent.
- AC-003: Balance is credited and the chat is assigned to the expert via the admin/agent API.
- AC-004: "Book Now" → "Book session" books and pays, and the chat shows "Your session is booked for…".
- AC-005: The Sessions (calendar) tab shows "My Sessions" with the booked "Session with…" card.
- AC-006: Tapping the session card shows "Do you really want to cancel this session right now?"; tapping "Yes" confirms.
- AC-007: The cancelled session is no longer displayed — the empty state "You don't have any scheduled sessions yet" is shown and no "Session with…" card remains.

## Selector Hints
- Booking time slots are custom-drawn and NOT in the accessibility tree (no text/clickable node), so they cannot be selected by text or relative selector — rely on the auto-selected (teal) closest slot.
- "Book Now" can be intercepted by a push banner or return a transient "Oops, something went wrong" modal; retry the open (dismiss "OK", re-tap "Book Now", wait for ".*Book session.*").
- Maestro matches `text:` as a FULL-STRING regex with DOTALL (`.` crosses newlines), so `.*Session with.*` matches the multi-line card text "Tue\n30\nSession with …\n00:15 - …".
- The cancel dialog text is split across two nodes ("Do you really want to cancel" / "this session right now?"); match the first with `.*Do you really want to cancel.*`. The confirm button is exact text "Yes".
- The chat header back arrow (`6%,7%`) and the bottom-nav Sessions/calendar icon (`70%,93%`, 4th of 5 tabs) are icon-only (coordinate taps with `# selector-policy:exception`).

## Generated Test Requirements
- Output exactly one Maestro YAML flow with an `appId` config document (`net.psychicbook.app`).
- Add the drift header comment as the first line after `---`.
- Declare flow-level `tags:` equal to the spec Tags (`generated regression`).
- Label each step group with its AC id.
- Guard with `require-test-phone.js` so the device user matches the API target.
- End with assertions proving the session was removed (empty state visible; "Session with…" not visible).

## Notes
- VERIFIED on the emulator: the proven pb-book-session booking (fixed account + add-balance + assign-chat) creates the session; tapping the card shows the "Do you really want to cancel this session right now?" sheet; "Yes" removes it and shows "You don't have any scheduled sessions yet".
- The "Oops, something went wrong" on Book Now is a transient staging error; the retry (with OK-dismissal) recovers from it.
