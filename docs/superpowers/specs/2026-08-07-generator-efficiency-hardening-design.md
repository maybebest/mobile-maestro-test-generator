# Generator Efficiency Hardening Design

**Status:** Approved by the user's instruction to implement the Run 2 improvements

**Date:** 2026-08-07

## Purpose

Make the existing `mobile:e2e` path reject bad state/evidence early, invoke Codex deterministically, record useful stage metrics, avoid duplicate work, and recover once from the observed transient PsychicBook `Book Now` error.

This is a focused efficiency hardening slice. It does not implement the separate credential/fixture-broker security redesign and does not invent an availability API that is absent from the repository contract.

## Decisions

1. Validate the spec before emulator boot or APK installation.
2. `mobile:e2e` performs one fresh APK installation. The downstream gate reuses that exact installation and the flow's declared launch state.
3. Discovery applies `Launch State: fresh` by clearing app data before launch unless `--no-launch` is explicitly used for failure-screen diagnosis.
4. Discovery removes system notification/accessibility noise and generic root nodes, records app/APK/device identity, capture attempts, duration, applied launch state, and an inferred screen label.
5. Empty or system-only discovery fails as `EVIDENCE_GAP`; a failed clear/launch fails as `STATE_MISMATCH`. No AI call follows either failure.
6. Generation artifacts are accepted only when spec hash, app ID, and APK hash match the current run. Legacy artifacts without identity are not auto-selected.
7. The generation task may use three selector sources: matching live evidence, the spec's declared selector exceptions, and bounded approved PsychicBook app knowledge/reusable screen flows. It no longer globally forbids an exception that the spec explicitly requires.
8. Codex generation runs from a private temporary directory, reads the prompt from stdin, uses non-Git/read-only/ephemeral operation, and returns a JSON-schema-constrained `{ "yaml": string }` final response. The model never receives a repository target path as a writable location.
9. Generation failures update the run manifest with stage, elapsed time, adapter, bounded reason, and output metadata instead of collapsing into an unrecorded fence error.
10. `mobile:e2e` writes one correlated pipeline manifest after every transition. It removes the standalone review because the gate already performs lint and review.
11. The booking control keeps a bounded retry because repository app knowledge identifies the modal as transient, but each retry first dismisses the known `Oops...` modal. One retry after the initial attempt is sufficient for this hardening slice.

## Components

### Discovery assessment

`scripts/ai/lib/discovery-evidence.mjs` owns pure filtering, screen inference, and evidence assessment. `ui-discover.mjs` owns device operations and writes an artifact only after the assessment passes.

The assessment result is:

```js
{
  elements,
  observedScreen,
  appOwnedElementCount,
  rejectedElementCount,
  quality: 'usable'
}
```

Failures use typed errors whose messages begin with `EVIDENCE_GAP:` or `STATE_MISMATCH:`.

### CLI generation adapter

`scripts/ai/lib/cli-generation-adapter.mjs` exposes:

```js
runCliGeneration(prompt, {
  brain: 'codex' | 'claude',
  env,
  timeoutMs,
  spawnSyncImpl,
  now
}) -> { yaml, adapter, elapsedMs, outputBytes }
```

Only CLI brains are valid for generation. Existing provider behavior outside generation remains compatible.

### Pipeline recorder

`scripts/ai/lib/pipeline-recorder.mjs` exposes a small recorder with `startStage`, `finishStage`, `failStage`, and `write`. Its JSON contains stage timings/statuses plus boot/install/review/generation/gate counts and artifact paths.

### Runtime recovery

The existing booking flow follows the already documented working pattern from `pb-cancel-session.yaml`: dismiss a visible transient error, tap `Book Now`, and wait for `Book session`. It performs at most one retry after the initial attempt.

## Error Handling

- Spec validation failure: terminate before device work.
- Device clear/launch failure: `STATE_MISMATCH`, no artifact and no AI call.
- No app-owned evidence: `EVIDENCE_GAP`, no task and no AI call.
- Artifact identity mismatch: task construction fails before AI.
- CLI timeout, nonzero exit, malformed JSON/schema, oversize output, or implausible Maestro YAML: generation fails and records structured metadata; target remains unwritten.
- Gate failure: pipeline manifest links the gate evidence and preserves its nonzero result.

## Test Strategy

- Pure unit tests for discovery filtering, screen inference, identity validation, CLI argv/stdin/schema parsing, failure recording, and pipeline timing/counts.
- Hermetic orchestration tests with injected fake stage runners proving validation precedes device setup and successful e2e requests one install and one review path.
- Existing AI/healer tests remain green.
- A real emulator run validates fresh discovery, direct Codex invocation without the evaluation wrapper, and the booking control's modal recovery.

## Acceptance Criteria

1. An invalid spec causes zero boot/install calls.
2. Fresh discovery cannot return the prior authenticated Chats state and contains no Android notification or generic root candidates.
3. Discovery artifacts include `appId`, `apkSha256`, `deviceSerial`, `launchStateApplied`, `observedScreen`, `attempts`, and `durationMs`.
4. Mismatched or legacy identity-less artifacts cannot feed generation.
5. Codex receives no prompt in argv, works outside Git without the evaluation wrapper, and returns schema-validated YAML.
6. Every generation failure is present in the generation/pipeline manifest with elapsed time and a bounded reason.
7. `mobile:e2e` validates before boot, performs one install, does not run standalone review, and records every stage.
8. The booking control dismisses the known transient error before its single retry and no longer ends merely because the modal hides `Book Now`.
9. `npm run ai:test:self` and `npm run ai:spec:drift` report their truthful final states; device acceptance is claimed only from JUnit.

## Self-Review

- No placeholders or deferred implementation markers.
- Security and unknown availability API work are explicitly out of scope rather than silently approximated.
- The design preserves standalone diagnostic commands and `--no-launch` failure capture.
- The selector policy consistently allows only spec-declared exceptions and approved repository evidence.

