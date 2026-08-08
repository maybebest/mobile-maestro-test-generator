const XML_NAME_START = /[A-Za-z_]/;
const XML_NAME_CHARACTER = /[A-Za-z0-9_.:-]/;

const PASS_STATUSES = new Set(['PASS', 'PASSED', 'SUCCESS', 'SUCCESSFUL', 'OK']);
const FAILURE_STATUSES = new Set(['FAIL', 'FAILED', 'FAILURE', 'BROKEN']);
const ERROR_STATUSES = new Set(['ERROR', 'ERRORS']);
const SKIPPED_STATUSES = new Set([
  'SKIP',
  'SKIPPED',
  'DISABLED',
  'IGNORED',
  'NOT_RUN',
  'NOTRUN',
  'PENDING'
]);

class XmlSyntaxError extends Error {
  constructor(message, offset) {
    super(`${message} at character ${offset}.`);
    this.name = 'XmlSyntaxError';
  }
}

class JUnitStructureError extends Error {
  constructor(message) {
    super(message);
    this.name = 'JUnitStructureError';
  }
}

function emptyCounts() {
  return { total: 0, passed: 0, failed: 0, errors: 0, skipped: 0 };
}

function reject(reason, counts = emptyCounts()) {
  return { ok: false, reason, ...counts };
}

function isValidXmlCodePoint(codePoint) {
  return codePoint === 0x9
    || codePoint === 0xa
    || codePoint === 0xd
    || (codePoint >= 0x20 && codePoint <= 0xd7ff)
    || (codePoint >= 0xe000 && codePoint <= 0xfffd)
    || (codePoint >= 0x10000 && codePoint <= 0x10ffff);
}

function assertValidXmlCharacters(value, offset = 0) {
  let index = 0;
  for (const character of value) {
    if (!isValidXmlCodePoint(character.codePointAt(0))) {
      throw new XmlSyntaxError('XML contained an invalid character', offset + index);
    }
    index += character.length;
  }
}

function decodeEntity(entity, offset) {
  const named = {
    amp: '&',
    apos: "'",
    gt: '>',
    lt: '<',
    quot: '"'
  };
  if (Object.hasOwn(named, entity)) return named[entity];

  let codePoint;
  if (/^#\d+$/.test(entity)) codePoint = Number.parseInt(entity.slice(1), 10);
  else if (/^#x[\da-f]+$/i.test(entity)) codePoint = Number.parseInt(entity.slice(2), 16);
  else throw new XmlSyntaxError(`XML contained an unknown entity &${entity};`, offset);

  if (!isValidXmlCodePoint(codePoint)) {
    throw new XmlSyntaxError(`XML entity &${entity}; referenced an invalid character`, offset);
  }
  return String.fromCodePoint(codePoint);
}

function decodeXmlEntities(value, offset) {
  let decoded = '';
  let cursor = 0;
  while (cursor < value.length) {
    const ampersand = value.indexOf('&', cursor);
    if (ampersand === -1) return decoded + value.slice(cursor);
    decoded += value.slice(cursor, ampersand);
    const semicolon = value.indexOf(';', ampersand + 1);
    if (semicolon === -1) {
      throw new XmlSyntaxError('XML contained an unterminated entity', offset + ampersand);
    }
    const entity = value.slice(ampersand + 1, semicolon);
    decoded += decodeEntity(entity, offset + ampersand);
    cursor = semicolon + 1;
  }
  return decoded;
}

function readXmlName(xml, start) {
  if (!XML_NAME_START.test(xml[start] ?? '')) {
    throw new XmlSyntaxError('Expected an XML name', start);
  }
  let end = start + 1;
  while (end < xml.length && XML_NAME_CHARACTER.test(xml[end])) end += 1;
  return { name: xml.slice(start, end), end };
}

function skipWhitespace(xml, start) {
  let end = start;
  while (xml[end] === ' ' || xml[end] === '\t' || xml[end] === '\r' || xml[end] === '\n') end += 1;
  return end;
}

function isXmlWhitespace(value) {
  for (const character of value) {
    if (character !== ' ' && character !== '\t' && character !== '\r' && character !== '\n') return false;
  }
  return true;
}

function isValidXmlDeclaration(value) {
  return /^xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(['"])(1\.[01])\1(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(['"])[A-Za-z][A-Za-z0-9._-]*\3)?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(['"])(?:yes|no)\4)?[ \t\r\n]*$/.test(value);
}

function localName(name) {
  return name.slice(name.lastIndexOf(':') + 1).toLowerCase();
}

function parseXmlDocument(source) {
  if (typeof source !== 'string') {
    throw new XmlSyntaxError('XML input must be a string', 0);
  }
  const xml = source.startsWith('\uFEFF') ? source.slice(1) : source;
  assertValidXmlCharacters(xml);

  const stack = [];
  let root;
  let offset = 0;
  let sawXmlDeclaration = false;

  function appendElement(element) {
    if (stack.length > 0) {
      stack.at(-1).children.push(element);
      return;
    }
    if (root) throw new XmlSyntaxError('XML contained more than one root element', offset);
    root = element;
  }

  while (offset < xml.length) {
    if (xml[offset] !== '<') {
      const nextMarkup = xml.indexOf('<', offset);
      const end = nextMarkup === -1 ? xml.length : nextMarkup;
      const text = xml.slice(offset, end);
      if (text.includes(']]>')) throw new XmlSyntaxError('XML text contained a CDATA terminator', offset);
      decodeXmlEntities(text, offset);
      if (stack.length === 0 && !isXmlWhitespace(text)) {
        throw new XmlSyntaxError('XML contained text outside its root element', offset);
      }
      offset = end;
      continue;
    }

    if (xml.startsWith('<!--', offset)) {
      const end = xml.indexOf('-->', offset + 4);
      if (end === -1) throw new XmlSyntaxError('XML comment was not closed', offset);
      if (xml.slice(offset + 4, end).includes('--')) {
        throw new XmlSyntaxError('XML comment contained an invalid double hyphen', offset);
      }
      offset = end + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', offset)) {
      if (stack.length === 0) throw new XmlSyntaxError('CDATA appeared outside the root element', offset);
      const end = xml.indexOf(']]>', offset + 9);
      if (end === -1) throw new XmlSyntaxError('CDATA section was not closed', offset);
      offset = end + 3;
      continue;
    }

    if (xml.startsWith('<?', offset)) {
      const end = xml.indexOf('?>', offset + 2);
      if (end === -1) throw new XmlSyntaxError('XML processing instruction was not closed', offset);
      const targetStart = offset + 2;
      const { name: target, end: targetEnd } = readXmlName(xml, targetStart);
      if (target.toLowerCase() === 'xml') {
        const declaration = xml.slice(targetStart, end);
        if (target !== 'xml' || !isValidXmlDeclaration(declaration)) {
          throw new XmlSyntaxError('XML declaration was malformed', offset);
        }
        if (sawXmlDeclaration || root || stack.length > 0 || offset !== 0) {
          throw new XmlSyntaxError('XML declaration was not at the start of the document', offset);
        }
        sawXmlDeclaration = true;
      } else if (targetEnd < end && !isXmlWhitespace(xml.slice(targetEnd, targetEnd + 1))) {
        throw new XmlSyntaxError('XML processing instruction target was malformed', targetEnd);
      }
      offset = end + 2;
      continue;
    }

    if (xml.startsWith('<!', offset)) {
      throw new XmlSyntaxError('XML declarations such as DOCTYPE are not supported', offset);
    }

    if (xml.startsWith('</', offset)) {
      const { name, end: nameEnd } = readXmlName(xml, offset + 2);
      const end = skipWhitespace(xml, nameEnd);
      if (xml[end] !== '>') throw new XmlSyntaxError('XML closing tag was malformed', end);
      const openElement = stack.pop();
      if (!openElement || openElement.name !== name) {
        throw new XmlSyntaxError(`XML closing tag </${name}> did not match its opening tag`, offset);
      }
      offset = end + 1;
      continue;
    }

    const elementOffset = offset;
    const { name, end: nameEnd } = readXmlName(xml, offset + 1);
    const element = { name, attributes: Object.create(null), children: [] };
    offset = nameEnd;
    let parsedAttribute = false;

    while (offset < xml.length) {
      const beforeWhitespace = offset;
      offset = skipWhitespace(xml, offset);
      const hadWhitespace = offset > beforeWhitespace;

      if (xml.startsWith('/>', offset)) {
        appendElement(element);
        offset += 2;
        break;
      }
      if (xml[offset] === '>') {
        appendElement(element);
        stack.push(element);
        offset += 1;
        break;
      }
      if ((parsedAttribute || offset === nameEnd) && !hadWhitespace) {
        throw new XmlSyntaxError('XML attributes must be separated by whitespace', offset);
      }

      const { name: attributeName, end: attributeNameEnd } = readXmlName(xml, offset);
      if (Object.hasOwn(element.attributes, attributeName)) {
        throw new XmlSyntaxError(`XML element <${name}> repeated attribute ${attributeName}`, offset);
      }
      offset = skipWhitespace(xml, attributeNameEnd);
      if (xml[offset] !== '=') throw new XmlSyntaxError(`XML attribute ${attributeName} had no value`, offset);
      offset = skipWhitespace(xml, offset + 1);
      const quote = xml[offset];
      if (quote !== '"' && quote !== "'") {
        throw new XmlSyntaxError(`XML attribute ${attributeName} was not quoted`, offset);
      }
      const valueStart = offset + 1;
      const valueEnd = xml.indexOf(quote, valueStart);
      if (valueEnd === -1) throw new XmlSyntaxError(`XML attribute ${attributeName} was not closed`, offset);
      const encodedValue = xml.slice(valueStart, valueEnd);
      if (encodedValue.includes('<')) {
        throw new XmlSyntaxError(`XML attribute ${attributeName} contained an unescaped <`, valueStart);
      }
      element.attributes[attributeName] = decodeXmlEntities(encodedValue, valueStart);
      parsedAttribute = true;
      offset = valueEnd + 1;
    }

    if (offset >= xml.length && (stack.at(-1) === element || !xml.endsWith('/>'))) {
      throw new XmlSyntaxError(`XML opening tag <${name}> was not closed`, elementOffset);
    }
  }

  if (stack.length > 0) {
    throw new XmlSyntaxError(`XML element <${stack.at(-1).name}> was not closed`, xml.length);
  }
  if (!root) throw new XmlSyntaxError('XML contained no root element', 0);
  return root;
}

function attribute(element, name) {
  const entry = Object.entries(element.attributes)
    .find(([attributeName]) => localName(attributeName) === name);
  return entry?.[1];
}

function childElements(element, name) {
  return element.children.filter((child) => localName(child.name) === name);
}

function descendants(element, name) {
  const matches = [];
  for (const child of element.children) {
    if (localName(child.name) === name) matches.push(child);
    matches.push(...descendants(child, name));
  }
  return matches;
}

function optionalCount(element, name, context) {
  const raw = attribute(element, name);
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new JUnitStructureError(`${context} had an invalid ${name} count: ${JSON.stringify(raw)}.`);
  }
  const count = Number(raw);
  if (!Number.isSafeInteger(count)) {
    throw new JUnitStructureError(`${context} had an unsafe ${name} count.`);
  }
  return count;
}

function statusOutcome(element, context) {
  const raw = attribute(element, 'status');
  if (raw === undefined) return undefined;
  const normalized = raw.trim().toUpperCase().replace(/[\s-]+/g, '_');
  if (PASS_STATUSES.has(normalized)) return 'pass';
  if (FAILURE_STATUSES.has(normalized)) return 'failure';
  if (ERROR_STATUSES.has(normalized)) return 'error';
  if (SKIPPED_STATUSES.has(normalized)) return 'skipped';
  throw new JUnitStructureError(`${context} had an unsupported status: ${JSON.stringify(raw)}.`);
}

function testcaseOutcome(testcase, context) {
  if (childElements(testcase, 'error').length > 0) return 'error';
  if (childElements(testcase, 'failure').length > 0) return 'failure';
  if (childElements(testcase, 'skipped').length > 0) return 'skipped';
  return statusOutcome(testcase, context) ?? 'pass';
}

function normalizeFileIdentity(value) {
  const slashNormalized = value.trim().replaceAll('\\', '/');
  const prefix = slashNormalized.startsWith('/') ? '/' : '';
  const segments = [];
  for (const segment of slashNormalized.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0 && segments.at(-1) !== '..') segments.pop();
      else if (!prefix) segments.push(segment);
      continue;
    }
    segments.push(segment);
  }
  return `${prefix}${segments.join('/')}`;
}

function targetIdentityError(testcases, { targetName, targetPath }) {
  if (targetName === undefined && targetPath === undefined) return undefined;
  const expectedName = targetName === undefined ? undefined : normalizeFileIdentity(targetName).split('/').at(-1);
  const expectedPath = targetPath === undefined ? undefined : normalizeFileIdentity(targetPath);

  for (const [index, testcase] of testcases.entries()) {
    const actual = attribute(testcase, 'file');
    const label = attribute(testcase, 'name') || `#${index + 1}`;
    if (actual === undefined || !actual.trim()) {
      return `JUnit testcase ${JSON.stringify(label)} had no file identity for the expected target.`;
    }
    const actualPath = normalizeFileIdentity(actual);
    if (expectedName !== undefined && actualPath.split('/').at(-1) !== expectedName) {
      return `JUnit testcase ${JSON.stringify(label)} file ${JSON.stringify(actual)} did not match target name ${JSON.stringify(targetName)}.`;
    }
    if (expectedPath !== undefined && actualPath !== expectedPath) {
      return `JUnit testcase ${JSON.stringify(label)} file ${JSON.stringify(actual)} did not match target path ${JSON.stringify(targetPath)}.`;
    }
  }
  return undefined;
}

function validateExpectedTarget(options) {
  for (const key of ['targetName', 'targetPath']) {
    if (options[key] !== undefined && (typeof options[key] !== 'string' || !options[key].trim())) {
      throw new JUnitStructureError(`Expected JUnit ${key} must be a nonempty string.`);
    }
  }
}

function analyzeJUnit(root, options) {
  validateExpectedTarget(options);
  const rootKind = localName(root.name);
  if (rootKind !== 'testsuite' && rootKind !== 'testsuites') {
    throw new JUnitStructureError('JUnit report root must be <testsuite> or <testsuites>.');
  }

  const suites = rootKind === 'testsuite' ? [root] : childElements(root, 'testsuite');
  if (rootKind === 'testsuites') {
    const misplacedCases = childElements(root, 'testcase');
    if (misplacedCases.length > 0) {
      throw new JUnitStructureError('JUnit <testcase> elements must belong to a <testsuite>.');
    }
  }

  const testcases = [];
  let declaredFailures = 0;
  let declaredErrors = 0;
  let declaredSkipped = 0;
  let suiteStatusFailures = 0;
  let suiteStatusErrors = 0;
  let suiteStatusSkipped = 0;

  for (const [suiteIndex, suite] of suites.entries()) {
    if (descendants(suite, 'testsuite').length > 0) {
      throw new JUnitStructureError('Nested <testsuite> elements are not supported.');
    }
    const suiteCases = childElements(suite, 'testcase');
    const misplacedCases = descendants(suite, 'testcase').filter((candidate) => !suiteCases.includes(candidate));
    if (misplacedCases.length > 0) {
      throw new JUnitStructureError('JUnit <testcase> elements must be direct children of <testsuite>.');
    }
    const label = attribute(suite, 'name') || `#${suiteIndex + 1}`;
    const context = `JUnit suite ${JSON.stringify(label)}`;
    const declaredTests = optionalCount(suite, 'tests', context);
    if (declaredTests !== undefined && declaredTests !== suiteCases.length) {
      throw new JUnitStructureError(`${context} declared ${declaredTests} test cases but contained ${suiteCases.length}.`);
    }
    declaredFailures += optionalCount(suite, 'failures', context) ?? 0;
    declaredErrors += optionalCount(suite, 'errors', context) ?? 0;
    declaredSkipped += optionalCount(suite, 'skipped', context) ?? 0;
    const suiteOutcome = statusOutcome(suite, context);
    if (suiteOutcome === 'failure') suiteStatusFailures += 1;
    if (suiteOutcome === 'error') suiteStatusErrors += 1;
    if (suiteOutcome === 'skipped') suiteStatusSkipped += 1;
    if (childElements(suite, 'failure').length > 0) suiteStatusFailures += 1;
    if (childElements(suite, 'error').length > 0) suiteStatusErrors += 1;
    if (childElements(suite, 'skipped').length > 0) suiteStatusSkipped += 1;
    testcases.push(...suiteCases);
  }

  const total = testcases.length;
  if (rootKind === 'testsuites') {
    const rootContext = 'JUnit <testsuites> aggregate';
    const declaredTests = optionalCount(root, 'tests', rootContext);
    if (declaredTests !== undefined && declaredTests !== total) {
      throw new JUnitStructureError(`${rootContext} declared ${declaredTests} test cases but contained ${total}.`);
    }
    declaredFailures = Math.max(declaredFailures, optionalCount(root, 'failures', rootContext) ?? 0);
    declaredErrors = Math.max(declaredErrors, optionalCount(root, 'errors', rootContext) ?? 0);
    declaredSkipped = Math.max(declaredSkipped, optionalCount(root, 'skipped', rootContext) ?? 0);
    const rootOutcome = statusOutcome(root, rootContext);
    if (rootOutcome === 'failure') suiteStatusFailures = Math.max(suiteStatusFailures, 1);
    if (rootOutcome === 'error') suiteStatusErrors = Math.max(suiteStatusErrors, 1);
    if (rootOutcome === 'skipped') suiteStatusSkipped = Math.max(suiteStatusSkipped, 1);
  }

  let observedFailures = 0;
  let observedErrors = 0;
  let observedSkipped = 0;
  let observedPasses = 0;
  for (const [index, testcase] of testcases.entries()) {
    const label = attribute(testcase, 'name') || `#${index + 1}`;
    const outcome = testcaseOutcome(testcase, `JUnit testcase ${JSON.stringify(label)}`);
    if (outcome === 'failure') observedFailures += 1;
    if (outcome === 'error') observedErrors += 1;
    if (outcome === 'skipped') observedSkipped += 1;
    if (outcome === 'pass') observedPasses += 1;
  }

  const failures = Math.max(observedFailures, declaredFailures, suiteStatusFailures);
  const errors = Math.max(observedErrors, declaredErrors, suiteStatusErrors);
  const skipped = Math.max(observedSkipped, declaredSkipped, suiteStatusSkipped);
  const failed = failures + errors;
  const passed = Math.max(0, total - failed - skipped);
  const counts = { total, passed, failed, errors, skipped };
  const identityError = targetIdentityError(testcases, options);
  return { counts, identityError, observedPasses };
}

/**
 * Parse and verify a Maestro JUnit XML report without third-party XML packages.
 * The verdict is fail-closed for malformed XML, inconsistent suite counts,
 * failure/error/skip signals, missing genuine passes, and target-file mismatch.
 */
export function verifyMaestroJUnitReport(xml, options = {}) {
  if (typeof xml !== 'string' || !xml.trim()) {
    return reject('JUnit report was empty or missing.');
  }

  let root;
  try {
    root = parseXmlDocument(xml);
  } catch (error) {
    if (!(error instanceof XmlSyntaxError)) throw error;
    return reject(`JUnit report was malformed: ${error.message}`);
  }

  let analysis;
  try {
    analysis = analyzeJUnit(root, options ?? {});
  } catch (error) {
    if (!(error instanceof JUnitStructureError)) throw error;
    return reject(`JUnit report was invalid: ${error.message}`);
  }

  const { counts, identityError, observedPasses } = analysis;
  if (counts.total === 0) return reject('JUnit report contained zero test cases.', counts);
  if (identityError) return reject(identityError, counts);
  if (counts.failed > 0 || counts.skipped > 0) {
    const failures = counts.failed - counts.errors;
    return reject(
      `JUnit report had ${failures} failed, ${counts.errors} error, and ${counts.skipped} skipped case(s).`,
      counts
    );
  }
  if (observedPasses < 1 || counts.passed < 1) {
    return reject('JUnit report had no passing test case.', counts);
  }
  return {
    ok: true,
    reason: `${counts.passed} passing case(s), 0 failed, 0 errors, 0 skipped.`,
    ...counts
  };
}
