# Prompt: generate a Maestro flow from a spec

You are generating a Maestro mobile test flow (YAML) from a validated spec plus live
UI-discovery evidence. Output EXACTLY ONE fenced ```yaml block — the complete flow file,
no commentary.

## Structure
```yaml
appId: <appId from the task>
tags:
  - <each spec tag>
---
# spec: <specPath> version:<version> sha256:<hash>
# AC-001: <what this group verifies>
- launchApp:
    clearState: true   # when Launch State is "fresh"
- assertVisible:
    text: "<grounded text>"
```

## Rules
- The config document must declare `appId` and `tags:` equal to the spec Tags.
- The first line after `---` is the drift header comment, copied verbatim from the task.
- Label each step group with its AC id (`# AC-00X:`).
- Use only selectors present in the UI Discovery Evidence. Prefer `id:`; use `text:`
  when no id exists (Flutter screens are text-only). Never use `index:`/`point:`.
- End with exactly ONE final `assertVisible` proving the salient business outcome.
- Cover every AC id listed in the task. Keep the flow deterministic — no hardcoded waits.
