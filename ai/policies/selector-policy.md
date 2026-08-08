# Maestro selector policy

Generated flows must select elements in this order of preference, grounded in the UI
discovery evidence (`maestro hierarchy`). Never invent ids or text.

1. **`id: <resource-id>`** — when a stable Android resource-id / Compose `testTag`
   exists. Use the short id name (the part after `:id/`).
2. **`text: <accessibility / visible text>`** — when no stable id exists. Flutter
   screens typically expose only text via the semantics tree; `text:` is the norm there.

## Forbidden
- `index:` selectors (position-dependent).
- `point:` / coordinate taps (resolution-dependent, not grounded).
- `childOf` chains as a primary selector.

## Stability rules (mirrors the discovery scorer)
- Reject ids that are pure hex/UUID/all-numeric or contain whitespace.
- Reject text that is a pure number, a date, or a long hash-like string.

## Ownership
Reusable, per-screen selectors should live in `flows/_screens/<screen>.yaml` subflows
referenced via `runFlow`. Top-level flows under `flows/{smoke,regression}/` compose
those subflows; keep brittle raw selectors out of the top-level flow where practical.
