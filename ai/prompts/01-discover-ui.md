# Prompt: UI discovery (grounding)

Before generating a flow, capture grounding evidence from the live app:

```
npm run mobile:up                              # boot emulator + install APK
npm run ai:ui:discover -- --spec specs/<flow>.md
```

`ui-discover` launches the app, waits for real content (Flutter apps show a splash
first), dumps `maestro hierarchy`, drops system/launcher chrome, scores selector
candidates, and writes `.ai-runs/ui-discovery/<ts>-<flowId>/selector-candidates.json`.

The generation task auto-links the newest artifact for the spec (matched by sha256).
Selectors in the generated flow MUST come from this evidence — never invent ids/text.
For Flutter screens, expect `text:` selectors (resource-ids are usually absent).
