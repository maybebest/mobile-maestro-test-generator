# aptlife mobile — AI-assisted Maestro test generation

AI agents working in this repository must follow the senior mobile QA meta-skill and
operational rules in [AGENTS.md](AGENTS.md).

Generates and runs **Maestro** mobile tests on an **Android emulator** from human-authored
Markdown specs, using a pluggable LLM brain. It mirrors the architecture and discipline of
the Playwright web AQA framework (fail-closed gates, locator ownership, drift tracking,
brain auto-selection) — swapping Playwright/TypeScript for Maestro/YAML.

**Quick start:** see [docs/ai-testing/START_HERE.md](docs/ai-testing/START_HERE.md).
**App-specific behaviour (read before authoring PsychicBook flows):** [docs/ai-testing/app-knowledge.md](docs/ai-testing/app-knowledge.md).

```bash
npm install
npm run mobile:bootstrap     # Android SDK + AVD + Maestro (idempotent)
npm run mobile:doctor        # verify toolchain + AI brain
npm run mobile:e2e -- --spec specs/app-smoke.md   # emulator up -> install APK -> generate -> gate
```

Safe healing is a two-command review workflow. Proposal creation never modifies the
Maestro flow; application accepts only the immutable run ID and rolls back on a failed
post-apply gate:

```bash
npm run ai:test:heal -- --flow flows/regression/<flow>.yaml --spec specs/<flow>.md \
  --hierarchy .ai-runs/ui-discovery/<run>/selector-candidates.json
npm run ai:test:heal:apply -- --run <run-id>
```

When `AI_BRAIN=agent`, the first command prints fixed `HANDOFF` and
`AGENT_CANDIDATE` paths. After the in-session agent writes that candidate, validate it
with `npm run ai:test:heal:submit -- --run <run-id>` before apply.

Set `ANTHROPIC_API_KEY` (or `OPENAI_API_KEY`) in `.env` to enable AI generation; everything
else (bootstrap, emulator, install, discovery, review, gate) runs without a key.
