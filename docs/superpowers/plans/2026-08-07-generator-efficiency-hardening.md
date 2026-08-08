# Generator Efficiency Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `mobile:e2e` fail early on wrong discovery state/evidence, use deterministic CLI generation, record correlated timings, avoid duplicate install/review work, and handle the observed transient booking modal once.

**Architecture:** Add three focused pure/service modules—discovery assessment, CLI generation, and pipeline recording—then route existing CLIs through them. Preserve standalone commands; change only the end-to-end composite's order and install/review behavior. Apply the existing reviewed modal-dismiss pattern to the booking control.

**Tech Stack:** Node.js ESM, `node:test`, Maestro 2.6.1, Android platform tools, Codex CLI, Claude Code CLI.

## Global Constraints

- Do not implement the credential/fixture-broker security redesign in this plan.
- Do not invent an availability or slot-readiness API.
- Use `shell: false` for every child process.
- No hard waits; existing bounded discovery polling remains condition-driven and reports attempts/duration.
- `--no-launch` must preserve the current screen for failure diagnosis.
- A failed generation must not write the target flow.
- The existing control spec/flow may change only for the documented transient modal recovery; business assertions may not be weakened.
- This workspace has no Git metadata: skip worktree, branch, and commit steps while preserving all test/review gates.

---

### Task 1: Deterministic discovery and evidence identity

**Files:**

- Create: `scripts/ai/lib/discovery-evidence.mjs`
- Create: `scripts/ai/__tests__/discovery-evidence.test.mjs`
- Modify: `scripts/ai/ui-discover.mjs`
- Modify: `scripts/ai/create-generation-task.mjs`

**Interfaces:**

- Produces `filterDiscoveryElements(elements)`, `inferObservedScreen(elements)`, `assessDiscoveryEvidence(elements)`, and `assertArtifactIdentity(artifact, expected)`.
- Discovery artifact adds `appId`, `apkSha256`, `deviceSerial`, `launchStateExpected`, `launchStateApplied`, `observedScreen`, `attempts`, `durationMs`, `appOwnedElementCount`, and `rejectedElementCount`.

- [ ] **Step 1: Write failing pure tests**

Test that accessibility-text Android notifications and `android:id/content` are rejected; landing, Chats, Chat, booking, and sessions screens are inferred; zero app-owned candidates throw `EVIDENCE_GAP`; and missing/wrong spec/app/APK identity throws an identity error.

- [ ] **Step 2: Run the focused test and confirm red**

Run: `node --test scripts/ai/__tests__/discovery-evidence.test.mjs`

Expected: FAIL because `discovery-evidence.mjs` does not exist.

- [ ] **Step 3: Implement pure evidence assessment**

Use both `text` and `accessibilityText` for filtering/inference. Treat `android:id/content`, screen-lock notifications, serial-console notifications, status/navigation chrome, and launcher nodes as rejected evidence. Preserve real app labels and selector candidates.

- [ ] **Step 4: Apply launch state and identity in discovery**

For non-`--no-launch` discovery, resolve app/APK once. If spec launch state is `fresh`, require successful `clearApp(env, appId)` before `launchApp`. Count every hierarchy attempt and measure the complete capture duration. Continue to use bounded content polling; throw instead of writing a system-only artifact.

- [ ] **Step 5: Enforce identity in task construction**

Auto-selection must require spec path/hash plus app ID and APK hash. An explicit `--ui-artifact` must pass the same validation. Change selector instructions from an unconditional coordinate ban to: only matching live evidence, approved repository evidence, or an exact reasoned exception declared by the spec.

- [ ] **Step 6: Add bounded approved PsychicBook evidence**

For `net.psychicbook.app`, embed the selector/navigation/login/booking sections of `docs/ai-testing/app-knowledge.md` and the names/content of relevant `flows/_screens/pb-*.yaml` files. Mark it as reviewed repository evidence, separate from live evidence, and cap it at 20,000 characters.

- [ ] **Step 7: Run focused and existing tests**

Run: `node --test scripts/ai/__tests__/discovery-evidence.test.mjs scripts/ai/__tests__/units.test.mjs`

Expected: PASS.

### Task 2: Deterministic CLI generation and structured failure records

**Files:**

- Create: `scripts/ai/lib/cli-generation-adapter.mjs`
- Create: `scripts/ai/__tests__/cli-generation-adapter.test.mjs`
- Modify: `scripts/ai/ai-generate.mjs`
- Modify: `scripts/ai/lib/ai-client.mjs`

**Interfaces:**

- Produces `selectCliGenerationBrain(env, hasBinaryFn)` and `runCliGeneration(prompt, options)` returning `{ yaml, adapter, elapsedMs, outputBytes }`.
- `ai-generate.mjs` writes `manifest.generation = { status, adapter, elapsedMs, outputBytes, reason, completedAt }` for both pass and fail.

- [ ] **Step 1: Write fake-CLI tests**

Use an injected `spawnSyncImpl` to assert: Codex prompt is stdin, not argv; cwd is a private temp directory; argv includes `exec`, `-`, `--skip-git-repo-check`, `--sandbox read-only`, `--ephemeral`, `--ignore-user-config`, `--ignore-rules`, `--output-schema`, and `--output-last-message`; valid `{ "yaml": "..." }` is accepted; timeout, nonzero, malformed JSON, missing YAML, output over 2 MiB, and implausible Maestro YAML fail with typed bounded messages.

- [ ] **Step 2: Run focused test and confirm red**

Run: `node --test scripts/ai/__tests__/cli-generation-adapter.test.mjs`

Expected: FAIL because the adapter does not exist.

- [ ] **Step 3: Implement CLI-only generation selection**

`auto` chooses Claude first and Codex second and ignores REST keys. Forced values are only `auto`, `claude`, and `codex` plus their `-cli` aliases. Keep legacy `selectBrain` behavior for non-generation callers.

- [ ] **Step 4: Implement isolated Codex/Claude invocation**

Codex uses the exact flags asserted by the test and a JSON schema `{ type: object, required: [yaml], additionalProperties: false }`. Claude uses non-interactive stdin and must return the same JSON object. Both enforce a 180,000 ms default timeout and 2 MiB final-output ceiling. Always remove the temporary directory in `finally`.

- [ ] **Step 5: Route generation and record every outcome**

`ai-generate.mjs` accepts `--brain auto|claude|codex`, calls the adapter, writes the target only after plausibility parsing, and records success/failure in the adjacent manifest. On failure, print the typed reason and exit nonzero without writing the target.

- [ ] **Step 6: Run focused and existing tests**

Run: `node --test scripts/ai/__tests__/cli-generation-adapter.test.mjs scripts/ai/__tests__/units.test.mjs`

Expected: PASS.

### Task 3: Correlated pipeline metrics and removal of duplicate work

**Files:**

- Create: `scripts/ai/lib/pipeline-recorder.mjs`
- Create: `scripts/ai/__tests__/pipeline-recorder.test.mjs`
- Modify: `scripts/orchestrate.mjs`
- Modify: `scripts/ai/generated-flow-gate.mjs`

**Interfaces:**

- Produces `createPipelineRecorder({ runId, specPath, now, writeFile })` with `startStage(name)`, `finishStage(name, details)`, `failStage(name, error, details)`, `increment(counter)`, and `snapshot(status)`.
- E2E manifest path is printed as `Pipeline evidence: <relative path>` and contains `validation`, `device`, `discovery`, `task`, `generation`, and `gate` stages.

- [ ] **Step 1: Write recorder and orchestration contract tests**

Test deterministic stage durations using a fake clock, first-failure preservation, atomic snapshot JSON, counters, and the e2e stage order `validation -> device -> discovery -> task -> generation -> gate` with no standalone review stage.

- [ ] **Step 2: Run focused test and confirm red**

Run: `node --test scripts/ai/__tests__/pipeline-recorder.test.mjs`

Expected: FAIL because the recorder does not exist.

- [ ] **Step 3: Implement the recorder**

Persist after every transition under `.ai-runs/e2e/<run-id>/pipeline.json`. Record start/end ISO timestamps, elapsed milliseconds, terminal status/failure stage, counters, and bounded error messages. Use a same-directory temporary file plus rename for each snapshot.

- [ ] **Step 4: Reorder and simplify e2e**

Validate before `up`. Call `up(env, { fresh: true })` so e2e performs one uninstall/install. Check every child status, including discovery and task creation. Remove the standalone review stage. Invoke the gate with `GATE_FRESH_INSTALL=false` because the exact APK was freshly installed by this pipeline.

- [ ] **Step 5: Add strict brain option and evidence linkage**

Parse `--brain auto|claude|codex`, pass it to `ai-generate`, extract discovery/task/target/gate evidence paths, and record them. Preserve `--keep-emulator` cleanup behavior without masking the primary failure.

- [ ] **Step 6: Make gate skip explicit in output**

When `GATE_FRESH_INSTALL=false`, print `Stage C: reusing pipeline fresh install` so evidence explains the single-install decision. Standalone `ai:test:gate` keeps its current fresh-install default.

- [ ] **Step 7: Run focused and existing tests**

Run: `node --test scripts/ai/__tests__/pipeline-recorder.test.mjs scripts/ai/__tests__/units.test.mjs`

Expected: PASS.

### Task 4: Bounded Book Now modal recovery and end-to-end verification

**Files:**

- Modify: `flows/regression/pb-book-session.yaml`
- Modify: `specs/pb-book-session.md`
- Modify: `specs/pb-book-session-framework-eval.md`
- Modify: `docs/ai-testing/app-knowledge.md`
- Test: `scripts/ai/__tests__/units.test.mjs`

**Interfaces:**

- Booking transition remains one Maestro `retry` block. It dismisses `.*something went wrong.*` through `OK`, then taps `Book Now`, then waits for `.*Book session.*`, with `maxRetries: 1`.

- [ ] **Step 1: Add a static regression assertion**

Extend the flow-review test coverage to prove the booking block contains modal dismissal before `Book Now`, has `maxRetries: 1`, and preserves the `Book session` assertion plus final `Session with` assertion.

- [ ] **Step 2: Run the focused test and confirm red**

Run: `node --test scripts/ai/__tests__/units.test.mjs`

Expected: FAIL on the missing booking recovery sequence.

- [ ] **Step 3: Apply the reviewed recovery pattern**

Add the conditional modal-dismiss flow as the first retry command and reduce booking retries from three to one. Update both specs' stability/selector wording to allow this exact transition retry without changing business outcomes. Recompute exact drift headers with `ai:flow:fix-header`; do not edit hashes manually.

- [ ] **Step 4: Run all static verification**

Run: `npm run ai:test:self`

Run: `npm run ai:spec:validate -- specs/pb-book-session.md`

Run: `npm run ai:test:review -- --spec specs/pb-book-session.md --test flows/regression/pb-book-session.yaml`

Run: `npm run ai:spec:drift`

Expected: all framework tests and the control spec/review pass; drift may still report the intentionally absent evaluation target but must not report the control flow.

- [ ] **Step 5: Run real fresh discovery without the evaluation wrapper**

Run: `npm run mobile:up`

Run: `npm run ai:ui:discover -- --spec specs/pb-book-session-framework-eval.md --screen landing`

Expected: artifact reports `launchStateApplied: fresh`, `observedScreen: landing`, matching app/APK identity, no system notifications/generic root, and at least one app-owned element.

- [ ] **Step 6: Run direct Codex generation without the evaluation wrapper**

Run: `npm run ai:generate-test -- specs/pb-book-session-framework-eval.md`

Run: `AI_BRAIN=codex npm run ai:brain:generate -- <printed-task> --brain codex --out flows/regression/pb-book-session-framework-eval.yaml`

Expected: direct Codex invocation does not fail the non-Git trust check. A valid candidate proceeds to review; an invalid/refused candidate leaves the target absent and records a structured failure.

- [ ] **Step 7: Run the control gate and inspect JUnit**

Run: `npm run ai:test:gate -- --spec specs/pb-book-session.md --test flows/regression/pb-book-session.yaml`

Expected: if the transient modal occurs, it is dismissed before the single retry. Acceptance is determined only by JUnit; a product/backend failure remains a truthful nonzero result.

- [ ] **Step 8: Stop the emulator and verify final state**

Run: `npm run mobile:down`

Run: `npm run mobile:emu:status`

Expected: emulator stopped; final report states exactly which real stages passed or failed.

