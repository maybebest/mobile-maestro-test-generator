# Booking Session Generator Evaluation — 2026-08-07

## Scope

Evaluate the current framework on a real PsychicBook Android scenario: authenticate an existing staging user, send a chat message, prepare balance and expert assignment, book the automatically selected paid-session slot, verify the chat confirmation, and verify the session in My Sessions.

The existing `pb-book-session` spec and flow were treated as an immutable control. The evaluation used a distinct flow ID, spec, target, and run artifacts.

## Outcome

The current framework did **not** generate or execute a new candidate flow. It failed closed before writing the requested target because the generation task could not satisfy its own selector contract from the available discovery evidence.

The existing control flow passed lint and static review, then failed during real emulator execution after the first successful `Book Now` tap. The booking sheet did not appear; the application displayed `Oops, something went wrong, please try again.` The retry then reported the less useful terminal error `Book Now` not found because the modal covered the chat.

No runtime acceptance is claimed for either the requested candidate or the existing control.

## Stage Results

| Stage | Result | Evidence / observation |
| --- | --- | --- |
| Raw-case import | Blocked, then completed with an evaluation-only wrapper | Direct Codex invocation failed outside a trusted Git directory because the adapter omitted `--skip-git-repo-check`. The wrapper proved the installed CLI works with an isolated, read-only invocation. |
| Imported draft validation | Expected failure | [`specs/pb-book-session-framework-eval.draft.md`](../../../specs/pb-book-session-framework-eval.draft.md) retained `ai-draft`, `NEEDS_REVIEW`, and invented optional metadata. Current product flow still requires manual approval/editing. |
| Executable spec | Pass after manual intervention | [`specs/pb-book-session-framework-eval.md`](../../../specs/pb-book-session-framework-eval.md) validated with zero warnings. This manual step is itself a product gap for trusted users. |
| Emulator/APK preparation | Pass | Emulator booted, the staging APK installed, and `net.psychicbook.app` launched. |
| Initial UI discovery | Command pass, evidence insufficient | [`selector-candidates.json`](../../../.ai-runs/ui-discovery/1786117870917-FLOW-PB-BOOK-EVAL-001/selector-candidates.json) contained four elements: two Android notifications, generic `id: content`, and `Select from the Best Advisors`. It contained no login, chat, booking, confirmation, or My Sessions selectors. |
| Generation-task construction | Pass | [`generation-task.md`](../../../.ai-runs/1786117879857-FLOW-PB-BOOK-EVAL-001/generation-task.md) was produced, but simultaneously required all selectors to come from the one-screen artifact and prohibited coordinates even though the repository's verified app knowledge documents unlabeled controls requiring explicit selector exceptions. |
| Codex generation | Fail closed | Codex correctly refused to invent missing selectors. The adapter discarded the useful refusal explanation and surfaced only “no fenced YAML block.” `flows/regression/pb-book-session-framework-eval.yaml` was not written. |
| Candidate review and gate | Not runnable | Both commands correctly rejected the absent target. |
| Existing control gate | Static pass; runtime fail | [`report.xml`](../../../.android-runs/gate-1786118169873-pb-book-session/report.xml), [`verdict.json`](../../../.android-runs/gate-1786118169873-pb-book-session/verdict.json), and the [failure screenshot](../../../.android-runs/gate-1786118169873-pb-book-session/maestro-debug/.maestro/tests/2026-08-07_185613/screenshot-%E2%9D%8C-1786118241382-(pb-book-session).png) show one failed testcase and the blocking application error dialog. |
| Failed-screen discovery | Pass and diagnostically useful | [`selector-candidates.json`](../../../.ai-runs/ui-discovery/1786118370678-FLOW-PB-BOOK-001/selector-candidates.json) captured the modal text and `OK`, confirming that the terminal selector error masked the earlier product/runtime divergence. |
| Secret-artifact audit | Critical fail | The raw Maestro command trace persisted actual admin username/password, agent username/password, IDs, phone, and email. The raw Maestro log also persisted the phone. Values were not printed. The two unsafe files from this run were removed and replaced by a redacted summary; a repository-wide audit found the same defect across historical runs. |

## Existing-Control Integrity

- `specs/pb-book-session.md`: `sha256:987f4ed099734dcfbd3ab6d06508671527b2b39cdd1af9671a2db5f6a374b307`
- `flows/regression/pb-book-session.yaml`: `sha256:905bff7daa135f76e99e492f50bedf241f47daaa3b0f6b15d14450103a4f4b2f`
- Requested generated target: absent

The control spec and flow hashes were unchanged after the evaluation.

## Findings Ordered by Impact

### P0 — Credentials enter Maestro and durable debug artifacts

`MAESTRO_FORWARD` passes privileged credentials through command-line environment arguments. Maestro serializes those values into its command trace. This violates the framework's own credential/evidence contract and makes the raw debug directory unsafe to retain or share.

After removing this evaluation's unsafe raw command/log files, an independent value-based scan of 637 historical text artifacts found:

- both configured admin and agent passwords in 157 JSON artifacts each;
- `TEST_PHONE` in 197 artifacts: 151 JSON traces and 46 logs;
- `TEST_EMAIL` in 178 artifacts;
- 538 directories with mode `0755` and 463 files with mode `0644` under `.android-runs`.

The retained text evidence for this evaluation was rescanned and contains zero matches for the known configured values. Historical artifacts were not deleted and credentials were not rotated automatically. The operational response is to rotate the exposed admin/agent credentials, then perform an explicitly approved cleanup of old `.android-runs` after retaining only sanitized evidence.

Required correction: execute privileged balance and assignment through a Node fixture broker reached by exact framework-owned **mid-flow checkpoints**, because this scenario requires `message -> topUpBalance -> assignChat -> booking`. Forward only explicitly allowed non-privileged flow data, make run directories/files private, sanitize PII from collected evidence, and fail the run if a secret scan finds a known value.

### P0 — The CLI adapter is not a deterministic text adapter

Codex receives the whole prompt as a process-list argument, runs in the repository, inherits project/plugin behavior, lacks the CLI output contract, and fails in non-Git workspaces. In the diagnostic invocation it explored the repository and attempted commands instead of returning only structured content.

Required correction: private working directory, stdin prompt, minimal environment, read-only/ephemeral mode, ignored project/user rules where supported, an output JSON schema, bounded output, and preservation of a sanitized final refusal/error reason.

### P0 — Trusted-user input still requires a manual approval gate

Import always emits an `ai-draft`; validation then blocks it. The generated draft also introduced unrequested optional assumptions. This contradicts the approved trusted-user workflow.

Required correction: compile raw input into a schema-validated internal contract, render the Markdown spec deterministically, and use automated contract validation instead of a review-status field.

### P0 — One-screen discovery cannot ground a multi-screen test

The initial artifact represented only the landing screen and included Android notification noise. It was bound to spec path/hash but not app ID or APK hash. The generation task then declared this incomplete artifact the only selector source.

Required correction: bind artifacts to the immutable app context; reject system-only/noisy captures; allow selectors from matching discovery, recursively approved screen flows, or contract-declared exceptions; use execution failure to collect the next screen rather than trying to pre-crawl the whole application.

### P0 — Contract policy has silent blind spots

Code inspection confirmed three acceptance gaps: the behavioral hash excludes App Id, Preconditions, Network, and Generated Test Requirements; salient data-case assertions never run because review treats `{ value, error }` as an array; and `Allowed Retries` is parsed but not enforced against `retry` commands. These gaps can accept a flow whose application identity, fixture/network behavior, salient outcome, or retry policy differs from the spec.

Required correction: hash every execution-affecting field, consume `dataCasesJson.value`, make salient/final business assertions blocking errors, and recursively reject retry commands when the contract allowance is zero.

### P0 — Generation writes toward the published target and orchestration is fragmented

The user must run several commands, and the generator's output path is the final flow path before review or execution. A malformed but parseable candidate could overwrite the last passing flow before the gate fails.

Required correction: one public command, a private candidate store, static/runtime acceptance on the candidate, and same-directory atomic publication only after a passing JUnit verdict.

### P1 — Runtime evidence reports the last retry symptom, not the first divergence

The first attempt successfully tapped `Book Now`; the expected booking sheet failed to appear. Later retries reported that `Book Now` was absent. The framework exposed only the terminal selector symptom even though the trace and hierarchy contained the earlier, more useful failure.

Required correction: summarize the earliest failed subcommand, the preceding successful action, and visible failed-screen text. Feed that bounded evidence to repair; never auto-heal visible product errors.

### P1 — Duplicate and ignored orchestration checks

`mobile:e2e` does not enforce UI-discovery exit status and runs static review immediately before a gate that repeats the same review. `AI_BRAIN=agent` can finish the generation command without producing a flow.

Required correction: one state-machine transition per gate, one shared policy call, nonzero status enforcement, and removal of REST/in-session agent modes from the CLI-only product path.

## Lean Design Principle

Do not add a UI crawler or a general autonomous agent. Keep the model responsible only for three structured transformations—compile, generate, and bounded repair. Keep application resolution, fixtures, selectors, policy, device control, evidence, and publication deterministic in Node.js.
