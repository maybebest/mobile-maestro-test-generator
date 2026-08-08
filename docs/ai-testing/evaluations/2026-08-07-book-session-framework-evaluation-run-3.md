# Booking Session Framework Efficiency Evaluation — Run 3

## Scope

First complete prompt-to-emulator evaluation after the deterministic discovery, CLI-only
generation, correlated pipeline, selector-provenance, and single-install changes. This run used
spec version 1.0.0 and Codex CLI. It is the baseline for the narrower runtime changes evaluated in
Run 4.

## Result

Codex produced a valid generated flow on its first attempt. Lint and static review passed, and the
single Maestro execution reached the real `Book Now` transition. The application returned the
transient `Oops, something went wrong, please try again.` modal after both the initial semantic
tap and the one allowed recovery tap. `Book session` never appeared, so the JUnit-backed gate
failed with one failed testcase.

No runtime acceptance is claimed. Every step before `Book Now` completed, including authentication,
chat opening, message send, balance top-up, and expert assignment.

## Metrics

| Stage | Result |
| --- | ---: |
| Total pipeline | 175.439 s |
| Validation | 0.043 s |
| Device setup | 2.802 s |
| Discovery | 14.241 s; 2 captures |
| Task construction | 0.670 s |
| Codex generation | 55.777 s; first attempt; 3,766 bytes |
| Gate | 101.816 s |
| Maestro runtime | approximately 95 s |
| JUnit | 1 total; 0 passed; 1 failed; 0 error; 0 skipped |

Counters were exactly one boot boundary, one fresh install, one generation attempt, one review,
one gate, and one Maestro run.

## Evidence

- Pipeline: `.ai-runs/e2e/1786132391839-pb-book-session-framework-eval/pipeline.json`
- Generation: `.ai-runs/1786132409643-FLOW-PB-BOOK-EVAL-001/manifest.json`
- Gate summary: `.android-runs/gate-1786132465522-pb-book-session-framework-eval/gate-summary.json`

The old Maestro debug projection from this run predates the durable-evidence sanitizer and is not
shareable. Its directory was restricted to owner-only permissions after the audit; historical raw
files were not deleted or rewritten.

## Improvements Derived from This Run

- Enter the OTP only through `${TEST_LOGIN_CODE}`, never as a YAML literal.
- After send recovery, assert that `Type your message here…` is visible so a historical message
  bubble alone cannot satisfy the send contract.
- Make the possible post-assignment Chats recovery explicit and bounded.
- Reduce the `Book session` observable wait from 15,000 ms to the evidence-backed 8,000 ms without
  adding retries.
- Keep the single modal-dismiss recovery and all business assertions unchanged.
- Publish only sanitized Maestro debug/JUnit evidence on future runs.

