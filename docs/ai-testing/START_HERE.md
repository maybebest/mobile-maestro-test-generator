# AI-assisted Maestro mobile testing — start here

This framework mirrors the Playwright web AQA framework, retargeted to **Maestro YAML
flows on an Android emulator**. A human-authored Markdown spec is the contract; the
generated Maestro flow is the implementation; a fail-closed gate is the acceptance check.

## One-time setup
```bash
npm install
npm run mobile:bootstrap      # installs JDK paths, Android SDK packages, AVD, Maestro (idempotent)
npm run mobile:doctor         # verifies the whole toolchain + AI brain
cp .env.example .env          # then set ANTHROPIC_API_KEY (or OPENAI_API_KEY) for generation
```

The app under test is `app.apk` in the project root (appId auto-detected). Override with
`APK_PATH` in `.env`.

### Brains (who generates the flow)
Set `AI_BRAIN` in `.env`:
- `anthropic` / `openai` — call the API (needs `ANTHROPIC_API_KEY` / `OPENAI_API_KEY`; default model `claude-opus-4-8`).
- `claude-cli` / `codex-cli` — use a local CLI on PATH.
- **`agent`** — the in-session Claude Code agent is the brain (no API key). `ai:brain:generate`
  builds the grounded task and hands it off; the agent authors the flow at the target, then
  review + gate run normally. Step-by-step (not via the fully-automated `mobile:e2e`).

## The pipeline
```bash
npm run mobile:up                                   # boot emulator + install APK + detect appId
npm run ai:spec:import -- --input case.pdf          # (optional) md/json/pdf/txt/csv -> draft spec
#   ↳ a human reviews the draft and sets "Review Status: human-reviewed"
npm run ai:spec:validate -- specs/<flow>.md         # contract gate (hard-fails drafts)
npm run ai:ui:discover -- --spec specs/<flow>.md    # ground selectors in the live app
npm run ai:generate-test -- specs/<flow>.md         # build the generation task (+ manifest)
npm run ai:brain:generate -- <task.md> --out flows/<type>/<flow>.yaml   # LLM -> Maestro YAML
npm run ai:test:review -- --spec specs/<flow>.md --test flows/<type>/<flow>.yaml
npm run ai:test:gate   -- --spec specs/<flow>.md --test flows/<type>/<flow>.yaml   # runs on emulator
npm run ai:spec:catalog                             # refresh docs/ai-testing/coverage.md
```

Or run the whole chain in one command:
```bash
npm run mobile:e2e -- --spec specs/app-smoke.md     # up -> discover -> generate -> review -> gate -> down
```

## Safe healing

The v2 healer never edits a failing flow while diagnosing it. First capture fresh UI
hierarchy evidence on the failing screen, then create an immutable proposal:

```bash
npm run ai:ui:discover -- --spec specs/<flow>.md --no-launch

npm run ai:test:heal -- \
  --flow flows/<type>/<flow>.yaml \
  --spec specs/<flow>.md \
  --hierarchy .ai-runs/ui-discovery/<run>/selector-candidates.json
```

The output prints `HEAL_RUN_ID`, `STATUS`, `PROJECTION`, and, for a verified proposal,
`DIFF`. Review the archived diff and projection. Apply only the reviewed immutable run:

```bash
npm run ai:test:heal:apply -- --run <run-id>
```

With `AI_BRAIN=agent`, proposal creation instead returns
`STATUS=agent-action-required`, `HANDOFF`, and `AGENT_CANDIDATE`. The in-session agent
must read the fixed handoff artifact, write the complete proposed YAML to the exact
`AGENT_CANDIDATE` path, and submit it for the same checks:

```bash
npm run ai:test:heal:submit -- --run <run-id>
```

The submit command accepts no candidate path; the immutable run owns that destination.

Only one hierarchy-grounded action selector change or one bounded
`extendedWaitUntil` insertion is eligible. Assertions and business behavior cannot be
changed. Apply repeats verification, writes atomically, and restores the exact original
flow if the post-apply gate fails. Detailed rules live in
[`ai/prompts/04-heal-selector.md`](../../ai/prompts/04-heal-selector.md).

## The gate (fail-closed)
`ai:test:gate` runs four stages and stops on the first failure:
- **A. Lint** — valid Maestro YAML, `appId`, known commands, no forbidden selectors.
- **B. Review** — drift-header sha256 match, tag set-equality, AC coverage, no secrets, one final assertion.
- **C. Execution** — `maestro test --format junit` on the booted emulator + installed APK.
- **D. Verdict** — the JUnit report is parsed independently of the exit code (≥1 pass, 0 fail/skip).

## Layout
- `specs/` — Markdown specs (the contract). `_template.md` is the schema.
- `flows/` — generated Maestro YAML (output). `_screens/` holds reusable per-screen subflows
  (the "Page Object" analog — they own selectors and are referenced via `runFlow`).
- `scripts/lib/` — shared env + process helpers. `scripts/device/` — emulator/app/doctor.
  `scripts/ai/` — the generation pipeline (libs + CLIs), ported from the web framework.
- `ai/policies/`, `ai/prompts/` — selector/security/quality policies and generation prompts.
- `.ai-runs/v2/heal/` — ignored, immutable event streams and content-addressed healer
  evidence. `projection.json` is a disposable human-readable view of the event stream.

## Notes for this app
The primary app under test is **`net.psychicbook.app`** ("PsychicBook", staging backend). It is
a **Flutter** app: it renders to one surface, so Maestro reads the **accessibility/semantics
tree** — selectors are almost always `text:` (resource-ids are not exposed for content).

> **Before writing or healing any PsychicBook flow, read [app-knowledge.md](app-knowledge.md).**
> It documents the non-obvious app behaviour that repeatedly bites: `text:` is a full-match
> DOTALL regex; opening a chat fires a push notification that eats header taps; booking
> time-slots only appear after an API chat-assignment and the slots aren't selectable; the
> cancel-dialog wording; the bottom-nav coordinates; fresh-vs-fixed account strategy; and the
> API helpers. It is a first-class AI file — keep it current as the app changes.

(The repo also still carries the older template app's age-gate tests — `com.darkgfe`,
`specs/app-smoke.md` / `specs/age-gate-*.md` — which is also Flutter.)

## CI
Run the static half on every PR (no device): `ai:spec:validate`, `ai:test:review`,
`ai:test:self`. Run the device half (`ai:test:gate:all`) on a macOS runner with
`reactivecircus/android-emulator-runner` (arch arm64-v8a, api 34, target google_apis),
or offload execution to Maestro Cloud.
