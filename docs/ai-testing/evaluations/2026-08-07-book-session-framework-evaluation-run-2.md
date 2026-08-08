# Booking Session Framework Efficiency Evaluation — Run 2

## Scope

Repeat the same PsychicBook booking-generation case without framework source changes and evaluate execution efficiency, repeatability, automation coverage, and diagnostic usefulness. Security remediation is outside this run's scoring; unsafe raw output from the new run was still excluded from retained evidence.

The known Codex non-Git trust defect was bypassed with the same evaluation-only wrapper used in Run 1. No framework source was changed. Without this workaround, the current adapter would stop earlier and the deeper discovery/generation behavior measured here would not be reached.

## Executive Result

The public generation composite spent **162.59 seconds**, exited nonzero, generated **zero** candidate flows, and therefore executed **zero** generated-flow reviews or emulator gates. The immutable booking control then spent **83.25 seconds** in its gate and reproduced the same runtime failure boundary as Run 1.

Total evaluation wall time for the two measured commands was **245.84 seconds**. The result was no generated test plus one reproducible failed control execution.

## Generation Composite

Command: `mobile:e2e -- --spec specs/pb-book-session-framework-eval.md --keep-emulator`

| Metric | Result |
| --- | --- |
| Starting state | Emulator off; target absent |
| Codex launch | Evaluation-only non-Git/read-only wrapper |
| Total wall time | 162.59 s |
| Exit | 1 |
| Emulator boots | 1 |
| APK installs before generation failure | 1 |
| Spec validation | Pass, 0 warnings |
| Discovery artifact | `.ai-runs/ui-discovery/1786119526553-FLOW-PB-BOOK-EVAL-001/selector-candidates.json` |
| Discovery elements | 20 |
| Generic root | 1 |
| Android notification noise | 2 |
| Dynamic historical chat rows | 10 |
| Critical login/composer/booking controls | 0 |
| Observed state | Existing logged-in `Chats` state, inconsistent with spec `Launch State: fresh` |
| Task size | 13,424 bytes |
| AI result | No fenced Maestro YAML |
| Candidate written | No |
| Static review invocations | 0 |
| Generated-flow gate invocations | 0 |

The framework correctly stopped after the AI stage failed, so it did not waste a review or emulator execution on a missing candidate. It did, however, boot an emulator, install an APK, run discovery, build a 13 KB task, and wait for the CLI response before discovering that the evidence could not support the requested flow.

## Discovery Repeatability

Both discovery artifacts are bound to the same spec path and the same spec hash `12885c70a38a0b95c7109222822378ab358afaa351cf522a44698506ac094b14`:

| Run | Elements | Captured state | Booking-critical coverage |
| --- | ---: | --- | ---: |
| Run 1 | 4 | Landing screen plus system noise | 0 |
| Run 2 | 20 | Stale logged-in Chats plus history/system noise | 0 |

The element-count increase is not progress. `mobile:up` performs an update install and discovery launches without applying the spec's fresh state. Both artifacts have `screen: null` and omit app ID, APK hash, and device identity. The same spec can therefore produce materially different generation inputs depending on prior device state.

## Immutable Control Gate

Command: `mobile:test -- --spec specs/pb-book-session.md --test flows/regression/pb-book-session.yaml`

| Metric | Result |
| --- | --- |
| Total gate wall time | 83.25 s |
| Emulator | Reused |
| Fresh installs | 1 |
| Lint | Pass |
| Static review | Pass |
| Maestro runtime | 1 m 15 s |
| JUnit | 1 total, 0 passed, 1 failed, 0 skipped |
| First divergence | `Book session` absent after successful `Book Now` tap |
| Terminal symptom | `Book Now` not found after error modal covered the chat |
| Retry block | 20.851 s |
| Time after first known failure | approximately 9.55 s |

Evidence:

- `.android-runs/gate-1786119667383-pb-book-session/report.xml`
- `.android-runs/gate-1786119667383-pb-book-session/verdict.json`
- `.android-runs/gate-1786119667383-pb-book-session/redacted-runtime-summary.md`
- failure screenshot under the same gate directory

Run 2 confirms that the runtime boundary is reproducible. Login, chat opening, message send, both API scripts, chat reopening, `Book Now` visibility, and the first tap all completed. The expected booking form did not appear and the application displayed `Oops, something went wrong, please try again.`

## What Is Efficient Today

- Spec validation, lint, and static review are fast and deterministic.
- Generation fails closed and does not leave a target file.
- The composite stops before review/gate when generation fails.
- The real runtime failure reproduced at the same boundary and duration.

## Highest-Value Efficiency Improvements

### P0 — Validate before device work

Validate and compile the input before booting the emulator or installing the APK. Persist stage durations and statuses. Invalid input should cost no device startup.

### P0 — Make discovery state deterministic

Apply the spec launch state before capture. A fresh spec must clear app data before discovery. Record the observed screen/state and fail `STATE_MISMATCH` when it differs, rather than sending stale evidence to the CLI.

### P0 — Reject insufficient evidence before the AI call

Filter system notifications, generic roots, and dynamic historical compound labels. Require at least one app-owned selector for the current screen and a declared provenance path for later screens. This run had zero critical controls; it should have ended as `EVIDENCE_GAP` before spending the AI-generation time.

### P0 — Persist structured AI failure results

Require schema output and record model/adapter, elapsed time, output size/hash, and a sanitized final refusal/validation reason even on failure. The current generic “no fenced YAML” loses the information needed to decide whether another generation attempt is useful.

### P0 — Emit one correlated efficiency manifest

Record `totalMs`, each stage's `status` and `elapsedMs`, boot/install counts, discovery attempts, observed-state match, generation attempts, review count, Maestro runs, retry count, artifact hashes, and final JUnit counts. The framework currently exposes only ad-hoc console output and total shell timing.

### P1 — Stop retries when a blocking application error appears

After the first successful `Book Now` tap, the modal made further taps invalid. Detecting the blocking error would save roughly 9.55 seconds and preserve the real first divergence instead of ending on a selector symptom.

### P1 — Replace backend readiness assumptions with a condition

The two fixture calls each returned in under one second, but `waitForAnimationToEnd` does not prove that assignment/slots are ready. A bounded readiness condition after assignment can fail earlier with a useful reason and avoid spending the full UI flow on an unavailable booking state.

### P1 — Remove duplicate work from the successful path

The composite installs during `up`, while the gate performs another fresh install. It also runs standalone static review immediately before a gate that repeats review. Keep one justified clean install and one static policy invocation per accepted attempt.

## Efficiency Verdict

The deterministic validators and fail-closed target handling are useful, but the current framework is not yet efficient as an end-to-end generator. It spends most of its time on device/AI work using state-mismatched evidence, produces no candidate, does not retain structured stage metrics, and requires separate manual execution to learn whether the known control still fails. The first optimization should be early deterministic rejection of invalid state/evidence, not a faster model or more retries.
