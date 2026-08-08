# Generator production-gate remediation

## Goal

Close the cross-cutting blockers found after the efficiency hardening, then run the real
PsychicBook evaluation through Codex CLI and the emulator.

## Scope

1. Isolate the provider process environment, share artifact redaction, and preserve primary
   generation failures across temporary-directory cleanup.
2. Make discovery enforce the spec-declared initial screen (`landing` for the paid-session
   flows) instead of accepting any app-owned hierarchy after a fresh launch.
3. Make static acceptance prove executable business behavior: exact spec/app/target identity,
   anchored AC labels, ordered machine-readable command contracts, asserted salients, and the
   exact final business assertion. Require both Maestro exit zero and a passing JUnit verdict.
4. Resolve the app/APK once, prove one successful uninstall/install, bind discovery and generated
   target digests into the generation manifest, enforce selector provenance in the gate, and cap
   in-memory child output while preserving parseable head/tail evidence.
5. Run focused tests, `ai:test:self`, spec validation/review/drift, independent code review, then
   the real `mobile:e2e` evaluation with `--brain codex` and inspect its pipeline/generation/gate
   artifacts.

## Non-goals

- No fixture-broker redesign or backend availability endpoint.
- No additional retries, hard waits, slot selection, or weaker assertions.
- No REST AI providers or human approval gate.

## Acceptance

- A landing-only or comment-only fake flow fails static review.
- Wrong initial screen, app ID, APK hash, target bytes, or ungrounded selector fails before
  runtime acceptance.
- Provider subprocesses receive no test/admin/fixture environment values.
- The correlated pipeline reports one install, one generation attempt, one review, one Maestro
  run, bounded diagnostics, and a JUnit-backed verdict.

## Focused semantic-gate remediation — 2026-08-07

Implemented the remaining `runScript` and fresh-launch protections in the static reviewer:

- Scalar `runScript` targets are resolved from the spec-declared logical target-flow directory,
  canonicalized through the filesystem, and accepted only when they are existing relative `.js`
  files whose canonical paths remain under `flows/`.
- Automation requirements and observed `runScript` commands compare canonical targets, closing
  `./` / `..` lexical-alias bypasses while retaining the authored target in diagnostics.
- Every fully specified, non-guard contract script now has exact global cardinality across all
  nesting depths in addition to its exact `within` scope and depth-first ordering contract.
  Repeated identical requirements define the intended global count.
- The fresh-launch prefix allowlist contains only the canonical
  `flows/_scripts/require-test-phone.js` pure guard. Arbitrary and state-changing scripts cannot
  precede the required top-level `launchApp: { clearState: true }`.
- Regression coverage includes a canonical alias success case, lexical-alias and cross-depth
  duplicates, dynamic/absolute/escaping/missing/non-JavaScript/URL targets, a symlink escape,
  the approved guard, and an unapproved pre-launch script.
- The existing canonical external-`runFlow` traversal now also returns every child `runScript`
  body with its declaring flow path, display path, and command chain. The reviewer resolves each
  child script from that declaring file, rejects invalid child targets, and rejects any child
  invocation of a non-guard state-changing script required by the business-flow contract.
- External scripts remain separate from the root observed-command sequence: a valid non-contract
  child script is allowed, and an external pure guard cannot satisfy the required top-level guard
  occurrence or alter depth-first business-command ordering.
- External dependency parsing now mirrors the root linter's command boundary: multi-key or
  otherwise unrecognized command shapes and unknown Maestro command names fail once with the
  declaring child path before script/retry collection can silently skip them.
- The standalone forbidden-selector linter now binds a reasoned
  `# selector-policy:exception <reason>` to only the immediately following command at the same
  indentation. Nested selector fields inherit that command's exception, while a prior semantic
  command can no longer lend its exception to a following coordinate/index selector. Selector
  provenance behavior was not changed.

Focused verification:

- `node --check` passed for the reviewer, Maestro linter, and focused test files.
- Maestro unit, semantic, and recursive policy tests passed: 94 tests, 0 failures.
- All 17 current PsychicBook flow files containing selector exceptions passed the standalone
  forbidden-selector audit with 0 issues.
- The PsychicBook booking control review remained at 0 errors and its existing 6 warnings.
- Existing hard-wait, YAML-alias, and external-`runFlow` invalid-input behavior was not changed.
- Per the focused-review constraint, no full self-suite, emulator, Maestro runtime, or AI provider
  execution was performed in this remediation slice.

## Final selector and executable-dependency closure — 2026-08-07

The last two static-to-runtime integrity bypasses are closed:

- Root lint, selector provenance, and external-flow inspection now share one structured/raw
  selector-exception binder. A reasoned marker authorizes only the enclosing command immediately
  below its contiguous same-indent comment block. Blank lines, non-comments, different
  indentation, intervening commands, and a nearest reasonless marker prevent binding. YAML
  structure provides parity for block, inline, relative, and nested selector shapes.
- The external-flow graph now records every root, inline, and external `runScript` occurrence with
  its declaring flow, source kind, nesting chain, and shared canonical target result. The reviewer
  consumes that result and applies external-only mutation restrictions only to external records.
- The shared script resolver accepts only static relative `.js` regular files under the canonical
  `flows/` tree and rejects missing, escaping, non-file, and symlink targets. The gate reuses the
  same graph traversal to seal canonical YAML and JavaScript dependencies, deduplicating lexical
  aliases only at the execution-artifact boundary.
- Script bytes are now protected by the existing pre-execution and post-execution mutation checks.
  The production booking flow resolves exactly `require-test-phone.js`, `add-balance.js`,
  `assign-chat.js`, and `save-booked-time.js`.

Focused TDD and verification:

- Selector-binding RED: **47 tests, 5 expected failures** before implementation.
- JavaScript-closure RED: **35 tests, 3 expected failures** before implementation.
- Final combined gate-integrity, integration-integrity, selector-provenance, semantic-review,
  recursive-policy, and unit suites: **120 tests passed, 0 failed**.
- Exactly **17** maintained PsychicBook flows passed the shared exception audit with **0 issues**;
  the booking execution dependency test found all **4** expected scripts.
- Syntax checks passed for the four changed production modules and four changed test modules.
- No full `ai:test:self`, emulator, Maestro runtime, or AI-provider command was run in this focused
  closure. Device-backed acceptance remains the root coordinator's responsibility.
