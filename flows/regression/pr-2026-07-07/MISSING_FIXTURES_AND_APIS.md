# Missing fixtures and API methods for full PR-2026-07-07 automation

Source cases: `/Users/maybebest/Documents/PR-2026-07-07.json`.

Current status:
- 365 manual cases in the JSON.
- 12 runnable Maestro PR flows are automated in this folder.
- Those 12 flows passed a full emulator suite run after stabilizing the shared regression flows.

Already available in `/Users/maybebest/Documents/send` / `flows/_scripts`:
- Admin auth and user lookup.
- Register new user.
- Add balance to a fixed or fresh user.
- Assign/unassign user's chat to an expert.
- Resolve agent chat/session.
- Send agent text messages.
- Wait for session start/end by polling the agent chat list.

The gaps below are the missing API/fixture surface needed to automate the remaining cases reliably.

## P0 cross-cutting test controls

These are prerequisites for making the suite deterministic instead of waiting real time or depending on dirty shared staging state.

### `qa.resetUserState(userUuid | phone | email, opts)`

Reset a test user to a known state.

Needed abilities:
- delete/close all chats, messages, sessions, coupons, unread counters, mute/block flags;
- clear profile fields/avatar/DOB/horoscope state/language;
- reset balance, bonus balance, transactions, first-session flags;
- clear SMS throttles/blocks and resend counters;
- optionally preserve account identity so fixed phone login still works.

Unblocks:
- almost every chat/session/expert-selection test;
- shared fixed-account flows that currently need defensive cleanup.

### `qa.testClock.set/freeze/advance(scope, amount)`

Server-side test clock or per-user/session time travel.

Needed for:
- 5-minute SMS unblock cases: 403, 404, 436, 437;
- 11-minute expert-selection cleanup cases: 458, 459, 463;
- session start/end/extension lifecycle without waiting 10-120 real minutes: 557-568, 662-690;
- booking up to / after 30 days: 681, 682.

Without this, the suite becomes too slow and flaky.

### `qa.snapshot.getState(userUuid, opts)`

Read-only diagnostics API for assertions and debugging.

Should return:
- profile, balance, bonuses, transactions;
- chats with unread/mute/block/cleared flags;
- messages with status/type/reply/edit/delete metadata;
- sessions/bookings with duration, status, start/stop, price, bonus, payment provider;
- selected language, geo segment, horoscope state.

Unblocks stable assertions when the UI only shows partial state.

## Auth / SMS / registration fixtures

### `qa.sms.getLatestCode(phone)` / `qa.sms.issueCode(phone, code?)`

Needed to avoid hardcoding `1234` and to assert resend flows.

Cases:
- registration/login valid/invalid/resend/call flows: 399-405, 431-438.

### `qa.sms.resend(phone, channel: "sms" | "call")`

Needed for resend by SMS and call.

Cases:
- 401, 402, 434, 435.

### `qa.sms.setAttemptState(phone, { wrongCodeCount, resendCount, blockedUntil })`

Needed to create the "blocked after 5 attempts" state without tapping five times in UI.

Cases:
- 403, 404, 436, 437.

### `qa.user.createProfileFixture(fields)`

Create users with specific profile combinations.

Fields:
- nickname length/character set;
- email variants;
- DOB present/missing/invalid;
- avatar present/missing;
- horoscope first-open/second-open state.

Cases:
- registration/profile validation and editing: 410, 411, 416-430, 439-452;
- horoscope state cases: 466, 468, 470, 471.

### `qa.user.setAvatar(userUuid, imageFixture)` / `qa.user.deleteAvatar(userUuid)`

Needed for avatar add/change/delete in registration and profile editing.

Cases:
- 416-420, 439-444.

## Device/app harness fixtures

These may be implemented as Maestro helpers, emulator controls, or backend flags rather than app APIs.

### Gallery and camera media fixtures

Needed abilities:
- seed Android gallery with deterministic test images/videos/files;
- mock/tolerate camera capture with a known image;
- clean media after the test.

Cases:
- avatar from gallery/camera: 416, 417, 439, 440;
- file/media attachment flows: 525-530;
- image/video viewer flows: 604-610.

### Network profiles

Needed abilities:
- offline/online toggle;
- slow 2G/3G profile;
- socket reconnect trigger;
- download/upload failure trigger.

Cases:
- slow auth: 405, 438;
- socket gap-fill: 478, 479;
- failed uploads/downloads: 519, 529.

### Multi-device orchestration

Needed abilities:
- run the same test account on two emulators/devices;
- send/receive socket events on both;
- assert both sessions stay active.

Cases:
- login on two devices: 433;
- unread/read and chat event propagation cases if we want stronger coverage.

### Push/deeplink trigger

Needed abilities:
- send a test push/deeplink to open a specific chat/profile;
- assert navigation source-specific behavior.

Cases:
- direct navigation to cleared chat: 551;
- expert profile from deeplink/push: 744.

## Expert/advisor fixtures

### `qa.expert.createOrUpdateFixture(expertUuid, fields)`

Fields:
- price per minute;
- online/offline/inSession status;
- languages/catalog visibility;
- profile mode: CHOOSE vs VIEW;
- coupon banner state;
- reviews/about/scope tags;
- geo/restricted visibility;
- working hours/availability slots.

Cases:
- expert selection payment/geo/session logic: 460, 461, 464, 465;
- language catalogue: 746, 748-758;
- expert profile: 715-745;
- monthly calendar availability: 678-682.

### `qa.expert.setStatus(expertUuid, status)`

Statuses:
- online;
- offline;
- inSession.

Should emit the same socket/event path the app receives in production.

Cases:
- chat header status transitions: 581-585;
- calendar when agent is in session / just finished: 678, 679.

### `qa.expert.setAvailability(expertUuid, slots | workingHours)`

Needed to make Book Now / Book for time deterministic for all durations and date ranges.

Cases:
- 611, 613-661, 678-682.

### `qa.expert.setLanguageCatalogue(userUuid, { showLangsCatalogue, selectedLanguage })`

Needed for automatic first-open language sheet and saved language state.

Cases:
- 746, 748-758.

### `qa.user.setGeoSegment(userUuid, segment)`

Needed to create restricted-region user state.

Cases:
- 465.

## Chat fixtures and APIs

### `qa.chat.create(userUuid, expertUuid, opts)`

Options:
- existing chat vs new chat;
- cleared history;
- blocked/muted/deleted flags;
- closed chat mode;
- limited-count/free-quota mode;
- assigned agent/expert;
- unread count.

Cases:
- existing chat lifecycle: 462, 463, 745;
- block/unblock/mute/delete/clear history: 545-553, 588-593;
- input modes: 554-556;
- unread state: 535-544.

### `qa.chat.seedMessages(chatId, messages[])`

Message fields:
- type: text, voice, image, video, file, coupon, system, session-started, session-ended;
- author: user, expert, system;
- status: pending, sending, delivered/unread, read, failed;
- createdAt for date separators/pagination;
- replyTo / quoted message;
- edited/deleted flags;
- media metadata and invalid-media markers.

Cases:
- message rendering: 481-503;
- edit/delete: 504-511;
- pagination/date/grouping: 492, 493, 531-534;
- reply composer/context menu: 569-580, 594-603;
- media/file lifecycle: 512-530, 604-610.

### `qa.chat.emitEvent(chatId, event)`

Emit the same websocket/drift events the client consumes.

Events:
- new message;
- burst of messages;
- edit message;
- delete message;
- read receipt;
- unread count update;
- expert status change;
- session status change;
- chat blocked/muted/cleared/deleted.

Cases:
- auto-scroll/FAB: 472, 473, 475-477;
- gap-fill/reconnect: 478, 479;
- status/read/edit/delete transitions: 496-511, 535-544, 581-585.

### `qa.chat.clearHistory(chatId, userUuid, timestamp?)`

Cases:
- 549-553.

### `qa.chat.block(chatId)` / `qa.chat.unblock(chatId)`

Cases:
- 545-548, 736-739.

### `qa.chat.mute(chatId)` / `qa.chat.unmute(chatId)` / `qa.chat.delete(chatId)`

Cases:
- 588-593, 740, 741.

### `qa.chat.setInputMode(chatId, mode, opts)`

Modes:
- typing enabled;
- limited-count with remaining count;
- closed/blocked/unavailable.

Cases:
- 554-556, 601.

### `qa.chat.createActionMessage(chatId, actionType)`

Action types:
- `BOOK_SESSION`.

Cases:
- 586, 587.

## Media and file fixtures

### `qa.media.uploadFixture(kind, file)`

Kinds:
- voice with duration/waveform;
- image with aspect ratio;
- video with thumbnail/duration;
- file with name/size/mime/extension;
- coupon payload;
- invalid video;
- unplayable voice;
- oversized file.

Cases:
- 481-491, 494, 495, 512-530, 604-610.

### `qa.media.createAuthProtectedUrl(assetId, headers)`

Needed for DownloadManager auth-header verification.

Cases:
- 517.

### `qa.media.setDownloadBehavior(assetId, behavior)`

Behaviors:
- success;
- cached;
- already exists in Downloads;
- network/server error.

Cases:
- 512-519.

### `qa.media.assertDownload(assetId | filename)`

Read device-side file state or system DownloadManager state.

Cases:
- 514-518.

## Sessions, calendar, and booking APIs

### `qa.session.createBooking(opts)`

Options:
- userUuid, expertUuid, chatId;
- mode: Book Now or Book for time;
- start date/time;
- duration: 10, 20, 30, 40, 50, 60, 90, 120;
- payment provider: store_new or Stripe;
- balance condition: sufficient/insufficient;
- first-session flag.

Cases:
- Book Now store_new: 611, 613-628;
- Book Now Stripe: 629-636;
- Book for time store_new: 638-653;
- Book for time Stripe: 654-661;
- calendar: 678-683.

### `qa.session.setStatus(sessionUuid, status)`

Statuses:
- scheduled;
- opened/running;
- closed/ended;
- cancelled_by_user;
- cancelled_by_agent;
- auto_cancelled.

Cases:
- session lifecycle/banners: 557-568;
- cancellation: 686-690;
- calendar states: 678, 679.

### `qa.session.cancelByAgent(sessionUuid)`

Cases:
- 687, 688.

### `qa.session.triggerWorkingDayEndAutoCancel(expertUuid | sessionUuid)`

Cases:
- 689, 690.

### `qa.session.extend(sessionUuid, duration, opts)`

Options:
- sufficient/insufficient balance;
- duration: 10, 20, 30, 40, 50, 60, 90, 120.

Cases:
- 662-677.

### `qa.session.setAvailableCalendar(expertUuid, slots)`

Needed to create exact next slot, another-time navigation, within-30-days and after-30-days states.

Cases:
- 678-682.

## Wallet, bonuses, and pricing APIs

### `qa.wallet.setBalance(userUuid, amount)`

Hard-set balance, not only increment.

Needed because insufficient-balance tests require exact zero/low balances.

Cases:
- 620-628, 638-653, 670-677.

### `qa.wallet.getBalance(userUuid)` and `qa.wallet.getTransactions(userUuid)`

Needed for numeric assertions, bonus deduction, and cleanup.

Cases:
- bonus accrual/deduction: 691, 696-714;
- booking/extension insufficient balance checks.

### `qa.wallet.setBonus(userUuid, amount)` / `qa.wallet.clearBonuses(userUuid)`

Cases:
- 691, 696-714.

### `qa.pricing.setFirstSessionState(userUuid, state)`

Needed for first-session discount and next-session bonus behavior.

Cases:
- 712-714.

### `qa.pricing.getExpectedQuote(opts)`

Return server-calculated quote before booking/extension.

Needed to avoid duplicating pricing formulas in tests.

Cases:
- 613-677, 696-714.

## Stripe / payment APIs

### `qa.payment.setProvider(userUuid, provider)`

Providers:
- store_new;
- Stripe.

Cases:
- Stripe flows: 629-636, 654-661;
- top-up screen/payment-method branching: 628, 653.

### `qa.stripe.createTestPaymentIntent(opts)` / `qa.stripe.confirmTestPayment(intentId, outcome)`

Outcomes:
- success;
- declined;
- cancelled;
- 3DS/auth required and completed.

Cases:
- Stripe Book Now and Book for time: 629-636, 654-661.

### `qa.payment.getLastPayment(userUuid | sessionUuid)`

Needed to assert amount, provider, status, linked booking/session.

Cases:
- all Stripe cases and insufficient-balance top-up cases.

### `qa.payment.cleanup(userUuid | paymentId)`

Needed to avoid accumulating stale pending Stripe payments on shared staging.

## Visual / Figma automation support

### Golden screenshot baseline runner

Needed abilities:
- capture stable screenshots at fixed device size/theme/font scale;
- mask dynamic text/time/avatar regions;
- compare against approved baselines or Figma exports;
- report pixel diff threshold.

Cases:
- session UI checks: 692-695;
- profile Hero animation visual checks: 722-724;
- media viewer animation/layout checks: 604-610.

## Recommended implementation order

1. `qa.resetUserState`, `qa.testClock`, and `qa.snapshot.getState`.
2. Session/wallet/pricing APIs for duration, bonus, cancellation, extension, and exact balance tests.
3. Chat fixture/event APIs for message types, unread/read, edit/delete, block/mute/clear, pagination, and input modes.
4. Media fixture/upload/download controls.
5. Expert fixtures for status, availability, language, coupon, geo, and profile modes.
6. Stripe test-payment helpers.
7. Device harness helpers for network, multi-device, push/deeplink, and golden screenshots.

Once items 1-3 exist, most remaining non-payment PR cases can be automated. Stripe/media/visual cases need their own fixture layers before they can be stable in CI.
