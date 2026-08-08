// Maestro selector policy — the mobile analog of the web framework's selector-policy.mjs.
// Scores candidate selectors for a view-hierarchy node so discovery surfaces the most
// stable option first:
//   id   (resource-id / Compose testTag)  -> 100
//   accessibility (accessibilityText)     ->  80
//   text (visible label)                  ->  70
// index/point/coordinate selectors are never produced (they are forbidden in flows).

const ID_CANDIDATE_SCORE = 100;
const ACCESSIBILITY_CANDIDATE_SCORE = 80;
const TEXT_CANDIDATE_SCORE = 70;

function normalizeValue(value) {
  if (value === null || value === undefined) {
    return null;
  }
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text.length > 0 ? text : null;
}

// resource-id can be "com.darkgfe:id/login_button" — the short id name is the
// portable Maestro selector (`id: login_button`).
export function shortResourceId(resourceId) {
  const value = normalizeValue(resourceId);
  if (!value) {
    return null;
  }
  const slash = value.lastIndexOf('/');
  return slash >= 0 ? value.slice(slash + 1) : value;
}

export function isStableTestId(value) {
  const text = normalizeValue(value);
  if (!text) {
    return false;
  }
  if (text.length > 80 || /\s/.test(text)) {
    return false;
  }
  if (!/[a-z]/i.test(text) || /^[0-9_-]+$/.test(text)) {
    return false;
  }
  if (/^[a-f0-9]{8,}$/i.test(text) || /\b\d{10,}\b/.test(text)) {
    return false;
  }
  return !/[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}/i.test(text);
}

export function isStableText(value) {
  const text = normalizeValue(value);
  if (!text) {
    return false;
  }
  if (text.length > 80) {
    return false;
  }
  if (/^\d+$/.test(text) || /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/.test(text)) {
    return false;
  }
  if (/[A-F0-9]{12,}/.test(text)) {
    return false;
  }
  return true;
}

function quote(value) {
  return JSON.stringify(value);
}

// Builds ranked Maestro selector candidates for a normalized element.
export function buildSelectorCandidates(element) {
  const candidates = [];
  const shortId = shortResourceId(element.resourceId);
  const accessibility = normalizeValue(element.accessibilityText);
  const text = normalizeValue(element.text);

  if (isStableTestId(shortId)) {
    candidates.push({
      type: 'id',
      selector: { id: shortId },
      maestro: `id: ${quote(shortId)}`,
      score: ID_CANDIDATE_SCORE,
      reason: 'Stable resource-id is available; prefer it before text fallbacks.'
    });
  }

  if (accessibility && isStableText(accessibility) && accessibility !== text) {
    candidates.push({
      type: 'accessibility',
      selector: { text: accessibility },
      maestro: `text: ${quote(accessibility)}`,
      score: ACCESSIBILITY_CANDIDATE_SCORE,
      reason: 'Accessibility label is exposed to assistive tech and to Maestro text matching.'
    });
  }

  if (isStableText(text)) {
    candidates.push({
      type: 'text',
      selector: { text },
      maestro: `text: ${quote(text)}`,
      score: TEXT_CANDIDATE_SCORE,
      reason: 'Visible text looks stable enough to use as a fallback.'
    });
  }

  const seen = new Set();
  return candidates
    .filter((candidate) => {
      if (seen.has(candidate.maestro)) {
        return false;
      }
      seen.add(candidate.maestro);
      return true;
    })
    .sort((a, b) => b.score - a.score);
}

// Maps a raw Maestro-hierarchy node's attributes to a normalized discovery element
// with ranked selector candidates. Returns null for nodes with no usable selector.
export function createDiscoveryElement(attributes, index, context = {}) {
  const element = {
    elementIndex: index,
    androidContentDescendant: context.androidContentDescendant === true,
    class: normalizeValue(attributes.class),
    packageName: normalizeValue(attributes.packageName ?? attributes.package ?? attributes['package-name']),
    resourceId: normalizeValue(attributes['resource-id']),
    text: normalizeValue(attributes.text),
    accessibilityText: normalizeValue(attributes.accessibilityText),
    hintText: normalizeValue(attributes.hintText),
    bounds: normalizeValue(attributes.bounds),
    clickable: attributes.clickable === 'true',
    enabled: attributes.enabled === 'true',
    focused: attributes.focused === 'true',
    scrollable: attributes.scrollable === 'true'
  };
  element.candidateSelectors = buildSelectorCandidates(element);
  if (element.candidateSelectors.length === 0) {
    return null;
  }
  return element;
}

// Detects a forbidden selector form in a string (defensive; the YAML lint is authoritative).
export function hasForbiddenSelector(value) {
  return /\b(point|index|childOf)\s*:/.test(String(value ?? ''));
}
