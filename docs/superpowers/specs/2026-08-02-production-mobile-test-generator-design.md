# Production Mobile Test Generator Design

**Status:** Approved design

**Date:** 2026-08-02

## Purpose

Turn a trusted teammate's plain-language test case or supported source file into a validated Maestro flow, run it automatically on the correct Android emulator and APK, and return durable execution evidence through one command.

The solution is a deterministic Node.js orchestrator. Claude Code CLI and Codex CLI are the only supported AI brains, and their responsibility is limited to producing structured text. The Node pipeline owns all filesystem writes, device operations, policies, fixture setup, publication, and evidence.

## Product Decisions

- Users are trusted internal teammates.
- There is no human-approval field, draft marker, or manual approval gate in the product workflow.
- Automated validation is mandatory at every transition.
- Claude Code CLI and Codex CLI are the only AI providers.
- A successful invocation must execute the generated flow on an emulator and return evidence.
- A failed invocation must not replace the last passing flow.
- Privileged setup credentials must never enter generated YAML, Maestro arguments, model prompts, manifests, or debug artifacts.

## Goals

1. Provide one public command for prompt/file input through executed result.
2. Produce a strict internal test contract and a readable Markdown spec automatically.
3. Bind generation and discovery to the resolved app ID and APK hash.
4. Validate generated flows structurally, semantically, recursively, and securely before execution.
5. Repair static or runtime failures automatically within a bounded number of attempts.
6. Publish only a candidate that passes both static policy and real emulator execution.
7. Retain private, sanitized, machine-readable evidence for every run.
8. Preserve existing valid flows and compatibility commands while removing unsafe prototype behavior.

## Non-goals

- Accepting hostile public input as a hosted multi-tenant service.
- Supporting remote REST model APIs.
- Letting a model directly control the emulator, invoke repository commands, or select arbitrary filesystem paths.
- Allowing arbitrary JavaScript or shell execution from generated Maestro flows.
- Hiding an application accessibility problem by silently weakening assertions.

## User Experience

The primary commands are:

```bash
npm run mobile:generate -- --input test-case.md --brain auto
npm run mobile:generate -- --prompt "Verify a user can cancel a booked session"
```

Supported input files remain Markdown, text, JSON, CSV, and text-based PDF. Raw input is limited to 2 MiB, PDFs to 100 pages, and extracted source text to 100,000 Unicode characters. Oversize input is rejected with an explicit limit error; it is never silently truncated.

`--brain auto` selects Claude first and Codex second. `--brain claude` and `--brain codex` force an adapter. Other useful options are `--target`, `--app`, `--keep-emulator`, `--repair-attempts`, and `--retention-days`. All options are parsed strictly; missing values and unknown flags fail.

Success output includes:

- published flow path;
- compiled spec path;
- app ID and APK hash;
- selected brain;
- attempt count and elapsed duration;
- execution verdict;
- run manifest, JUnit report, screenshot, hierarchy, and debug-log paths.

Failure output includes the failed stage, concise reason, evidence directory, and an unchanged published target.

## Architecture

```mermaid
flowchart LR
    A["Trusted test case"] --> B["Compile strict spec"]
    B --> C["Resolve app and boot device"]
    C --> D["Capture initial UI evidence"]
    D --> E["Generate private candidate"]
    E --> F["Static and semantic policy"]
    F -->|pass| G["Execute on emulator"]
    F -->|fail| H["Bounded CLI repair"]
    G -->|fail with evidence| H
    H --> E
    G -->|pass| I["Atomic publication"]
    I --> J["Manifest and evidence"]
```

The orchestrator is a state machine. A transition is persisted only after its required output validates. Its terminal states are `published` and `failed`.

### Components

#### Public orchestrator

`generate-and-run` is the only public end-to-end entry point. It coordinates services through typed JavaScript objects and injected interfaces so the complete workflow is hermetically testable.

Legacy commands remain available as thin wrappers around the same services. They may expose an individual stage for diagnosis, but they cannot bypass validation or publication rules.

#### Input compiler

The input compiler extracts source text and asks the selected CLI brain for a strict JSON contract. The result is schema-validated before use and rendered to a readable Markdown spec for traceability.

The internal contract contains:

- schema version, flow ID, title, owner, priority, test type, platform, tags, and launch state;
- application selector (`auto` or a concrete app ID) and target flow path;
- preconditions, out-of-scope behavior, stability rules, variants, includes, business rules, and test data references;
- named fixture operations with typed arguments but no credentials;
- ordered flow steps mapped to acceptance-criterion IDs;
- negative cases, acceptance criteria with outcome text, selector hints, and generated-flow requirements.

Flow IDs use a lowercase `[a-z0-9-]` slug of at most 64 characters. Target paths are repository-relative `.yaml` paths contained under `flows/smoke/`, `flows/regression/`, or `flows/accessibility/`. There is no review-status field.

The behavioral hash includes every field that can affect generation or execution: concrete app identity, preconditions, network/fixture behavior, flow steps, data cases, acceptance criteria, selector hints, and generated requirements. Only editorial fields such as owner notes are excluded.

#### CLI brain adapters

Claude and Codex implement one adapter interface for three purposes: `compileSpec`, `generateFlow`, and `repairFlow`.

Adapters must:

- run in a private temporary working directory;
- pass prompts through stdin or a private prompt file rather than a process-list argument;
- expose only the minimal environment required for CLI authentication and execution;
- disable project writes and tool use where the installed CLI supports it;
- enforce a 180-second default timeout, 2 MiB output limit, and nonzero-exit handling;
- accept only one structured response matching the requested schema;
- record CLI name and version without persisting authentication material.

The adapter never supplies a project target path to the brain. Candidate content is returned to the orchestrator, which validates and writes it.

#### Application resolver

The application resolver returns one immutable application context:

```text
{ appId, apkPath, apkSha256, launchActivity, platform }
```

A concrete spec app ID is authoritative. `auto` resolves from the selected APK once. Multi-app lookup uses the configured app-to-APK map and fails when the APK's detected package does not equal the requested app ID. Discovery artifacts, candidates, manifests, installation, and review all carry and compare this context.

#### Discovery service

Initial discovery starts the resolved application and captures a nonempty app hierarchy. An artifact is valid only when it matches the compiled-spec hash, app ID, and APK hash.

Multi-screen grounding is execution-guided. Initial evidence seeds generation. If execution fails, the service captures the current hierarchy, screenshot, failing command, and selector candidates for that screen. The repair request receives this bounded evidence. Empty, system-only, mismatched, stale, or silently truncated evidence is rejected.

Every generated selector must be one of:

- grounded in a matching discovery artifact;
- provided by an approved recursively reviewed subflow;
- an explicit selector exception already declared in the compiled contract with a reason.

#### Candidate store and atomic publisher

Each run uses a collision-safe private directory created with exclusive semantics. Candidate files are versioned by attempt and written with mode `0600`. Run directories use mode `0700`.

The published target is never opened for writing during generation or repair. After a candidate passes all static and execution gates, it is copied to a same-directory temporary file, flushed, and atomically renamed over the target. Any prior target remains intact on failure.

Canonical path checks reject absolute paths, parent traversal, wrong extensions, paths outside approved roots, and symlink escapes.

#### Policy engine

The policy engine accepts at most 1 MiB of YAML, exactly two documents in config-then-command order, nesting depth 40, 1,000 recursively counted commands, and 50 aliases. It validates every supported command's payload schema.

Policies are applied recursively across `runFlow` dependencies with canonical containment, cycle detection, and duplicate-visit protection. Generated flows deny `runScript`, `evalScript`, unapproved `openLink`, AI/cloud assertions, arbitrary external paths, and undeclared side-effectful commands.

The semantic gate enforces:

- flow app ID equals the resolved application context;
- tags equal the compiled spec tags;
- drift path, version, and full behavioral hash match;
- every acceptance criterion maps to a real command group and outcome assertion;
- the final business assertion is present and cannot be replaced by a wait;
- expected data-case salient outcomes are asserted;
- negative-case coverage follows generation mode;
- retry commands comply with the declared retry allowance across all subflows;
- selector provenance and selector exceptions are valid;
- secret and PII policies pass;
- the repair preserves immutable invariants.

Warnings are reserved for advisory maintainability information. Contract violations are errors and block execution.

#### Fixture broker

Privileged preparation is removed from generated Maestro YAML. The compiled contract may request only named, configured fixture operations such as `registerTestUser`, `topUpBalance`, or `assignChat`.

The Node fixture broker validates each operation against an application allowlist, applies environment/test-account interlocks, and invokes existing typed admin clients with least-privilege credentials. Operations must be idempotent or carry a deterministic run key. Production hosts, unknown accounts, unbounded amounts, and undeclared operations fail.

The broker returns only non-sensitive outputs required by the flow. Long-lived passwords and bearer tokens never enter Maestro variables, generated files, CLI prompts, or evidence.

#### Execution and evidence services

Each attempt performs a clean installation of the exact resolved APK, reruns idempotent fixtures, and executes Maestro with non-sensitive test variables only. Environment forwarding is an explicit allowlist, not an arbitrary comma-separated list.

JUnit verification uses a real XML parser or equivalent strict structured parser. It requires at least one testcase and rejects any testcase or suite failure, error, or skip. A missing report, malformed XML, nonzero infrastructure result without a clean report, or mismatched target identity fails.

Evidence contains sanitized logs, JUnit, screenshot, hierarchy, policy report, candidate, and manifest. Secret values are redacted before persistence. Retention defaults to 14 days and is configurable; pruning is confined to validated run directories.

## Automatic Repair

A run permits three candidates by default: one initial generation and two repairs.

Static-policy failure produces a structured repair request without starting the emulator. Runtime failure supplies only sanitized, bounded evidence for the failed step and current screen.

Repairs may change selectors and actions needed to satisfy the contract. Every repaired candidate must preserve these immutable values:

- resolved app ID;
- compiled-spec path, version, and behavioral hash;
- tag set;
- acceptance-criterion set and mappings;
- final business outcome;
- named fixture plan;
- retry allowance and command allowlist.

Assertions cannot be removed, changed to waits, negated incorrectly, or weakened into unrelated visibility checks. A repair that violates an invariant is rejected without execution.

CLI timeout, malformed output, policy failure, emulator failure, and exhausted repair attempts all end in `failed` with a complete sanitized manifest. Failed candidates remain private for diagnosis; no published flow changes.

## Run Manifest

The manifest is written atomically after each transition and contains:

- run ID, schema version, start/end timestamps, duration, and terminal status;
- source kind, source hash, compiled-spec path/hash, and target path;
- app ID, APK path relative to configured roots, APK hash, and device serial;
- CLI adapter kind/version and per-call outcome/usage metadata when available;
- discovery artifact identities;
- candidate attempts, static-policy summaries, execution summaries, and repair reasons;
- final published hash and all evidence paths.

It never contains raw credentials, bearer tokens, model authentication, privileged request bodies, or unrestricted environment snapshots.

## Failure Semantics

- Every stage returns a structured result or throws a typed stage error.
- The orchestrator converts the first terminal error into a nonzero process exit and `failed` manifest.
- Child-process spawn errors, timeouts, signals, and missing binaries are distinct failures.
- Cleanup runs in `finally` without masking the primary error.
- The emulator stops unless `--keep-emulator` is set.
- No stage silently falls back from missing evidence, unresolved app identity, invalid configuration, or failed setup.

## Security and Privacy

- Trusted-user input does not remove the requirement to treat model output as untrusted.
- Generated content has no unrestricted scripting or privileged fixture access.
- CLI subprocesses receive a minimal environment and private working directory.
- Secrets are held only by the fixture broker for the duration required.
- Sensitive directories and files are private by default.
- External URLs and backend hosts are allowlisted and require HTTPS.
- Existing retained artifacts are audited by a read-only command that reports affected files without printing values. Credential rotation and destructive cleanup remain explicit operator actions.
- Tool bootstrap uses pinned versions and checksum/signature verification; no floating `curl | bash` installer remains.

## Compatibility and Migration

The migration will:

1. Add the new orchestrator and focused services.
2. Remove REST API brains and the incomplete in-session `agent` mode.
3. Remove review-status/draft approval behavior from input compilation and validation.
4. Route legacy import, generate, review, gate, and orchestration CLIs through shared services so they cannot bypass policy.
5. Correct app-ID resolution, launch-state normalization, drift hashing, JSON salient checks, retry enforcement, selector provenance, and atomic publication.
6. Migrate privileged setup from Maestro scripts to named Node fixture operations.
7. Recursively validate subflows and correct broken checked-in wrapper paths.
8. Preserve existing specs and flows that pass stricter policy; explicitly update invalid legacy artifacts.
9. Add private permissions and sanitized retention for new runs, plus a safe audit for old artifacts.
10. Update README, start guide, policies, examples, and package scripts so code and documentation share one source of truth.

## Test Strategy

All implementation follows test-driven development.

### Unit tests

- strict argument parsing and supported input extraction;
- compiled-contract schema and Markdown rendering;
- path containment, symlink rejection, and atomic publication;
- app/APK identity resolution;
- CLI brain selection, invocation, timeout, output limits, and schema parsing;
- discovery identity and selector provenance;
- YAML limits, document order, command payload schemas, recursive subflows, and cycles;
- semantic AC/outcome, app ID, salient, retry, and invariant checks;
- fixture allowlists, host/account interlocks, and redaction;
- strict JUnit verdict and manifest transitions;
- private permissions and retention confinement.

### Contract and adversarial tests

Fake Claude and Codex executables verify adapter argv, stdin, environment, cwd, output, and failure behavior. Adversarial fixtures cover path traversal, symlink escapes, alias amplification, malformed YAML, inline forbidden selectors, cyclic subflows, wrong app IDs, comment-only AC coverage, unrelated assertions, retry violations, risky commands, assertion weakening, and secret leakage.

### Hermetic integration tests

Injected fake device, discovery, brain, fixture, and Maestro adapters cover:

- prompt to compiled spec;
- initial generation success;
- static failure followed by repair;
- runtime failure followed by evidence-guided repair;
- exhausted repair attempts;
- atomic publication preserving an existing target on failure;
- successful manifest and evidence production.

### Real-device tests

An explicit device command exercises one smoke case against the emulator. It is separate from the hermetic default suite because it installs an APK and may mutate the configured staging backend.

`npm test` runs all hermetic tests. A CI-ready static workflow runs syntax checks, unit/contract/integration tests, spec validation, recursive flow lint, and drift checks.

## Acceptance Criteria

1. A trusted user can submit a prompt or supported file through one command.
2. The command automatically compiles, validates, generates, executes, repairs when allowed, and returns evidence without human approval.
3. Only Claude CLI and Codex CLI are selectable brains.
4. Model processes cannot directly publish files or control device execution.
5. No candidate replaces an existing passing flow until static and emulator gates pass.
6. Concrete app identity and APK hash are consistent across spec, discovery, candidate, install, execution, and manifest.
7. Static policy rejects semantically unrelated flows, risky commands, invalid retries, ungrounded selectors, unsafe paths, and assertion weakening.
8. Privileged credentials do not appear in Maestro arguments, generated YAML, prompts, manifests, or new debug artifacts.
9. Every failure yields a nonzero exit and sanitized evidence; no required stage fails open.
10. `npm test` passes the full hermetic suite, and all checked-in runnable flows pass recursive static validation.
