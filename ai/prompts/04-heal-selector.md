# Safe Maestro flow healing (v2)

The healer is opt-in and proposal-only. It follows the same separation used by the web
framework:

1. execute the unchanged baseline flow;
2. classify the failure from JUnit and bounded Maestro debug evidence;
3. invoke an AI provider only for `selector-drift` or `synchronization`;
4. verify one bounded candidate without changing the target;
5. archive the original, candidate, exact diff, hierarchy evidence, verification reports,
   and a hash-chained event stream under `.ai-runs/v2/heal/<run-id>`;
6. apply a reviewed proposal only by immutable run ID;
7. repeat preflight verification, atomically replace the target, run the post-apply gate,
   and roll back to the exact original bytes if that gate fails.

## Allowed changes

- `selector-drift`: replace exactly one `id:` or `text:` selector line owned by an
  action command. The replacement must exist in the bound framework hierarchy artifact.
- `synchronization`: insert exactly one `extendedWaitUntil` command containing only a
  grounded `visible` selector and a timeout from 1000 through 10000 milliseconds.

Assertions, flow configuration, tags, spec headers, AC/NEG labels, test data, business
actions, `runFlow` targets, scripts, coordinates, and secrets are immutable. Assertion
selector drift requires manual review rather than automatic healing.

## Commands

```bash
npm run ai:ui:discover -- --spec specs/<flow>.md --no-launch

npm run ai:test:heal -- \
  --flow flows/<type>/<flow>.yaml \
  --spec specs/<flow>.md \
  --hierarchy .ai-runs/ui-discovery/<run>/selector-candidates.json

# Only when AI_BRAIN=agent: read HANDOFF, write the complete YAML to the exact
# AGENT_CANDIDATE path, then submit that same immutable run.
npm run ai:test:heal:submit -- --run <agent-handoff-run-id>

# Review projection.json and the archived candidate diff first.
npm run ai:test:heal:apply -- --run <immutable-run-id>
```

`ai:test:heal` never modifies the flow. `ai:test:heal:apply` accepts no target path,
candidate path, prompt, provider, or dirty-worktree override. Agent submission also
accepts only a run ID: its candidate destination is fixed inside that run and cannot be
redirected from the CLI.
