# Security policy

- **No secrets in flows or specs.** API keys, bearer tokens, passwords, OTPs, and
  private keys must never appear in committed YAML or markdown. The reviewer scans for
  common secret patterns and fails the gate on a match.
- **Credentials come from `.env`** (git-ignored), never hardcoded. `.env` is merged
  under the real environment; the real environment always wins.
- **Imported source documents are untrusted.** The importer stamps every draft
  `Review Status: ai-draft` and neutralizes injected headings/fences; a human must set
  `Review Status: human-reviewed` before a spec can be generated from.
- **The APK is git-ignored.** Distribute it via `APK_PATH`, not the repository.
- **Healer proposals are untrusted until applied.** Provider output cannot write a
  target directly. Source, hierarchy, diff, and reports are content-addressed and bound
  by a hash-chained event stream under `.ai-runs/v2/heal/`.
- **Apply is capability-limited.** It accepts only a canonical UUID v4 run ID, verifies
  all archived hashes and current spec/target state, and never imports an AI transport.
