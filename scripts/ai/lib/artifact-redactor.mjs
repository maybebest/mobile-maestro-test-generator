// Redacts untrusted provider/process diagnostics before they reach durable artifacts
// or terminal output. This module intentionally keeps only diagnostic structure, never
// credential values, and applies a hard output bound at every provider boundary.

export const DEFAULT_ARTIFACT_DIAGNOSTIC_LIMIT = 500;

const SENSITIVE_KEY = String.raw`(?:password|passwd|pwd|credential|client[_-]?secret|session(?:[_-]?id)?|otp|code|basic|oauth|(?:(?:access|refresh|auth)[_-]?)?token|api[_-]?key)`;
const QUOTED_VALUE = String.raw`(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')`;
const AUTH_SCHEME_VALUE = String.raw`(?:(?:Bearer|Basic)\s+[^\s,;}\]]+)`;
const UNQUOTED_VALUE = String.raw`[^\s,;}\]]+`;
const KEY_VALUE_PATTERN = new RegExp(String.raw`(["']?${SENSITIVE_KEY}["']?\s*[:=]\s*)(${QUOTED_VALUE}|${AUTH_SCHEME_VALUE}|${UNQUOTED_VALUE})`, 'gi');
const AUTHORIZATION_PATTERN = new RegExp(String.raw`(["']?authorization["']?\s*[:=]\s*)(${QUOTED_VALUE}|[^\r\n]+)`, 'gi');
const COOKIE_PATTERN = new RegExp(String.raw`(["']?(?:set[_-]?cookie|cookie)["']?\s*[:=]\s*)(${QUOTED_VALUE}|[^\r\n]+)`, 'gi');
const BASIC_CREDENTIAL_PATTERN = /\bBasic\s+[A-Za-z0-9+/_=-]{8,}/gi;

function sourceText(value) {
  return String(value?.message ?? value ?? 'Unknown failure.');
}

function bounded(text, limit) {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new TypeError('Artifact diagnostic limit must be a positive integer.');
  }
  const normalized = text.replace(/\s+/g, ' ').trim() || 'Unknown failure.';
  if (Buffer.byteLength(normalized, 'utf8') <= limit) return normalized;

  const suffix = limit >= Buffer.byteLength('…', 'utf8') ? '…' : '';
  const contentLimit = limit - Buffer.byteLength(suffix, 'utf8');
  let result = '';
  let resultBytes = 0;
  for (const codePoint of normalized) {
    const codePointBytes = Buffer.byteLength(codePoint, 'utf8');
    if (resultBytes + codePointBytes > contentLimit) break;
    result += codePoint;
    resultBytes += codePointBytes;
  }
  return `${result}${suffix}`;
}

function exactSecretValues(values) {
  if (values === undefined) return [];
  if (!Array.isArray(values)) throw new TypeError('Artifact exactValues must be an array.');
  const variants = new Set();
  for (const item of values) {
    if (typeof item !== 'string' || item.length === 0) continue;
    variants.add(item);
    variants.add(JSON.stringify(item).slice(1, -1));
    variants.add(item
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&apos;'));
    try {
      variants.add(encodeURIComponent(item));
    } catch {
      // An invalid lone surrogate still has its exact raw and JSON-escaped forms.
    }
  }
  variants.delete('');
  return [...variants].sort((left, right) => right.length - left.length);
}

// Full evidence files need the same generic protections as bounded diagnostics without
// whitespace folding or truncation. Exact values are replaced first so short OTPs and
// opaque values remain protected even when they have no recognizable shape.
export function redactArtifactText(value, { exactValues } = {}) {
  let redacted = String(value ?? '');
  for (const secret of exactSecretValues(exactValues)) {
    redacted = redacted.split(secret).join('[REDACTED]');
  }
  return redacted
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/[^:\s/@]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3')
    .replace(AUTHORIZATION_PATTERN, (_match, prefix) => `${prefix}[REDACTED]`)
    .replace(COOKIE_PATTERN, (_match, prefix) => `${prefix}[REDACTED]`)
    .replace(KEY_VALUE_PATTERN, (_match, prefix) => `${prefix}[REDACTED]`)
    .replace(BASIC_CREDENTIAL_PATTERN, 'Basic [REDACTED]')
    // Common opaque key forms which may appear without a key/value label.
    .replace(/\bsk-(?:proj|ant|live|test)?[_-]?[A-Za-z0-9_-]{12,}\b/gi, '[REDACTED_PROVIDER_KEY]')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_PROVIDER_KEY]')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gi, '[REDACTED_PROVIDER_KEY]')
    .replace(/\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{10,}\b/gi, '[REDACTED_PROVIDER_KEY]')
    .replace(/\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[REDACTED_EMAIL]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[REDACTED_UUID]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, (candidate) => (
      (candidate.match(/\d/g)?.length ?? 0) >= 7 ? '[REDACTED_PHONE]' : candidate
    ));
}

// Supports quoted JSON and shell/key-value shapes. Header-style authorization and
// cookie values are consumed as a whole line, so every authentication scheme is safe.
export function redactArtifactDiagnostic(value, limit = DEFAULT_ARTIFACT_DIAGNOSTIC_LIMIT) {
  const redacted = redactArtifactText(sourceText(value));
  return bounded(redacted, limit);
}
