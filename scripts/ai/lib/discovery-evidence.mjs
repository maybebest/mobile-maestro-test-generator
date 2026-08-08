// Pure UI-discovery evidence policy. Discovery is only useful when it is tied to
// app-owned selector candidates and an exact spec/app/APK identity.

function normalized(value) {
  if (value === null || value === undefined) {
    return '';
  }
  return String(value).replace(/\s+/g, ' ').trim();
}

function labelsFor(element) {
  return [normalized(element?.text), normalized(element?.accessibilityText)].filter(Boolean);
}

function hasSelectorCandidate(element) {
  return Array.isArray(element?.candidateSelectors) && element.candidateSelectors.some((candidate) => {
    if (!candidate || typeof candidate !== 'object') {
      return false;
    }
    return typeof candidate.maestro === 'string' && candidate.maestro.trim().length > 0;
  });
}

function packageFromResourceId(resourceId) {
  return resourceId.match(/^([a-z][\w.]*)\:id\//i)?.[1]?.toLowerCase() ?? '';
}

function isKnownOverlayPackage(packageName) {
  return /(^|\.)(systemui|permissioncontroller)(\.|$)|\.inputmethod\.|^com\.android\.launcher|^com\.google\.android\.apps\.nexuslauncher/.test(packageName);
}

// Maestro 2.6.1 does not expose package ownership for Flutter semantics. Keep this
// fallback deliberately narrow and require the separate foreground-app proof below.
const UNOWNED_FLUTTER_SEMANTIC_CLASSES = new Set([
  'android.view.view',
  'android.widget.imageview'
]);

function rejectionReason(element, { targetAppId, foregroundAppId } = {}) {
  const resourceId = normalized(element?.resourceId ?? element?.['resource-id']).toLowerCase();
  const packageName = normalized(element?.packageName ?? element?.package).toLowerCase();
  const resourcePackage = packageFromResourceId(resourceId);
  const className = normalized(element?.class).toLowerCase();
  const label = labelsFor(element).join(' ').toLowerCase();
  const targetPackage = normalized(targetAppId).toLowerCase();
  const foregroundPackage = normalized(foregroundAppId).toLowerCase();

  if (!hasSelectorCandidate(element)) {
    return 'no selector candidate';
  }
  if (targetPackage && foregroundPackage !== targetPackage) {
    return `target app is not foreground (${foregroundPackage || 'unknown'})`;
  }

  if (resourceId === 'android:id/content') {
    return 'generic Android content root';
  }
  if (/android\.systemui|systemui/.test(resourceId) || /android\.systemui|systemui/.test(packageName)) {
    return 'SystemUI node';
  }
  if (/(^|[_:/-])(status[_-]?bar|navigation[_-]?bar|system[_-]?icons?|notification|cutout[_-]?space|clock)([_:/-]|$)/.test(resourceId)) {
    return 'Android status/navigation chrome';
  }
  if (/com\.android\.launcher|launcher/.test(packageName) || /(^|[_:/-])(launcher|workspace|drag[_-]?layer|scrim[_-]?view|search[_-]?container|smartspace|hotseat|apps[_-]?view|page[_-]?indicator|widget)([_:/-]|$)/.test(resourceId)) {
    return 'launcher/workspace node';
  }
  if (/android system.*(screen|lock)|security (?:&|and) privacy notification:.*screen lock|screen (is )?locked|lock screen|serial console (enabled|notification)?/.test(label)) {
    return 'Android screen-lock or serial-console notification';
  }
  if (/statusbar|navigationbar/.test(className)) {
    return 'Android status/navigation chrome';
  }
  if (isKnownOverlayPackage(packageName) || isKnownOverlayPackage(resourcePackage)) {
    return 'keyboard/permission/system overlay node';
  }
  if (targetPackage) {
    if (packageName === targetPackage || resourcePackage === targetPackage) {
      return null;
    }
    if (packageName || resourcePackage) {
      return `foreign package node (${packageName || resourcePackage})`;
    }
    // Flutter semantics are commonly emitted as unowned android.view.View nodes.
    // They are accepted only after the separate foreground-package check succeeded.
    if (element?.androidContentDescendant === true
      && UNOWNED_FLUTTER_SEMANTIC_CLASSES.has(className)
      && labelsFor(element).length > 0
      && !resourceId) {
      return null;
    }
    return 'node ownership cannot be established';
  }
  return null;
}

// Keeps selector-bearing app content and reports every rejected element so callers can
// make the artifact auditable without retaining SystemUI/launcher selector noise.
export function filterDiscoveryElements(elements, ownership = undefined) {
  const accepted = [];
  const rejectedElements = [];
  for (const element of Array.isArray(elements) ? elements : []) {
    const reason = rejectionReason(element, ownership);
    if (reason) {
      rejectedElements.push({ element, reason });
    } else {
      accepted.push(element);
    }
  }
  return { elements: accepted, rejectedElements };
}

function labelsContain(elements, pattern) {
  return elements.some((element) => labelsFor(element).some((label) => pattern.test(label)));
}

// Infers only high-confidence UI states. "unknown" remains useful evidence, whereas
// system/launcher-only captures are rejected by assessDiscoveryEvidence instead.
export function inferObservedScreen(elements, ownership = undefined) {
  const { elements: appElements } = filterDiscoveryElements(elements, ownership);

  if (labelsContain(appElements, /\bbook session\b/i)) {
    return 'booking';
  }
  if (labelsContain(appElements, /\bmy sessions\b|you don['’]t have any scheduled sessions yet/i)) {
    return 'sessions';
  }
  if (labelsContain(appElements, /\bverify your phone number\b|\bverification code\b/i)) {
    return 'otp';
  }
  if (labelsContain(appElements, /\benter your phone number\b|\bphone number\b/i)) {
    return 'phone-login';
  }
  if (labelsContain(appElements, /type your message here|\bbook now\b/i)) {
    return 'chat';
  }
  if (labelsContain(appElements, /^chats$|\ball advisors\b/i)) {
    return 'chats';
  }
  if (labelsContain(appElements, /select from the best advisors|\bproceed\b/i)) {
    return 'landing';
  }
  return 'unknown';
}

export function assessDiscoveryEvidence(elements, ownership = undefined) {
  const { elements: appElements, rejectedElements } = filterDiscoveryElements(elements, ownership);
  if (appElements.length === 0) {
    throw new Error(`EVIDENCE_GAP: discovery contains no app-owned selector candidates (${rejectedElements.length} element(s) rejected).`);
  }
  return {
    elements: appElements,
    observedScreen: inferObservedScreen(appElements, ownership),
    appOwnedElementCount: appElements.length,
    rejectedElementCount: rejectedElements.length
  };
}

function identityError(message) {
  return new Error(`ARTIFACT_IDENTITY: ${message}`);
}

function assertNonEmptyString(value, field, subject) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw identityError(`${subject} ${field} is missing.`);
  }
  return value.trim();
}

function assertSha256(value, field, subject) {
  const sha = assertNonEmptyString(value, field, subject);
  if (!/^[a-f0-9]{64}$/i.test(sha)) {
    throw identityError(`${subject} ${field} must be a SHA-256 hex digest.`);
  }
  return sha.toLowerCase();
}

// Verifies both that an artifact is from the identity-aware discovery format and that
// each requested identity field exactly matches the current construction context.
export function assertArtifactIdentity(artifact, expected) {
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) {
    throw identityError('artifact is missing or invalid.');
  }
  if (!expected || typeof expected !== 'object' || Array.isArray(expected)) {
    throw identityError('expected identity is missing or invalid.');
  }

  const actual = {
    specPath: assertNonEmptyString(artifact.specPath, 'specPath', 'artifact'),
    specSha256: assertSha256(artifact.specSha256, 'specSha256', 'artifact'),
    appId: assertNonEmptyString(artifact.appId, 'appId', 'artifact'),
    apkSha256: assertSha256(artifact.apkSha256, 'apkSha256', 'artifact'),
    deviceSerial: assertNonEmptyString(artifact.deviceSerial, 'deviceSerial', 'artifact')
  };

  for (const field of ['specPath', 'specSha256', 'appId', 'apkSha256', 'deviceSerial']) {
    if (expected[field] === undefined) {
      continue;
    }
    const expectedValue = field.endsWith('Sha256')
      ? assertSha256(expected[field], field, 'expected identity')
      : assertNonEmptyString(expected[field], field, 'expected identity');
    if (actual[field] !== expectedValue) {
      throw identityError(`${field} mismatch (expected ${expectedValue}, got ${actual[field]}).`);
    }
  }
  return artifact;
}
