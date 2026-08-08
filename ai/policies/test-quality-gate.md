# Generated-flow quality gate

A generated Maestro flow is accepted only when it passes every stage (fail-closed):

- **A. Lint** — valid Maestro YAML; a config document with `appId`; only documented
  Maestro commands; `runFlow` targets resolve; no forbidden selectors.
- **B. Static review** — drift header sha256 matches the spec; flow `tags:` equal the
  spec Tags (set equality); every Acceptance Criterion id appears in a step label
  comment; no secret literals; exactly one final assertion proving the outcome.
- **C. Execution** — `maestro test <flow> --format junit` on the booted emulator with
  the installed APK. `Allowed Retries: 0` is honored — no flaky retry can mask a fail.
- **D. Verdict** — the JUnit report is parsed independently of Maestro's exit code:
  at least one genuine pass, zero failure/error/skipped. A missing report is a FAIL.

## Determinism
- One final assertion per flow; setup/action steps do not assert.
- No hardcoded `wait` as a substitute for Maestro's implicit element waiting.
- Self-heal is opt-in and excluded from CI. `ai:test:heal` is proposal-only and never
  modifies its target. Only `selector-drift` and bounded `synchronization` are
  repairable; all assertion, contract, auth, network, data, product, and unclassified
  failures remain manual.
- A healer candidate must pass lint, static review, hierarchy-grounding policy, and two
  clean Maestro/JUnit verification runs before it becomes `proposal-ready`.
- `ai:test:heal:apply` accepts only an immutable run ID, re-verifies every event and
  artifact, rejects source/target drift, reruns preflight, applies atomically, and rolls
  back when the post-apply gate fails.
