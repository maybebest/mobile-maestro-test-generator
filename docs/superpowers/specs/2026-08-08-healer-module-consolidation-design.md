# Healer Module Consolidation Design

## Goal

Consolidate all executable healer-owned code and healer-specific tests under
`scripts/ai/healer/` without changing healer behavior, public npm commands, safety
contracts, persisted artifact formats, or runtime verdict rules.

## Scope

Move the three healer CLI entry points into `scripts/ai/healer/`:

- `scripts/ai/heal-flow.mjs`
- `scripts/ai/submit-heal-candidate.mjs`
- `scripts/ai/apply-heal-proposal.mjs`

Move the four healer-owned implementation modules into `scripts/ai/healer/lib/`:

- `scripts/ai/lib/mobile-healer.mjs`
- `scripts/ai/lib/mobile-heal-verification.mjs`
- `scripts/ai/lib/heal-flow-policy.mjs`
- `scripts/ai/lib/heal-run-store.mjs`

Move the healer-specific tests into `scripts/ai/healer/__tests__/`:

- `scripts/ai/__tests__/healer.test.mjs`
- `scripts/ai/__tests__/runtime-target-verdict.test.mjs`

The resulting module boundary is:

```text
scripts/ai/healer/
├── heal-flow.mjs
├── submit-heal-candidate.mjs
├── apply-heal-proposal.mjs
├── lib/
│   ├── mobile-healer.mjs
│   ├── mobile-heal-verification.mjs
│   ├── heal-flow-policy.mjs
│   └── heal-run-store.mjs
└── __tests__/
    ├── healer.test.mjs
    └── runtime-target-verdict.test.mjs
```

## Non-goals

- Do not change any healer algorithms, exported names, argument parsing, help text,
  status codes, error codes, safety checks, verification counts, or filesystem formats.
- Do not change `.ai-runs/v2/heal/` paths, schemas, hashes, artifact contents, or immutable
  run-ID behavior.
- Do not move documentation, prompts, or shared policies from `docs/`, `ai/prompts/`, or
  `ai/policies/`.
- Do not move shared AI, Maestro, device, spec, environment, or gate modules into the
  healer feature folder.
- Do not introduce compatibility wrappers at the old source paths.

## Architecture

The healer becomes one cohesive feature module. Its three CLI files remain at the feature
root because they are the executable boundary exposed by `package.json`. Internal policy,
storage, orchestration, and device-backed verification remain separated under `lib/`.
Feature-specific tests live beside the feature under `__tests__/`.

The refactor is a physical relocation only. File contents remain byte-for-byte equivalent
except for relative import specifiers required by the new paths. `package.json` keeps the
existing script names and changes only their target file paths. The `ai:test:self` command
is updated so it continues to execute both the existing top-level AI tests and the moved
healer tests.

## Dependency Boundaries

The healer may continue to depend on existing shared modules in:

- `scripts/lib/` for repository and environment resolution;
- `scripts/device/` for Android and Maestro execution;
- `scripts/ai/lib/` for shared spec parsing and Maestro YAML handling;
- `scripts/ai/` for the existing static review and generated-flow gate entry modules.

No non-healer production module currently imports healer implementation code. The only
external references that require updates are `package.json` command targets and test import
paths associated with the moved files.

## Runtime and Error Behavior

The proposal, agent-candidate submission, and apply data flows remain unchanged:

1. `ai:test:heal` runs the baseline, classifies failure evidence, binds hierarchy evidence,
   and creates an immutable proposal or agent handoff.
2. `ai:test:heal:submit` validates the candidate at the fixed immutable-run path.
3. `ai:test:heal:apply` revalidates the event stream and artifacts, runs fixed preflight and
   post-apply gates, performs atomic replacement, and restores the original bytes on failure.

Existing errors continue to propagate with the same codes, messages, run IDs, projection
paths, exit codes, and console output. No new recovery or fallback behavior is introduced.

## Test Strategy

Use a structural regression test to express the new requirement before moving production
files. It must fail while healer-owned files remain in the old locations and pass only when
the agreed feature boundary exists. The test must also verify that `package.json` preserves
the three public npm script names while targeting the new CLI paths.

After relocation, run the moved healer tests directly, then the complete static suites:

```bash
node --test scripts/ai/healer/__tests__/*.test.mjs
npm run ai:test:self
npm run ai:spec:drift
```

This is a source-layout refactor. It does not change generated Maestro YAML or mobile runtime
behavior, so no device-backed acceptance claim will be made unless a safe emulator and app
environment are separately used.

## Acceptance Criteria

- All three healer CLI files, all four healer-owned library files, and both healer-specific
  test files exist only below `scripts/ai/healer/`.
- The old healer source and test paths no longer exist.
- `ai:test:heal`, `ai:test:heal:submit`, and `ai:test:heal:apply` retain their names and invoke
  the corresponding files under `scripts/ai/healer/`.
- All existing healer exports, CLI parsing, help text, errors, persisted schemas, safety
  invariants, and verification behavior remain unchanged.
- The focused healer suite, `npm run ai:test:self`, and `npm run ai:spec:drift` pass.
