# PR-2026-07-07 mobile automation

Source: `/Users/maybebest/Documents/PR-2026-07-07.json`.

The JSON contains 365 manual cases. This folder stores runnable Maestro tests for the
PR-coverable mobile paths, grouped by product module and annotated with the source case IDs.
Most files intentionally wrap existing `flows/regression/pb-*` flows so the PR suite reuses
selectors already proven on the emulator.

## Runnable tests

| File | Main source case IDs | Notes |
| --- | --- | --- |
| `pb-pr-registration-profile-chat.yaml` | 398, 399, 412-415, 421, 428 | Fresh phone registration, profile creation, first chat. |
| `pb-pr-registration-validation.yaml` | 408, 409, 422 | Negative profile/email validation checks. |
| `pb-pr-login-valid.yaml` | 431 | Existing fixed-account login with code 1234. |
| `pb-pr-login-invalid-code.yaml` | 432 | Existing fixed-account login rejects wrong code. |
| `pb-pr-expert-selection-free-quota.yaml` | 453, 457 | Three free chats, then paid booking state. |
| `pb-pr-horoscope-basic.yaml` | 467, 469 | First-open horoscope setup and later sign result. |
| `pb-pr-dream-book-basic.yaml` | 454-456 partially | Dream Book creation/detail route; not the 4-dream limit fixture. |
| `pb-pr-chat-persistence-rendering.yaml` | 474, 480 partially | Send-message path, visible bubble, persistence after relaunch. |
| `pb-pr-chats-all-advisors.yaml` | 462 partially | Existing chat navigation and All advisors shortcut. |
| `pb-pr-sessions-book-store-new.yaml` | 612, 637, 683 | Book/pay session with store_new balance setup and calendar check. |
| `pb-pr-sessions-cancel-user.yaml` | 684, 685 | Book then cancel from My Sessions. |
| `pb-pr-settings-language-surfaces.yaml` | 747 partially | Languages list plus settings/payments/support/legal surfaces. |

## Not automated in this pass

The remaining PR cases need extra fixtures or APIs beyond the current stable Maestro surface:
Stripe payment intent paths, exact 20-120 minute duration selection, bonus accrual/deduction
amount assertions, agent-side cancellation, network throttling/reconnect, multi-device login,
restricted-region segmentation, media/voice/video/file message factories, block/delete/mute
state setup, exact Figma visual assertions, and long wait cases such as 5-minute unblock or
11-minute chat expiry.

Detailed missing fixtures/API backlog: `MISSING_FIXTURES_AND_APIS.md`.

Run one file:

```bash
AI_DOTENV_PATH=/Users/maybebest/Documents/mobile-1.0/.env npm run mobile:flow:run -- flows/pr-2026-07-07/<file>.yaml
```

Run static syntax check for the folder:

```bash
for f in flows/pr-2026-07-07/*.yaml; do
  JAVA_HOME=/Users/maybebest/.openclaw/toolchains/jdk-17.0.19+10/Contents/Home \
  /Users/maybebest/.maestro/bin/maestro check-syntax "$f"
done
```
