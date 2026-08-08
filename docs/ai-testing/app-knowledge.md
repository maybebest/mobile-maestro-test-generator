# PsychicBook — app knowledge for AI test authoring

**Read this before writing or healing any PsychicBook Maestro flow.** It is the single
source of truth for how the app under test actually behaves on the device — the quirks that
are NOT obvious from the spec or the code, and that have each cost real debugging time.

- App under test: **`net.psychicbook.app`** ("PsychicBook"), pointed at the **staging** backend
  (`https://api.stage.psychicbook.net`). It is a **Flutter** app: it renders to one surface, so
  Maestro reads the **accessibility/semantics tree** — selectors are almost always `text:`;
  content has **no resource-ids**.
- Companion docs: [START_HERE.md](START_HERE.md) (pipeline & gate), [test-data.md](test-data.md)
  (RUN_ID/RUN_NUM, PII), [`ai/policies/selector-policy.md`](../../ai/policies/selector-policy.md).

---

## 0. Golden rules (the short list)

1. **`text:` is a FULL-STRING regex with DOTALL.** The whole node value must match, but `.`
   crosses newlines. So bare `"All"` does **not** match the node `"All\n"`; always wrap
   substrings: `".*Book session.*"`, `".*Session with.*"`. For a clean single word with a
   trailing newline use `"All\\s*"` or `"All.*"`.
2. **Opening a chat fires a push notification that overlaps the top of the screen.** It can
   eat taps meant for the chat header (back arrow, "Book Now"). Exit chats with
   `pressKey: Back`; for `pb-book-session`, use one Book Now recovery retry after the initial
   attempt (`maxRetries: 1`). (See §4.)
3. **Booking time-slots only appear after the chat is API-assigned to an expert**
   (`assign-chat.js`). Balance alone is not enough. (See §6.)
4. **Time-slots are custom-drawn and NOT in the accessibility tree** — you cannot tap a
   specific slot by text or relative selector, and tapping the grid by coordinate *deselects*.
   Rely on the auto-selected (teal) closest slot. (See §6.)
5. **Coordinate (`point`) and `index` selectors need a `# selector-policy:exception <reason>`
   comment** or the lint fails. Use them only when there is genuinely no stable label.
6. **`maestro hierarchy` needs Java on PATH** (the npm runner sets it; a bare shell does not). (See §1.)

---

## 1. Inspecting the live app

Run a flow:
```bash
npm run mobile:flow:run -- flows/<type>/<flow>.yaml
```
Dump the **live view tree** (exact `text`/`accessibilityText`/`bounds`/`selected`) — the only
reliable way to find why a `text:` selector misbehaves:
```bash
export JAVA_HOME=/opt/homebrew/opt/openjdk@17
export PATH="$JAVA_HOME/bin:$PATH"
/Users/maybebest/.maestro/bin/maestro hierarchy > tree.json
```
- Without `JAVA_HOME` it fails with *"Unable to locate a Java Runtime."*
- It dumps the **current foreground**. To inspect a transient screen, let a flow **exit on
  that screen** (end with a passing assert), then dump — `maestro hierarchy` conflicts with a
  running flow for the device driver.
- Raw pixels (e.g. to measure a custom-drawn control): `adb exec-out screencap -p > s.png`.
  The screencap is 1080×2400; Maestro `point:` percentages map to the same physical fraction.
- On failure, Maestro saves a screenshot: `.android-runs/flow-*/maestro-debug/.maestro/tests/*/screenshot-❌-*.png`.

---

## 2. Selector behaviour in this app

- **Regex, full-match, DOTALL** — see Golden Rule #1. This explains why `".*Session with.*"`
  matches a multi-line card `"Tue\n30\nSession with …\n00:15 - …"` but `"Advisors"` (bare)
  matches only the exact title node and not the nav tab `"Advisors\nTab 3 of 5"`.
- **Wrapped labels carry newlines.** Category chips are `"All\n"`, `"Love &\nrelationships"`,
  `"Tarot\nreadings"`, `"Psychic\nreadings"`, `"Life\nquestions"`. Bottom-nav tabs are
  `"Home\nTab 1 of 5"` … `"Settings\nTab 5 of 5"`. Chat bubbles carry a trailing newline.
- **Hoisted labels.** Some labels are attached to a full-screen root `View`
  (`bounds=[0,0][1080,2337]`). A `text:` tap then lands on **dead screen-center** and does
  nothing. Known case: the **"All advisors"** button on the Chats screen — tap it by coordinate
  (`50%,89%`). When a `tapOn(text:…)` "COMPLETED" but nothing happened, check the matched node's
  bounds in `maestro hierarchy`.
- **No resource-ids for content** (Flutter). The OTP field and some inputs are unlabeled
  `EditText`s — tap by coordinate with an exception comment.
- **`selected=true` is unreliable for "active" UI.** Category chips are all `selected=false`
  even when one is visually active (the app marks the active category by **colour only**).
  Bottom-nav tabs *do* expose `selected=true` for the active tab. So you cannot assert "the All
  category is selected" via an attribute — assert the navigation contract instead (left the
  prior screen + the destination loaded).

---

## 3. Navigation map

Bottom navigation = 5 icon-only tabs, all at **y ≈ 96 %** (icon-only → coordinate taps need a
`# selector-policy:exception`):

| Tab | x | Lands on (title) |
| --- | --- | --- |
| Home | `14%` | (home) |
| Chats | `32%` | "Chats" |
| Advisors (people) | `50%` | "Advisors" |
| Sessions (calendar) | `67%`–`70%` | "My Sessions" |
| Settings (gear) | `85%` | (settings) |

(`pb-book-session` / `pb-cancel-session` use `70%,93%` for the Sessions tab and it works; the
measured centre is `67%,96%` — either is inside the icon.)

Other coordinate landmarks: landing "proceed" arrow `50%,94%`; OTP field `50%,34%`; chat header
back arrow `6%,7%`; chat-list first row `50%,17%`.

Fresh registration currently lands on the **Advisors** list **without the bottom navigation
rendered**; the content continues to "Advisor of the day" at the bottom. If a test needs Home,
Sessions, or Settings immediately after a fresh account is created, first open a free chat and
use `pressKey: Back` to land on **Chats** with the five-tab bottom nav visible. Use
[`flows/_screens/pb-fresh-login-with-nav.yaml`](../../flows/_screens/pb-fresh-login-with-nav.yaml)
for that setup.

Key screens & stable text anchors:
- **Advisors** — title `"Advisors"`; category chips (see §2); advisor cards expose `"Start free chat"`.
- **Chats** — title `"Chats"`; chat rows (advisor name is dynamic); pink **"All advisors"** button (hoisted label, tap `50%,89%`).
- **Chat** — `"Type your message here…"` input (note the Unicode ellipsis `…`); header has the advisor name + **"Book Now"** (top-right, bounds ≈ `[837,165][1059,238]`).
- **My Sessions** — title `"My Sessions"`; session card `".*Session with.*"`; empty state `"You don't have any scheduled sessions yet"`.
- **Home** — `"My Horoscope"`, `"Enter date"` for first-time horoscope setup,
  `"Get your dream interpretation"`, dream card `".*Tell me your dreams.*"`, and
  `"Advisor of the day"`.
- **Settings** — profile card contains name/email/phone/`Balance`; rows include
  `"App Version\n1.0.0-stage"`, `"Privacy and Security"`, `"Chat with Support"`,
  `"Payments"`, `"FAQ"`, `"Privacy Policy"`, `"Terms of Use"`, `"Languages\nEnglish"`.

---

## 4. Push-notification behaviour (important)

When a user **first opens a chat with an advisor**, the advisor's auto-greeting is delivered as
an Android **heads-up push notification** that animates in over the **top** of the screen (and
can **re-fire** as the advisor sends follow-up messages). It overlaps exactly where the chat
header controls live, so a tap aimed at a header control can land on the **push** instead.

Affected controls and the mitigations used across the suite:
- **Back arrow** (top-left, `6%,7%`): use **`pressKey: Back`** to exit the chat — the system
  back button ignores the overlay and lands on the **Chats** tab. (A coordinate tap on the arrow
  is timing-dependent: it works only once the banner has auto-dismissed, e.g. after a typing step.)
- **"Book Now"** (top-right): in `pb-book-session`, use one recovery retry after the initial
  attempt (`maxRetries: 1`) and wait for `".*Book session.*"`, so it re-taps after the banner
  clears. Running a slow step (e.g. the balance `runScript`) right before it also buys ~5–10 s
  for the banner to clear.

There is no clean in-app way to dismiss the heads-up from a flow; the `pressKey: Back` + `retry`
patterns above are the reliable workarounds.

---

## 5. Accounts, auth & login

Two account strategies — **pick deliberately**:

### Fresh random account (default for most tests)
Each run registers a brand-new account. Use the reusable subflow
[`flows/_screens/pb-fresh-login.yaml`](../../flows/_screens/pb-fresh-login.yaml):
- Phone `415${RUN_NUM}`, name `AQA ${RUN_ID}`, email `qa.${RUN_ID}@example.com`, DOB `01.01.1991`.
- Staging verification code is always **`1234`**.
- It registers and lands on the Advisors list with `"Start free chat"`.
- **Known latent risk:** `RUN_NUM` is clock-derived (no random bits), so a reused phone could
  hit the login path instead of registration and break the unconditional "Create New Account"
  assert. Tracked as a separate hardening task; mitigate with the conditional-guard pattern below.

### Fixed existing account (required for booking tests)
Booking needs an API chat-assignment with **fixed UUIDs** (see §6), so the device must log into
that same fixed account. Login inline (see `pb-book-session.yaml` / `pb-cancel-session.yaml`):
launch → "Select from the Best Advisors" → arrow `50%,94%` → phone `${TEST_PHONE}` → Continue →
OTP `50%,34%` = `1234`. Guard with `require-test-phone.js` so the device user matches the API
target (`PB_DEFAULT_USER_ID`).

### Login is dual-path — handle both
A new/unfinished account shows **"Create New Account"** (Name / Email / Date of Birth /
Continue); an already-registered account skips straight to the chats/advisors list. Wrap the
profile-completion steps in `runFlow: { when: { visible: { text: "Create New Account" } } }`
so re-runs are robust. An existing account typically lands on **"Chats"** (tap the first row
`50%,17%`) rather than `"Start free chat"` — handle both with `when:` guards.

---

## 6. Booking a session (the hard part)

The booking sheet is opened from the **chat** via **"Book Now"**. Two preconditions and several
quirks:

1. **Positive balance** — without it, "Book Now" bounces back to the chat. Credit via
   `add-balance.js` (fixed account) or `topup-fresh-user.js` (fresh account).
2. **The chat must be assigned to an expert** via the agent API (`assign-chat.js`):
   `PUT /profile/agent/{agent}/assign?userUuid=…&expertUuid=…`. **This is what makes booking
   time-slots appear.** Without it, even a slot 12 h in the future returns *"Sorry, this time is
   not available."* `assign-chat` uses **fixed** UUIDs (`PB_DEFAULT_USER_ID` /
   `PB_DEFAULT_EXPERT_UUID`), which is why booking tests use the fixed account. (Resolving a
   random advisor's expert UUID for a fresh user needs an API we don't currently have.)
   Assignment can return the UI to **Chats**. After the helper, use
   `waitForAnimationToEnd` with `timeout: 6000`; when `Chats` is visible, reopen the first
   assigned chat and require `Book Now` within 8000 ms before attempting booking.
3. **Time-slots are not selectable.** They are custom-drawn (no text/clickable node in the tree),
   tapping the grid by coordinate **deselects** the pre-selection, and tapping a non-slot region
   collapses the booking overlay. So: **do not tap a slot** — rely on the auto-selected (teal)
   closest slot. The grid shows the advisor's *available* slots; the first available is
   pre-selected.
4. **"Book Now" is flaky.** It can be intercepted by a push banner (§4) or return a transient
   **"Oops, something went wrong, please try again."** modal. In `pb-book-session`, the efficient
   bound is one recovery retry after the initial attempt (`maxRetries: 1`): conditionally dismiss
   the error modal (`tapOn "OK"` under `when: visible ".*something went wrong.*"`), tap "Book
   Now", then wait up to 8000 ms for `".*Book session.*"`. The CTA's presence also confirms slots are available
   (assignment worked).
5. **"Book session" books AND pays** in one step (deducts from balance — no separate Pay button).
6. The chat then shows **`".*Your session is booked for.*"`** (rendered server-side — wait for it).
7. **Timezones differ** between the chat confirmation and the calendar (e.g. chat "10:00" vs
   calendar "00:00 - 00:10"), and the chat keeps prior confirmation banners — so assert on the
   **session card presence**, not an exact time string.

Reference implementation: [`flows/regression/pb-book-session.yaml`](../../flows/regression/pb-book-session.yaml).

---

## 7. Cancelling a session

From a booked state: open the **Sessions** tab (calendar icon `70%,93%`) → title **"My Sessions"**
+ card `".*Session with.*"` → **tap the card** → bottom-sheet **"Do you really want to cancel"** /
**"this session right now?"** (two text nodes) with buttons exact-text **"Yes"** / **"No"** →
tap **"Yes"** → the card disappears and the empty state **"You don't have any scheduled sessions
yet"** is shown. Reference: [`flows/regression/pb-cancel-session.yaml`](../../flows/regression/pb-cancel-session.yaml).

---

## 8. Free chat & the free-chat quota

- A fresh user gets **3 free chats**, each with a **different advisor** and a **message ≥ 40
  characters** (shorter messages don't count). The quota counts distinct **chats** (a 2nd message
  to the same advisor does not count), so the 3 chats must be with 3 **different** advisors. After
  the 3rd, free chat is no longer offered: advisors show **"Book a session"** at a per-minute price
  (`.*/min.*`) instead of "Start free chat".
- **Sending a message:** `pressKey: Enter` does **not** send on current builds — the text stays
  in the composer (and the `"Type your message here…"` placeholder disappears once you type, so
  don't assert on it after `inputText`). Send via the footer **send arrow** — an icon-only
  clickable `ImageView` at the bottom-right, verified centre **≈ 94%,92%** with the keyboard closed
  (a corner/edge tap gets dropped). Tap its centre and **retry until the sent bubble appears**.
  A matching bubble can already exist in a shared chat, so then assert that
  `"Type your message here…"` is visible again; this proves the current text left the composer.
- Advisor cards share one **"Start free chat"** label, so pick the Nth by `index` (1st on the
  1st iteration, etc.). The list **re-fetches on return and can briefly re-order** (online-status
  sort), so before each Nth pick `extendedWaitUntil "Start free chat"` **and**
  `waitForAnimationToEnd` to let it settle — otherwise two picks can land on the same advisor and
  the quota never exhausts.
- Reusable: [`flows/_screens/pb-free-chat-once.yaml`](../../flows/_screens/pb-free-chat-once.yaml)
  (send a 40+ char message, return to Advisors). Reference test:
  [`flows/regression/pb-free-chat-limit.yaml`](../../flows/regression/pb-free-chat-limit.yaml).

---

## 9. API helpers (run inside flows + as Node libs)

State setup is done over the staging API, not the UI. Two layers:

- **`scripts/lib/admin-api.mjs`** — Node library (unit-tested). Exports: `adminConfig`,
  `getToken`, `resolveAdminUuid`, `login`, `registerUser`, `registerNewUser`,
  `firebaseAnonymousSignIn`, `createAnonymousUser`, `incBalance`, `addBalance`, `assignChat`,
  `unassignChat`, `sendAgentMessage`, `listUsers`, `findUsers`, `findUserUuid`. The last agent
  trio (assign / unassign / send-message) is agent-scoped: `assignChat` PUT `.../agent/{a}/assign`
  (makes booking slots appear), `unassignChat` DELETE `.../agent/agent/{a}/assign` (doubled
  `agent/agent` path — an app quirk), `sendAgentMessage` POST `/talk/chat/{chatId}/message`
  (needs the chat uuid, not the user uuid).
- **`flows/_scripts/*.js`** — Maestro `runScript` ports (use Maestro's sync `http`, no Node
  imports), so they run *inside* a flow. Any non-2xx **throws**, failing the step:
  - `add-balance.js` — admin login → `POST /admin-v3/user/{PB_DEFAULT_USER_ID}/balance/inc`.
  - `assign-chat.js` — agent login → `PUT /profile/agent/{PB_AGENT_UUID}/assign?userUuid=…&expertUuid=…`.
  - `topup-fresh-user.js` — admin login → find the fresh user by `qa.${RUN_ID}@example.com`
    (page-0 of `/admin-v3/profile/user/all?sort=registrationDate,desc`) → `balance/inc`.
  - `require-test-phone.js` — guard: fail fast if `TEST_PHONE` is unset.
  - `save-booked-time.js` — record the booked time from `maestro.copiedText`.

**Auth scopes** (all via `POST /auth/oauth/token`, Basic client + password grant):
- **admin** token → `admin-v3/*` (balance, user list). Cannot assign chats.
- **agent** token → `profile/agent/*/assign`.
- **user** token → user-scoped endpoints (no admin).

**Secrets**: helpers redact `Bearer`/`Basic`/JWT material from error output. Never log tokens or
put credentials in committed flows — they come from the git-ignored `.env` and are injected as
`${VAR}` / forwarded via `MAESTRO_FORWARD`.

---

## 10. Home modules

### Horoscope

- A fresh user sees **My Horoscope** with **Enter date**.
- `Enter date` opens **Date of Birth** setup. The date wheel is one custom-rendered clickable
  view (`Day / Month / Year` text merged together), so do not automate exact wheel values in the
  smoke/regression flow. Use the default wheel state unless the app gets accessible date controls.
- `Confirm` advances to **Time of Birth**. The fallback **"I don't know this date"** still creates
  a horoscope result.
- The result shows the sign title, **Zodiac Sign**, **All Zodiac Signs**, **Today**, **Tomorrow**,
  and **Share To Instagram**. Do not tap Share in automated flows; it can invoke external/system
  surfaces.
- **All Zodiac Signs** opens a bottom sheet titled **Select Zodiac Sign** with all 12 signs.
  Selecting **Aries** updates the result title to Aries. Reference:
  [`flows/regression/pb-home-horoscope.yaml`](../../flows/regression/pb-home-horoscope.yaml).

### Dream Book

- Home's dream card opens **Welcome to Dream Book**. Tapping the dream input card opens **My Dream**.
- The form exposes hint text **Tell me your dreams**, a remaining-character counter, date chips,
  and **Get Interpretation**. Enter text, hide the keyboard, then tap **Get Interpretation**.
- The created detail screen shows **My dreams on <date>**, **Dream**, the entered text,
  **Interpretation**, and an interpreter card such as `Ethan\nDream Interpreter` or
  `Stella\nDream Interpreter`. Match the role as `".*Dream Interpreter.*"`.
- The final expert/AI interpretation may arrive later through notification/chat, so the stable
  flow assertion is the created detail/interpreter state, not the eventual final text.
- Avoid **To story**, **Share**, and **Assess** in normal regression: they can invoke external
  or system surfaces. Reference:
  [`flows/regression/pb-home-dream.yaml`](../../flows/regression/pb-home-dream.yaml).

---

## 11. Advisors filters

- Category chips are multiline labels: `"All\n"`, `"Love &\nrelationships\n"`,
  `"Tarot\nreadings\n"`, `"Psychic\nreadings\n"`, `"Life\nquestions\n"`.
- Tapping **Tarot readings** updates visible card category text to **Tarot readings**; tapping
  **Love & relationships** updates card category text to **Love & relationships**. Advisor names
  may overlap between categories on staging, so assert the category label, not the name.
- Active category is colour-only; all chips still expose `selected=false`. Reference:
  [`flows/regression/pb-advisors-categories.yaml`](../../flows/regression/pb-advisors-categories.yaml).

---

## 12. Settings surfaces

- **Privacy and Security** shows **Set Passcode Lock** and **Delete my account**. Do not tap
  Delete in generated regression flows.
- **Payments** shows **Payment Method**, **InApp purchases**, **Google Pay**, **Add New Card**,
  and **Payment History**. Do not launch payment intents in default regression.
- **Chat with Support** opens an embedded **Inbox** with **Type a message**, **Attach a picture**,
  and **Send message**. Do not send support messages unless a test explicitly covers support.
- **FAQ** currently opens a mostly empty screen with title **FAQ** on staging.
- **Privacy Policy** opens in-app content; stable anchors include **Privacy Policy** and
  **How we protect your privacy**.
- **Languages** lists **English**, **Spanish**, **Spanish (Latin America)**, **Portuguese**, and
  **Portuguese (Brazil)**. Do not change language in navigation smoke/regression unless the test
  owns locale reset. Reference:
  [`flows/regression/pb-settings-navigation.yaml`](../../flows/regression/pb-settings-navigation.yaml).

---

## 13. Reusable building blocks

- [`flows/_screens/pb-fresh-login.yaml`](../../flows/_screens/pb-fresh-login.yaml) — fresh random
  register + login → Advisors list. (Has its own `appId` + `---` config doc; subflows with
  `launchApp` need one.)
- [`flows/_screens/pb-fresh-login-with-nav.yaml`](../../flows/_screens/pb-fresh-login-with-nav.yaml)
  — fresh random register + login → first free chat → `pressKey: Back` → Chats with bottom nav.
  Use this when a flow needs Home/Sessions/Settings after fresh registration.
- [`flows/_screens/pb-free-chat-once.yaml`](../../flows/_screens/pb-free-chat-once.yaml) — send a
  40+ char message in an open free chat, return to Advisors.
- [`flows/_screens/age-gate.yaml`](../../flows/_screens/age-gate.yaml) — age-gate screen
  (older template app).

---

## 14. Environment (`.env`, git-ignored)

Keys used by PsychicBook tests (values live only in `.env`):

| Key | Use |
| --- | --- |
| `TEST_PHONE` | fixed existing account's phone (booking tests) |
| `TEST_EMAIL` | profile email for the fixed account |
| `TEST_LOGIN_CODE` | staging code (`1234`) |
| `BALANCE_AMOUNT` | amount credited before booking |
| `PB_DEFAULT_USER_ID` | fixed account UUID (must == the TEST_PHONE account) |
| `PB_DEFAULT_EXPERT_UUID` | expert the fixed account validly assigns to |
| `PB_ADMIN_USERNAME` / `PB_ADMIN_PASSWORD` / `PB_ADMIN_EMAIL` | admin API creds |
| `PB_AGENT_USERNAME` / `PB_AGENT_PASSWORD` / `PB_AGENT_UUID` | agent API creds |
| `PB_API_BASE` | default `https://api.stage.psychicbook.net` |
| `PB_OAUTH_BASIC` | base64 client basic-auth header |
| `MAESTRO_FORWARD` | comma list of keys the runner forwards to `runScript` (`-e`). **Empty vars are skipped** — a missing forwarded var = silent `undefined` in the script. |

`${RUN_ID}` (alphanumeric) and `${RUN_NUM}` (7-digit) are injected automatically per run for
unique identities — see [test-data.md](test-data.md).

---

## 15. Existing PsychicBook tests

| Flow | What it covers | Account |
| --- | --- | --- |
| `flows/smoke/pb-smoke.yaml` | launch smoke | — |
| `flows/regression/pb-register-chat.yaml` | register → chat | fresh |
| `flows/regression/pb-chat-persistence.yaml` | send chat message → Chats list → relaunch persistence | fresh |
| `flows/regression/pb-free-chat-limit.yaml` | 3 free chats (distinct advisors) → paid state | fresh |
| `flows/regression/pb-free-chat-book.yaml` | free chat → book | — |
| `flows/regression/pb-chats-all-advisors.yaml` | chat → back → Chats → "All advisors" → Advisors list | fresh |
| `flows/regression/pb-advisors-categories.yaml` | Advisors category filters | fresh |
| `flows/regression/pb-sessions-empty.yaml` | empty My Sessions tab | fresh |
| `flows/regression/pb-home-horoscope.yaml` | Home horoscope setup + zodiac switch | fresh |
| `flows/regression/pb-home-dream.yaml` | Home Dream Book request/detail state | fresh |
| `flows/regression/pb-settings-navigation.yaml` | Settings/support/payments/legal/language surfaces | fresh |
| `flows/regression/pb-book-session.yaml` | book + pay a session, verify on calendar | **fixed** |
| `flows/regression/pb-cancel-session.yaml` | book a session, then cancel it from My Sessions | **fixed** |

---

## 16. Authoring checklist

For every new flow (mirror the gate in [START_HERE.md](START_HERE.md)):
1. Write/refresh the spec in `specs/<flow>.md`; `npm run ai:spec:validate -- specs/<flow>.md`.
2. Ground selectors live (`maestro hierarchy`, §1) — never guess labels/coordinates.
3. Author the flow; add `# selector-policy:exception <reason>` to every `point`/`index`/`childOf`.
4. Write the drift header: `npm run ai:flow:fix-header -- --spec specs/<flow>.md --test flows/<type>/<flow>.yaml`.
5. Lint + review: `npm run ai:test:review -- --spec … --test …` (aim for **0 errors**).
6. `npm run ai:spec:drift` should report no drift.
7. Run it **≥3×** on the device for stability (state-mutating tests use fresh data each run).
8. State-mutating API calls (addBalance/assignChat/registration) are live — only run with explicit authorization.
