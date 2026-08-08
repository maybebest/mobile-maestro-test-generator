# Healer Module Consolidation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move all executable healer-owned code and healer-specific tests below `scripts/ai/healer/` without changing runtime behavior or public npm commands.

**Architecture:** Treat the healer as one feature module with CLI entry points at its root, internal orchestration/policy/storage/verification code under `lib/`, and feature tests under `__tests__/`. Preserve every exported interface and executable statement; only file locations, relative import specifiers, and `package.json` file targets may change.

**Tech Stack:** Node.js 22, native ESM, `node:test`, npm scripts, Maestro framework static gates.

## Global Constraints

- Preserve the public commands `ai:test:heal`, `ai:test:heal:submit`, and `ai:test:heal:apply` exactly.
- Do not change healer algorithms, CLI arguments, help text, console output, exit codes, errors, safety invariants, verification counts, event schemas, artifacts, or `.ai-runs/v2/heal/` behavior.
- Keep shared AI, Maestro, device, environment, spec, gate, prompt, policy, and documentation modules in their current directories.
- Do not add compatibility wrappers at the legacy healer paths.
- Use `apply_patch` moves so Git can represent each relocation as a rename.
- Run `npm run ai:test:self` and `npm run ai:spec:drift` before completion.
- Do not claim device/runtime acceptance because this source-layout refactor does not execute a real Maestro flow.

## File Structure

**Create through relocation:**

- `scripts/ai/healer/heal-flow.mjs` — proposal CLI entry point.
- `scripts/ai/healer/submit-heal-candidate.mjs` — fixed-run candidate submission CLI.
- `scripts/ai/healer/apply-heal-proposal.mjs` — immutable-run apply CLI.
- `scripts/ai/healer/lib/mobile-healer.mjs` — healer orchestration and atomic apply logic.
- `scripts/ai/healer/lib/mobile-heal-verification.mjs` — static/device verification and failure classification.
- `scripts/ai/healer/lib/heal-flow-policy.mjs` — bounded candidate and hierarchy policy.
- `scripts/ai/healer/lib/heal-run-store.mjs` — immutable event stream and artifact storage.
- `scripts/ai/healer/__tests__/healer.test.mjs` — healer policy, persistence, orchestration, CLI, and structural tests.
- `scripts/ai/healer/__tests__/runtime-target-verdict.test.mjs` — physical/logical runtime target verdict tests.

**Modify:**

- `package.json` — point the existing public commands at the relocated CLI files and include relocated tests in `ai:test:self`.

**Delete through relocation:**

- `scripts/ai/heal-flow.mjs`
- `scripts/ai/submit-heal-candidate.mjs`
- `scripts/ai/apply-heal-proposal.mjs`
- `scripts/ai/lib/mobile-healer.mjs`
- `scripts/ai/lib/mobile-heal-verification.mjs`
- `scripts/ai/lib/heal-flow-policy.mjs`
- `scripts/ai/lib/heal-run-store.mjs`
- `scripts/ai/__tests__/healer.test.mjs`
- `scripts/ai/__tests__/runtime-target-verdict.test.mjs`

---

### Task 1: Consolidate the healer feature module

**Files:**

- Move: `scripts/ai/heal-flow.mjs` → `scripts/ai/healer/heal-flow.mjs`
- Move: `scripts/ai/submit-heal-candidate.mjs` → `scripts/ai/healer/submit-heal-candidate.mjs`
- Move: `scripts/ai/apply-heal-proposal.mjs` → `scripts/ai/healer/apply-heal-proposal.mjs`
- Move: `scripts/ai/lib/mobile-healer.mjs` → `scripts/ai/healer/lib/mobile-healer.mjs`
- Move: `scripts/ai/lib/mobile-heal-verification.mjs` → `scripts/ai/healer/lib/mobile-heal-verification.mjs`
- Move: `scripts/ai/lib/heal-flow-policy.mjs` → `scripts/ai/healer/lib/heal-flow-policy.mjs`
- Move unchanged: `scripts/ai/lib/heal-run-store.mjs` → `scripts/ai/healer/lib/heal-run-store.mjs`
- Move and modify: `scripts/ai/__tests__/healer.test.mjs` → `scripts/ai/healer/__tests__/healer.test.mjs`
- Move and modify: `scripts/ai/__tests__/runtime-target-verdict.test.mjs` → `scripts/ai/healer/__tests__/runtime-target-verdict.test.mjs`
- Modify: `package.json`

**Interfaces:**

- Consumes: existing exports from `scripts/lib/env.mjs`, `scripts/device/*.mjs`, `scripts/ai/lib/spec-parser.mjs`, `scripts/ai/lib/maestro-yaml.mjs`, `scripts/ai/generated-flow-gate.mjs`, and `scripts/ai/review-generated-flow.mjs`.
- Produces: unchanged exports `parseHealArgs`, `parseSubmitArgs`, `parseApplyArgs`, `createMobileHealProposal`, `submitMobileHealAgentCandidate`, `applyMobileHealProposal`, `createMobileHealVerification`, `classifyMaestroFailure`, policy helpers, and run-store helpers at their new feature-owned paths.

- [ ] **Step 1: Read the test-quality rules before changing the test suite**

Read the complete Superpowers reference:

```text
/Users/maybebest/.codex/plugins/cache/openai-curated-remote/superpowers/6.2.0/skills/test-driven-development/writing-good-tests.md
```

Confirm that the structural test asserts observable repository layout and npm contracts rather than mocks or implementation call counts.

- [ ] **Step 2: Establish the focused green baseline**

Run:

```bash
node --test scripts/ai/__tests__/healer.test.mjs scripts/ai/__tests__/runtime-target-verdict.test.mjs
```

Expected: 16 tests pass, zero fail, and no warnings or unhandled errors appear.

- [ ] **Step 3: Add the failing structural contract to the existing healer test**

Add `fileURLToPath` and the following repository-layout test to `scripts/ai/__tests__/healer.test.mjs`. Keep it in this existing file so it moves with the rest of the healer suite.

```javascript
import { fileURLToPath } from 'node:url';

function findRepositoryRoot(startDirectory) {
  let current = path.resolve(startDirectory);
  while (current !== path.dirname(current)) {
    if (fs.existsSync(path.join(current, 'package.json'))) return current;
    current = path.dirname(current);
  }
  throw new Error('Repository root containing package.json was not found.');
}

test('healer-owned code and tests live under one feature directory', () => {
  const repositoryRoot = findRepositoryRoot(path.dirname(fileURLToPath(import.meta.url)));
  const expectedPaths = [
    'scripts/ai/healer/heal-flow.mjs',
    'scripts/ai/healer/submit-heal-candidate.mjs',
    'scripts/ai/healer/apply-heal-proposal.mjs',
    'scripts/ai/healer/lib/mobile-healer.mjs',
    'scripts/ai/healer/lib/mobile-heal-verification.mjs',
    'scripts/ai/healer/lib/heal-flow-policy.mjs',
    'scripts/ai/healer/lib/heal-run-store.mjs',
    'scripts/ai/healer/__tests__/healer.test.mjs',
    'scripts/ai/healer/__tests__/runtime-target-verdict.test.mjs'
  ];
  const legacyPaths = [
    'scripts/ai/heal-flow.mjs',
    'scripts/ai/submit-heal-candidate.mjs',
    'scripts/ai/apply-heal-proposal.mjs',
    'scripts/ai/lib/mobile-healer.mjs',
    'scripts/ai/lib/mobile-heal-verification.mjs',
    'scripts/ai/lib/heal-flow-policy.mjs',
    'scripts/ai/lib/heal-run-store.mjs',
    'scripts/ai/__tests__/healer.test.mjs',
    'scripts/ai/__tests__/runtime-target-verdict.test.mjs'
  ];

  for (const relativePath of expectedPaths) {
    assert.equal(fs.existsSync(path.join(repositoryRoot, relativePath)), true, `${relativePath} must exist`);
  }
  for (const relativePath of legacyPaths) {
    assert.equal(fs.existsSync(path.join(repositoryRoot, relativePath)), false, `${relativePath} must not exist`);
  }

  const packageJson = JSON.parse(fs.readFileSync(path.join(repositoryRoot, 'package.json'), 'utf8'));
  assert.equal(packageJson.scripts['ai:test:heal'], 'node scripts/ai/healer/heal-flow.mjs');
  assert.equal(packageJson.scripts['ai:test:heal:submit'], 'node scripts/ai/healer/submit-heal-candidate.mjs');
  assert.equal(packageJson.scripts['ai:test:heal:apply'], 'node scripts/ai/healer/apply-heal-proposal.mjs');
});
```

- [ ] **Step 4: Run the structural test and verify the RED state**

Run:

```bash
node --test --test-name-pattern="healer-owned code and tests live under one feature directory" scripts/ai/__tests__/healer.test.mjs
```

Expected: the new structural test fails because `scripts/ai/healer/heal-flow.mjs` does not yet exist. Existing unrelated tests are skipped by the name filter.

- [ ] **Step 5: Relocate CLI entry points and adjust only their shared environment imports**

Move each CLI with `apply_patch`. Preserve every other byte and change only this import in all three files:

```diff
-import { REPO_ROOT, resolveEnv } from '../lib/env.mjs';
+import { REPO_ROOT, resolveEnv } from '../../lib/env.mjs';
```

Keep each existing local healer import unchanged because `./lib/mobile-healer.mjs` remains correct from the new feature root.

- [ ] **Step 6: Relocate internal healer modules and adjust only imports that cross the feature boundary**

Move `heal-run-store.mjs` without content changes. Apply these exact import changes to the other modules:

```diff
// scripts/ai/healer/lib/mobile-healer.mjs
-import { REPO_ROOT } from '../../lib/env.mjs';
+import { REPO_ROOT } from '../../../lib/env.mjs';
...
-import { readSpecFile, specSha256 } from './spec-parser.mjs';
+import { readSpecFile, specSha256 } from '../../lib/spec-parser.mjs';
```

```diff
// scripts/ai/healer/lib/mobile-heal-verification.mjs
-import { REPO_ROOT } from '../../lib/env.mjs';
-import { freshInstall, isBooted, resolveApkForAppId, runsDir, serialOf } from '../../device/device-lib.mjs';
-import { runMaestroFlow } from '../../device/run-flow.mjs';
-import { verifyPhysicalMaestroGateResult } from '../generated-flow-gate.mjs';
-import { reviewFlow } from '../review-generated-flow.mjs';
-import { lintMaestroFlow, parseMaestroFlow } from './maestro-yaml.mjs';
+import { REPO_ROOT } from '../../../lib/env.mjs';
+import { freshInstall, isBooted, resolveApkForAppId, runsDir, serialOf } from '../../../device/device-lib.mjs';
+import { runMaestroFlow } from '../../../device/run-flow.mjs';
+import { verifyPhysicalMaestroGateResult } from '../../generated-flow-gate.mjs';
+import { reviewFlow } from '../../review-generated-flow.mjs';
+import { lintMaestroFlow, parseMaestroFlow } from '../../lib/maestro-yaml.mjs';
```

```diff
// scripts/ai/healer/lib/heal-flow-policy.mjs
-import { parseMaestroFlow } from './maestro-yaml.mjs';
+import { parseMaestroFlow } from '../../lib/maestro-yaml.mjs';
```

Keep imports between healer-owned `lib/` modules unchanged.

- [ ] **Step 7: Relocate healer tests and adjust only imports to shared AI modules**

Move both test files. The CLI and healer-owned `lib/` imports remain correct relative to the new `__tests__/` directory. Apply only these shared-module changes:

```diff
// scripts/ai/healer/__tests__/healer.test.mjs
-import { specSha256 } from '../lib/spec-parser.mjs';
+import { specSha256 } from '../../lib/spec-parser.mjs';
```

```diff
// scripts/ai/healer/__tests__/runtime-target-verdict.test.mjs
-import * as gate from '../generated-flow-gate.mjs';
+import * as gate from '../../generated-flow-gate.mjs';
 import { createMobileHealVerification } from '../lib/mobile-heal-verification.mjs';
-import { specSha256 } from '../lib/spec-parser.mjs';
+import { specSha256 } from '../../lib/spec-parser.mjs';
```

- [ ] **Step 8: Update npm targets without renaming public commands**

Apply this exact `package.json` change:

```diff
-    "ai:test:heal": "node scripts/ai/heal-flow.mjs",
-    "ai:test:heal:submit": "node scripts/ai/submit-heal-candidate.mjs",
-    "ai:test:heal:apply": "node scripts/ai/apply-heal-proposal.mjs",
-    "ai:test:self": "node --test scripts/ai/__tests__/*.test.mjs",
+    "ai:test:heal": "node scripts/ai/healer/heal-flow.mjs",
+    "ai:test:heal:submit": "node scripts/ai/healer/submit-heal-candidate.mjs",
+    "ai:test:heal:apply": "node scripts/ai/healer/apply-heal-proposal.mjs",
+    "ai:test:self": "node --test scripts/ai/__tests__/*.test.mjs scripts/ai/healer/__tests__/*.test.mjs",
```

- [ ] **Step 9: Verify GREEN for the structural contract**

Run:

```bash
node --test --test-name-pattern="healer-owned code and tests live under one feature directory" scripts/ai/healer/__tests__/healer.test.mjs
```

Expected: the structural test passes; unrelated tests are skipped by the name filter.

- [ ] **Step 10: Run all relocated healer tests**

Run:

```bash
node --test scripts/ai/healer/__tests__/*.test.mjs
```

Expected: 17 tests pass, zero fail, and no warnings or unhandled errors appear.

- [ ] **Step 11: Verify public CLI loading and help output**

Run each command separately:

```bash
npm run ai:test:heal -- --help
npm run ai:test:heal:submit -- --help
npm run ai:test:heal:apply -- --help
```

Expected: each exits zero and prints the same usage text asserted by the existing healer tests.

- [ ] **Step 12: Run the mandatory framework verification**

Run each command and inspect its complete output:

```bash
npm run ai:test:self
npm run ai:spec:drift
```

Expected: both commands exit zero with no failed tests or reported drift.

- [ ] **Step 13: Audit the diff for relocation-only behavior**

Run:

```bash
git diff --check
git diff --find-renames=90% --summary
git status --short
```

Expected: no whitespace errors; nine legacy files are represented as relocations into `scripts/ai/healer/`; source content diffs are limited to the structural test, relative imports, and `package.json` script targets; there are no documentation changes in the implementation diff because the approved design and implementation plan are already committed.

- [ ] **Step 14: Commit the implementation**

Stage only the relocated healer files and `package.json`, then commit:

```bash
git add package.json scripts/ai/healer scripts/ai/heal-flow.mjs scripts/ai/submit-heal-candidate.mjs scripts/ai/apply-heal-proposal.mjs scripts/ai/lib/mobile-healer.mjs scripts/ai/lib/mobile-heal-verification.mjs scripts/ai/lib/heal-flow-policy.mjs scripts/ai/lib/heal-run-store.mjs scripts/ai/__tests__/healer.test.mjs scripts/ai/__tests__/runtime-target-verdict.test.mjs
git commit -m "refactor: consolidate healer module"
```
