// Canonical filesystem boundary for immutable gate artifacts.  Logical paths must
// first stay in their declared repository area; their real path must remain in the
// canonical area and resolve to a regular file.  This rejects symlink escapes while
// tolerating platform-level aliases such as /var -> /private/var.

import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

function isWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function artifactFailure(label, message) {
  throw new Error(`CANONICAL_ARTIFACT: ${label} ${message}`);
}

export function assertCanonicalRegularFile({ artifactPath, repoRoot, requiredArea, label = 'artifact' }) {
  if (typeof artifactPath !== 'string' || !artifactPath.trim()) artifactFailure(label, 'path is missing.');
  if (typeof repoRoot !== 'string' || !repoRoot.trim()) artifactFailure(label, 'repoRoot is missing.');
  if (typeof requiredArea !== 'string' || !requiredArea.trim() || path.isAbsolute(requiredArea)) {
    artifactFailure(label, 'required area is invalid.');
  }

  const logicalRoot = path.resolve(repoRoot);
  const logicalArea = path.resolve(logicalRoot, requiredArea);
  if (!isWithin(logicalRoot, logicalArea)) artifactFailure(label, 'required area escapes the repository.');
  const logicalPath = path.resolve(logicalRoot, artifactPath);
  if (!isWithin(logicalArea, logicalPath)) {
    artifactFailure(label, `path escapes the required ${requiredArea} area.`);
  }

  let canonicalRoot;
  let canonicalArea;
  let canonicalPath;
  try {
    canonicalRoot = realpathSync(logicalRoot);
    canonicalArea = realpathSync(logicalArea);
    canonicalPath = realpathSync(logicalPath);
  } catch (error) {
    artifactFailure(label, `could not be canonicalized: ${error.message}`);
  }
  if (!isWithin(canonicalRoot, canonicalArea) || !isWithin(canonicalArea, canonicalPath)) {
    artifactFailure(label, `canonical path escapes the allowed ${requiredArea} area.`);
  }
  if (!lstatSync(canonicalPath).isFile()) artifactFailure(label, 'must resolve to a regular file.');

  return Object.freeze({
    path: canonicalPath,
    relativePath: path.relative(canonicalRoot, canonicalPath).split(path.sep).join('/'),
    areaPath: canonicalArea,
    repoRoot: canonicalRoot
  });
}
