# Production Mobile Generator Refactoring Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task by task, with review checkpoints after each P0 task.

**Goal:** Make one trusted-user command compile a test case, generate a grounded private Maestro candidate with Claude/Codex CLI, execute it on the resolved Android app, and publish it only on a sanitized passing verdict.

**Architecture:** Keep the existing Node/ESM layers, but route them through one small state-machine orchestrator. AI adapters return schema-validated text only. Deterministic services own input validation, app identity, fixture setup, discovery, policy, emulator execution, evidence, and atomic publication. Initial discovery seeds generation; later screens are grounded only through bounded execution evidence, approved screen subflows, or explicit selector exceptions.

**Tech Stack:** Node.js ESM, `node:test`, Maestro 2.6.1, Android platform tools, YAML policy helpers already in the repository, Claude Code CLI, and Codex CLI.

**Real-run baseline:** [`2026-08-07-book-session-framework-evaluation.md`](../../ai-testing/evaluations/2026-08-07-book-session-framework-evaluation.md)

---

## P0 — Minimum Production Path

### Task 1: Add regression tests for the observed failures

**Files:**

- Create: `scripts/ai/__tests__/cli-brain-adapter.test.mjs`
- Create: `scripts/ai/__tests__/generation-workflow.test.mjs`
- Modify: `scripts/ai/__tests__/units.test.mjs`
- Test fixtures: `scripts/ai/__tests__/fixtures/fake-codex.mjs`
- Test fixtures: `scripts/ai/__tests__/fixtures/fake-claude.mjs`

**Step 1: Write failing CLI-boundary tests**

Verify with fake executables that prompts arrive on stdin, cwd is a private temporary directory, the repository path is absent from argv, only the explicit authentication/tool environment is inherited, timeout/nonzero/malformed/oversize output fail, and a valid schema response is returned as data rather than written to a repository path.

**Step 2: Write failing workflow-safety tests**

Cover these exact regressions:

- a failed candidate leaves a pre-existing published flow byte-for-byte unchanged;
- a discovery artifact with the wrong app ID or APK hash is rejected;
- system-only/noisy discovery is rejected;
- a nonzero discovery step stops orchestration;
- candidate content containing privileged fixture scripts is rejected;
- evidence containing a configured secret value makes finalization fail;
- the earliest retry failure is retained instead of only the terminal retry symptom.

**Step 3: Run the new tests and confirm they fail for the intended reasons**

Run: `node --test scripts/ai/__tests__/cli-brain-adapter.test.mjs scripts/ai/__tests__/generation-workflow.test.mjs`

Expected: FAIL only on missing production behavior, not fixture/setup errors.

**Step 4: Commit**

```bash
git add scripts/ai/__tests__
git commit -m "test: characterize production generator boundaries"
```

Skip the commit step when the workspace is not a Git repository.

### Task 2: Replace the current brain abstraction with isolated CLI text adapters

**Files:**

- Create: `scripts/ai/lib/cli-brain-adapter.mjs`
- Create: `scripts/ai/lib/brain-schemas.mjs`
- Modify: `scripts/ai/lib/ai-client.mjs`
- Modify: `scripts/ai/ai-doctor.mjs`
- Modify: `scripts/ai/ai-generate.mjs`
- Modify: `scripts/ai/__tests__/cli-brain-adapter.test.mjs`

**Step 1: Implement one adapter interface**

Expose `compileSpec`, `generateFlow`, and `repairFlow`. Each accepts typed input and returns parsed structured output. It never receives a target path and never writes repository files.

**Step 2: Implement the Codex adapter using supported local flags**

Invoke `codex exec` with prompt `-` on stdin, a private `0700` cwd, `--skip-git-repo-check`, `--sandbox read-only`, `--ephemeral`, `--ignore-user-config`, `--ignore-rules`, `--output-schema`, and `--output-last-message`. Use `shell: false`, a 180-second default timeout, a 2 MiB output ceiling, and a minimal allowlisted environment. Read and validate only the final-message file.

**Step 3: Implement the Claude adapter with equivalent isolation**

Use stdin/non-interactive mode, a private cwd, disabled project writes/tools where the installed CLI supports it, the same timeout/output limits, and the same response schemas. Detect unsupported flags by adapter version rather than silently weakening isolation.

**Step 4: Remove non-product brain modes**

Remove Anthropic REST, OpenAI REST, and `agent` selection from the public path. `auto` selects Claude first and Codex second; `--brain claude|codex|auto` is the complete public set.

**Step 5: Preserve useful failures safely**

Return a typed stage error containing exit kind and a bounded, redacted final message. Do not collapse a grounded refusal into “no YAML fence.”

**Step 6: Run tests**

Run: `node --test scripts/ai/__tests__/cli-brain-adapter.test.mjs scripts/ai/__tests__/units.test.mjs`

Expected: PASS.

### Task 3: Compile trusted input without a human-approval field

**Files:**

- Create: `scripts/ai/lib/test-contract.mjs`
- Create: `scripts/ai/lib/input-compiler.mjs`
- Create: `scripts/ai/lib/spec-renderer.mjs`
- Modify: `scripts/ai/import-spec.mjs`
- Modify: `scripts/ai/validate-flow-spec.mjs`
- Modify: `scripts/ai/lib/spec-parser.mjs`
- Modify: `scripts/ai/review-generated-flow.mjs`
- Modify: `specs/_template.md`
- Modify: `scripts/ai/__tests__/generation-workflow.test.mjs`
- Create: `scripts/ai/__tests__/contract-policy.test.mjs`

**Step 1: Define the smallest complete runtime contract**

Use a versioned JSON object covering identity, target path, app selector, launch state, tags, preconditions, ordered AC-linked steps, final outcome, negative failure rules, named fixtures, test-data references, stability rules, selector hints, and explicit selector exceptions. Do not include review status.

**Step 2: Validate model output at runtime**

Reject unknown top-level fields, missing AC mappings, invalid target roots, absolute/traversing paths, malformed variables, invented secrets, empty outcomes, and assumptions marked unresolved. Never repair validation errors by silently inserting defaults that alter behavior.

**Step 3: Close the current contract-policy gaps**

Include App Id, Preconditions, Network, and Generated Test Requirements in the behavioral hash. Read salient cases from `dataCasesJson.value`, require their business assertions as errors, and recursively enforce `Allowed Retries` against every `retry` command and approved subflow.

**Step 4: Render Markdown deterministically**

The readable spec is generated from the validated contract, and the behavioral hash is generated from its canonical behavioral fields. The raw model Markdown is never treated as the contract.

**Step 5: Reuse existing safe input extraction**

Keep Markdown/text/JSON/CSV/text-PDF extraction, but enforce the approved size/page/character limits before sending data to a CLI adapter. Support both `--prompt` and `--input`.

**Step 6: Convert legacy import to a diagnostic wrapper**

`ai:spec:import` calls the same compiler and produces a validated spec or fails. Remove `ai-draft`, `NEEDS_REVIEW`, and “human-reviewed” behavior from product validation.

**Step 7: Run tests**

Run: `node --test scripts/ai/__tests__/contract-policy.test.mjs scripts/ai/__tests__/generation-workflow.test.mjs scripts/ai/__tests__/units.test.mjs`

Expected: PASS for both prompt and file input; changing app/fixture/network/generated requirements changes the hash; retry is rejected when allowance is zero; unresolved, invented, or unasserted salient behavior fails closed.

### Task 4: Make app identity and selector provenance deterministic

**Files:**

- Create: `scripts/device/app-context.mjs`
- Create: `scripts/ai/lib/selector-provenance.mjs`
- Modify: `scripts/ai/ui-discover.mjs`
- Modify: `scripts/ai/create-generation-task.mjs`
- Modify: `scripts/ai/lib/hierarchy-runner.mjs`
- Modify: `scripts/ai/lib/selector-policy.mjs`
- Modify: `scripts/ai/review-generated-flow.mjs`
- Modify: `scripts/ai/__tests__/generation-workflow.test.mjs`
- Create: `scripts/ai/__tests__/ui-evidence.test.mjs`

**Step 1: Resolve one immutable app context**

Return `{ appId, apkPath, apkSha256, launchActivity, platform }` once. Verify the APK package equals a concrete requested app ID. Carry the same identity into spec, discovery, candidate review, install, execution, and manifest.

**Step 2: Tighten discovery validity**

Inspect both text and accessibility text; exclude Android notification/security chrome and generic root `content` nodes observed in the real run; require nonempty app-owned selector evidence; honor `--out`; and bind every artifact to spec hash, app ID, APK hash, and device serial. Reject stale, mismatched, empty, system-only, or truncated artifacts. Apply the same identity checks to an explicit `--ui-artifact`.

**Step 3: Replace the impossible one-source selector rule**

Allow a selector only when it is present in a matching discovery artifact, owned by an approved recursively reviewed `_screens` subflow, or declared as a reasoned exception in the compiled contract. Keep coordinates forbidden by default; allow only the exact declared exception.

**Step 4: Keep multi-screen discovery execution-guided**

Do not build a crawler and do not connect `explore-flow.mjs` as-is. Seed generation with the launch screen plus approved screen contracts/exceptions. On runtime failure capture that exact screen for a bounded repair attempt. If required later-screen evidence is unavailable, return typed `EVIDENCE_GAP` instead of asking a CLI to invent selectors.

**Step 5: Run tests**

Run: `node --test scripts/ai/__tests__/ui-evidence.test.mjs scripts/ai/__tests__/generation-workflow.test.mjs scripts/ai/__tests__/units.test.mjs`

Expected: PASS, including wrong-APK, noisy-hierarchy, and undeclared-coordinate cases.

### Task 5: Move privileged setup out of Maestro and sanitize evidence

**Files:**

- Create: `scripts/fixtures/fixture-broker.mjs`
- Create: `flows/_framework/fixture-checkpoint.yaml`
- Create: `flows/_scripts/fixture-checkpoint.js`
- Create: `scripts/ai/lib/evidence-sanitizer.mjs`
- Create: `scripts/ai/lib/secret-audit.mjs`
- Create: `scripts/fixtures/__tests__/fixture-broker.test.mjs`
- Create: `scripts/device/__tests__/run-flow.test.mjs`
- Create: `scripts/ai/__tests__/evidence-redaction.test.mjs`
- Modify: `scripts/lib/admin-api.mjs`
- Modify: `scripts/device/device-lib.mjs`
- Modify: `scripts/device/run-flow.mjs`
- Modify: `scripts/ai/generated-flow-gate.mjs`
- Modify: `flows/regression/pb-book-session.yaml`
- Modify: `specs/pb-book-session.md`
- Modify: `.env.example`
- Modify: `docs/ai-testing/test-data.md`
- Modify: `docs/ai-testing/app-knowledge.md`
- Modify: `scripts/ai/__tests__/generation-workflow.test.mjs`
- Modify: `scripts/lib/__tests__/admin-api.test.mjs`

**Step 1: Add a named-operation broker**

Support only configured operations needed now: `topUpBalance` and `assignChat`. Validate staging host, fixed test-account identity, bounded amount, expert identity, exact non-2xx failure, deterministic run key, and sanitized return values. Reuse the typed admin client rather than duplicating HTTP code. The broker owns all user/amount/expert arguments from the validated private fixture plan and ignores caller-supplied business values.

**Step 2: Preserve the required mid-flow ordering with reviewed checkpoints**

Run a loopback, run-scoped broker during Maestro execution. The generated candidate may invoke only an exact recursively reviewed framework checkpoint subflow; that subflow calls the fixed checkpoint client with a non-sensitive run ID and checkpoint name. Enforce `message -> topUpBalance -> assignChat -> booking`; reject unknown, out-of-order, or replayed checkpoints. Arbitrary generated `runScript` remains forbidden.

**Step 3: Remove privileged variables from the flow process**

Replace arbitrary `MAESTRO_FORWARD` behavior with an explicit non-privileged allowlist. Privileged passwords, tokens, request bodies, and fixture parameters must never appear in Maestro argv, generated YAML, prompts, or manifests.

**Step 4: Make new evidence private**

Create run directories with mode `0700` and files with mode `0600`. Add tests that inspect actual modes, including nested debug projections.

**Step 5: Sanitize runtime artifacts before retention**

Collect raw Maestro debug output in a private temporary directory, produce a sanitized evidence projection, then remove the raw projection. Redact configured secret values and PII such as phone/email from text and JSON structures without printing values.

**Step 6: Fail evidence finalization on leakage**

Scan the retained projection against known configured values. Any match produces a terminal security failure and prevents publication.

**Step 7: Add a read-only historical audit and an explicit cleanup procedure**

Report affected files and permission counts without printing values. Documentation must require credential rotation and explicit operator approval before deleting historical `.android-runs`; never auto-delete or auto-rotate as part of generation.

**Step 8: Migrate the booking control**

Move `add-balance.js` and `assign-chat.js` intent into the spec's named fixture plan and fixed mid-flow checkpoints. Keep business actions/assertions in YAML. Do not change checkpoint ordering, booking outcome, or assertion strength.

**Step 9: Run tests**

Run: `npm run admin:test:self`

Run: `node --test scripts/fixtures/__tests__/fixture-broker.test.mjs scripts/device/__tests__/run-flow.test.mjs scripts/ai/__tests__/evidence-redaction.test.mjs scripts/ai/__tests__/generation-workflow.test.mjs scripts/ai/__tests__/units.test.mjs`

Expected: PASS; fake passwords are absent from Maestro args and retained evidence; modes are `0700`/`0600`; message/fixture/booking order is enforced; unknown, replayed, out-of-order, and non-2xx checkpoints fail before continuation.

### Task 6: Add the one-command private-candidate pipeline and atomic publication

**Files:**

- Create: `scripts/ai/generate-and-run.mjs`
- Create: `scripts/ai/lib/run-state.mjs`
- Create: `scripts/ai/lib/candidate-store.mjs`
- Create: `scripts/ai/lib/atomic-publisher.mjs`
- Modify: `scripts/orchestrate.mjs`
- Modify: `scripts/ai/ai-generate.mjs`
- Modify: `scripts/ai/generated-flow-gate.mjs`
- Modify: `package.json`
- Modify: `scripts/ai/__tests__/generation-workflow.test.mjs`

**Step 1: Implement strict public arguments**

Add `npm run mobile:generate -- --prompt <text>` and `--input <file>`, with `--brain auto|claude|codex`, `--target`, `--app`, `--keep-emulator`, and bounded `--repair-attempts`. Reject missing values, unknown flags, and ambiguous prompt+input use.

**Step 2: Persist explicit transitions**

Use `compiled -> device-ready -> discovered -> candidate -> static-passed -> executed -> published`, with terminal `failed`. Every transition writes a private atomic manifest containing identities and sanitized result summaries, not environment snapshots.

**Step 3: Keep candidates private**

Create collision-safe `0700` run directories and `0600` candidate files. The brain returns content; Node writes `candidate-01.yaml`. Never open the published target during generation or repair.

**Step 4: Use one policy/gate path**

Run lint, semantic review, the run-scoped fixture broker, clean APK install, Maestro with fixed mid-flow checkpoints, strict JUnit verdict, and evidence sanitation once per attempt. Remove the duplicate standalone review call from `mobile:e2e` and enforce every child status.

**Step 5: Publish only after a clean verdict**

Revalidate target containment and candidate hash, write a same-directory temporary file, flush it, and atomically rename. Prove via test that failure preserves an existing target byte-for-byte.

**Step 6: Return useful terminal output**

On success print spec, flow, brain, app/APK identity, attempt count, JUnit verdict, and safe evidence paths. On failure print stage, earliest cause, evidence directory, and `published target unchanged`.

**Step 7: Run tests**

Run: `node --test scripts/ai/__tests__/generation-workflow.test.mjs scripts/ai/__tests__/cli-brain-adapter.test.mjs scripts/ai/__tests__/units.test.mjs`

Expected: PASS for initial success, failed candidate preservation, and all terminal-state paths.

---

## P1 — Bounded Runtime Improvement

### Task 7: Preserve earliest divergence and add bounded execution-guided repair

**Files:**

- Create: `scripts/ai/lib/runtime-evidence.mjs`
- Modify: `scripts/ai/generate-and-run.mjs`
- Modify: `scripts/ai/lib/mobile-healer.mjs`
- Modify: `scripts/ai/lib/heal-flow-policy.mjs`
- Modify: `scripts/ai/__tests__/generation-workflow.test.mjs`
- Modify: `scripts/ai/__tests__/healer.test.mjs`

**Step 1: Build a bounded runtime failure record**

From the Maestro command trace, retain the preceding successful command, earliest failed subcommand, expected condition, screenshot, current hierarchy, and selector candidates. Sanitize before persistence or model input.

**Step 2: Prevent symptom masking**

For retries, report the first failed assertion as primary and later element-not-found events as secondary. The booking baseline should report “Book session did not appear after a successful Book Now tap” plus the visible application error dialog.

**Step 3: Reuse healing invariants**

Allow at most two repair attempts after the initial candidate. Reject repair for product/error-dialog, auth, network, data, environment, and unclassified failures. Preserve AC mappings, final assertion, fixture plan, app identity, hash, tags, and selector policy.

**Step 4: Run tests**

Run: `node --test scripts/ai/__tests__/generation-workflow.test.mjs scripts/ai/__tests__/healer.test.mjs`

Expected: selector/synchronization evidence can trigger one bounded repair; the booking error-dialog fixture cannot.

### Task 8: Migrate compatibility commands and documentation

**Files:**

- Modify: `scripts/ai/import-spec.mjs`
- Modify: `scripts/ai/create-generation-task.mjs`
- Modify: `scripts/ai/ai-generate.mjs`
- Modify: `scripts/orchestrate.mjs`
- Modify: `docs/ai-testing/START_HERE.md`
- Modify: `docs/ai-testing/test-data.md`
- Modify: `README.md`
- Modify: `package.json`

**Step 1: Route legacy commands through shared services**

Keep stage-level commands for diagnostics, but prevent them from publishing an ungated candidate or using unsafe brain/fixture/evidence paths.

**Step 2: Document one normal workflow**

Lead with `mobile:generate`; document supported inputs, CLI-only brains, trusted-user behavior, no human approval, fail-closed conditions, fixtures, evidence safety, and target preservation.

**Step 3: Remove stale behavior from examples**

Delete REST/agent brain guidance, manual review-status instructions, arbitrary `MAESTRO_FORWARD`, and claims that static review equals runtime acceptance.

**Step 4: Run broad verification**

Run: `npm run ai:test:self`

Run: `npm run admin:test:self`

Run: `npm run ai:spec:drift`

Run: `npm run ai:test:gate -- --spec specs/pb-book-session.md --test flows/regression/pb-book-session.yaml`

Expected: all static/hermetic checks pass; the real gate either passes with sanitized evidence or fails with an accurate non-healable product/runtime reason and unchanged published target.

## Completion Criteria

The refactor is complete only when a fresh booking-evaluation prompt can run through `mobile:generate` without manual spec editing, the exact `message -> topUpBalance -> assignChat -> booking` order is preserved, no known credential appears in Maestro args or retained evidence, new run paths are private, a failed generated candidate preserves the prior target, and the command returns a strict JUnit-backed result with a screenshot and hierarchy. A staging product failure is an acceptable framework outcome only when it is classified accurately and cannot trigger selector/assertion weakening.
