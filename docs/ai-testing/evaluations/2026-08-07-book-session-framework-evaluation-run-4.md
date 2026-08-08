# Booking Session Framework Efficiency Evaluation — Run 4

## Scope

Regenerate the paid-session booking flow through Codex CLI from spec version 1.1.0, execute it once
on the Android emulator, and measure whether the Run 3 improvements make the framework more useful
without adding business logic, retries, hard waits, or weaker assertions.

## Executive Result

The framework behaved correctly and economically, but the application/backend still did not open
the booking form. Codex generated a 4,053-byte flow on its first attempt. The candidate passed
integrity, lint, selector provenance, and semantic review, then a single Maestro run failed closed
because `Book session` was absent after both allowed `Book Now` attempts.

The runtime portion improved: Maestro completed in approximately **82 seconds**, versus 95 seconds
in Run 3. The bounded booking recovery fell from about **45.3 seconds to 25.166 seconds**. Total
pipeline time increased to **203.192 seconds** only because this Codex invocation took 97.745
seconds instead of 55.777 seconds; the framework did not retry generation.

## Correlated Metrics

| Stage | Run 4 | Change from Run 3 |
| --- | ---: | ---: |
| Total pipeline | 203.192 s | +27.753 s |
| Validation | 0.043 s | unchanged |
| Device setup | 2.758 s | -0.044 s |
| Discovery | 13.678 s; 2 captures | -0.563 s |
| Task construction | 0.635 s | -0.035 s |
| Codex generation | 97.745 s; first attempt | +41.968 s |
| Gate | 88.265 s | -13.551 s |
| Maestro execution | approximately 82 s | approximately -13 s |
| Booking retry block | 25.166 s | approximately -20.1 s |

Counters remained exact: one reused-emulator boot boundary, one fresh install, two discovery
captures, one generation attempt, one review, one gate, and one Maestro run.

## Runtime Evidence

The sanitized command stream proves the following sequence:

1. Authentication, existing-chat opening, message entry, send, and the new composer-return
   assertion all completed.
2. `add-balance.js` completed in 932 ms and `assign-chat.js` completed in 744 ms. Neither helper
   produced a non-2xx failure.
3. The 6,000 ms animation bound settled in 426 ms. The app remained in the chat, so the conditional
   Chats-reopen branch was skipped. `Book Now` was then visible in 131 ms.
4. The first semantic `Book Now` tap targeted the actual accessible control and completed. The
   8,000 ms `Book session` wait failed.
5. The one allowed recovery detected the transient modal, tapped `OK`, tapped the same semantic
   `Book Now` control again, and exhausted the second 8,000 ms wait.
6. The terminal hierarchy contained the transient error modal and `OK`, but neither `Book Now` nor
   `Book session`. This is a product/data/environment rejection, not selector drift and not an API
   fixture failure. The available evidence does not distinguish unavailable slots from another
   backend booking error.

JUnit correctly reports one total testcase, zero passed, one failed, zero errors, and zero skipped.
No confirmation or My Sessions assertion ran after the blocking transition.

## Durable Evidence Safety

- Raw Maestro output, JUnit, debug JSON, logs, scripts, filenames, and screenshots remained inside
  a private temporary boundary and were removed after projection.
- The durable JUnit is a canonical verdict projection tied to the exact executed flow path.
- All three `runScript` bodies are replaced by SHA-256/byte-count markers.
- The screenshot is recorded as omitted because no image-level sanitizer exists.
- A value-based scan checked 11 configured sensitive values across all 8 durable gate files and
  found zero exact matches.
- The gate directory is mode `0700`; the sanitized debug files and JUnit are mode `0600`.

Evidence:

- Pipeline: `.ai-runs/e2e/1786134479513-pb-book-session-framework-eval/pipeline.json`
- Generation: `.ai-runs/1786134496653-FLOW-PB-BOOK-EVAL-001/manifest.json`
- Gate summary: `.android-runs/gate-1786134594505-pb-book-session-framework-eval/gate-summary.json`
- Sanitized evidence manifest:
  `.android-runs/gate-1786134594505-pb-book-session-framework-eval/maestro-debug/evidence-manifest.json`
- Canonical JUnit: `.android-runs/gate-1786134594505-pb-book-session-framework-eval/report.xml`

## Implemented Improvements

- Spec v1.1.0 requires variable-only OTP input, a post-send composer oracle, exact API-helper order,
  bounded post-assignment stabilization, and an exact 8,000 ms booking-CTA timeout.
- The semantic reviewer now enforces exact timeout values declared by the automation contract.
- Flutter landing discovery accepts only target-content descendants and rejects foreign Android
  notifications.
- Discovery emits an exact capture-attempt marker consumed by the pipeline metrics.
- Maestro evidence is projected fail-closed with bounded size/count, regular-file/symlink checks,
  generic and exact-value redaction, opaque artifact filenames, canonical JUnit, owner-only
  permissions, and no unsanitized process output.
- The text-selector advisory now recognizes simple full-label alternation such as
  `(Chats|Start free chat)` as intentional regex instead of emitting a false warning.

## Lean Follow-up Plan

1. **Measure negative conditional cost before changing behavior.** Two absent `runFlow.when`
   probes cost roughly 7.2 seconds each (`Start free chat` and post-assignment `Chats`). Keep the
   stable behavior now; investigate whether the installed Maestro version exposes a bounded
   condition probe. Do not replace it with coordinates, hard waits, or unconditional taps.
2. **Separate model latency from framework latency in reporting.** The correlated manifest already
   makes this visible. Add rolling medians only after several real runs; one slow Codex call is not
   evidence for retries or another provider layer.
3. **Improve booking failure classification only with a real signal.** If the staging API can
   expose slot readiness or a typed booking error without changing the product behavior under
   test, record that signal. Until then, keep NEG-002 fail-closed and do not infer “no slots” from a
   generic modal.
4. **Keep screenshot omission deliberate.** Add image evidence only with per-image masking and a
   post-mask leak check. The sanitized command hierarchy/log already localizes this failure.
5. **Do not add retry logic.** The current one recovery is sufficient to prove the modal is
   reproducible; more retries would only spend staging time and hide the application failure.

## Final Verification

- `ai:test:self`: 225 tests passed, 0 failed.
- Evaluation spec validation: passed with 0 warnings.
- Generated-flow semantic review: 0 errors and 4 expected advisories for required scripts and
  reviewed accessibility/coordinate exceptions.
- Spec drift: the generated v1.1.0 target is current; the command exits nonzero only for the
  intentionally retained `pb-book-session-framework-eval.draft.md` whose target is
  `NEEDS_REVIEW`.
- The final verification also exposed and fixed a test-only concurrency race: maintained-flow
  enumeration no longer enters hidden temporary fixture directories created by parallel
  semantic-review tests.
