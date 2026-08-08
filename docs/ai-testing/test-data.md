# Test data & determinism

Server-side state (accounts created by phone/email) makes flows non-deterministic across runs.
Two mechanisms keep each run isolated:

## 1. Fresh install per run
The gate uninstalls + reinstalls the app before every run (`GATE_FRESH_INSTALL`, on by default),
so no LOCAL state carries over. Note: this does NOT reset SERVER-side accounts.

## 2. Unique data per run (injected Maestro variables)
Every flow run gets these variables injected automatically (`maestroEnvArgs` in
`scripts/device/run-flow.mjs`):

| Variable | Form | Use for |
| --- | --- | --- |
| `${RUN_ID}` | alphanumeric, unique per run | unique email/name: `qa.${RUN_ID}@example.com` |
| `${RUN_NUM}` | 7-digit numeric | unique phone: `415${RUN_NUM}` |

So a registration flow that must create a brand-new account each run should use a unique
identity, e.g. `inputText: "415${RUN_NUM}"` for the phone. (An equivalent inline form,
`415${Math.floor(Math.random() * 9000000 + 1000000)}`, also works since Maestro evaluates
`${...}` as JS.)

## 3. PII stays out of committed flows
Real values (emails, etc.) are injected as variables, not hard-coded:
- Set `TEST_EMAIL` (and any keys listed in `MAESTRO_FORWARD`) in `.env` (gitignored).
- Reference them as `${TEST_EMAIL}` in the flow.

## Gotchas the review now flags
- Maestro matches `text:` as a **regex** — a literal `?`/`(`/`[` may not match. Escape it or
  wrap the value in `.*…*`. Chat bubbles carry a trailing newline, so assert them as `.*msg.*`.
- Coordinate (`point`) taps are resolution-fragile — allowed only with a
  `# selector-policy:exception` comment.

## Missing test-data APIs / fixtures

These would reduce UI setup time and make high-coverage mobile flows less stateful:

- Create or reset a fresh customer by phone/email, including profile fields, without walking the
  onboarding UI.
- Clear a customer's chats, dream requests, horoscope settings, free-chat quota, sessions, support
  conversations, and payment methods by user UUID/email.
- Create a customer with bottom-navigation-ready authenticated state, or expose a direct deep link
  to Home/Chats/Advisors/Sessions/Settings in test builds.
- Seed or reset free-chat quota and advisor-chat assignment for arbitrary fresh users, not only
  fixed `PB_DEFAULT_USER_ID` / `PB_DEFAULT_EXPERT_UUID`.
- Create/cancel/list sessions for a given user/advisor pair with deterministic available slots.
- Seed horoscope date/time settings and clear them for a user.
- Create/clear Dream Book entries and force pending/completed interpretation states.
- Return deterministic advisor fixtures per category/language so category tests do not depend on
  live staging inventory order.
- Stub payment method state and Google Pay/Add New Card outcomes without launching system payment
  surfaces.
- Provide a safe support inbox fixture/reset endpoint so support composer tests can send messages
  without polluting shared staging support queues.
