import assert from 'node:assert/strict';
import { test } from 'node:test';

import { verifyMaestroJUnitReport } from '../lib/strict-junit.mjs';

function verdict(xml, options) {
  return verifyMaestroJUnitReport(xml, options);
}

test('strict JUnit parser rejects empty and malformed XML', () => {
  const malformedReports = [
    '',
    '<testsuites><testsuite></testsuites>',
    '<testsuites><testsuite><testcase name="case"></testsuite></testcase></testsuites>',
    '<testsuites><testsuite tests=\"1\"><testcase name></testcase></testsuite></testsuites>',
    '<testsuites></testsuites><testsuite/>',
    '<testsuites><testsuite><testcase name="case">&unknown;</testcase></testsuite></testsuites>',
    '<?xml?><testsuite tests="1"><testcase name="case"/></testsuite>',
    ' \n<?xml version="1.0"?><testsuite tests="1"><testcase name="case"/></testsuite>'
  ];

  for (const xml of malformedReports) {
    const result = verdict(xml);
    assert.equal(result.ok, false, xml);
    assert.equal(result.total, 0, xml);
    assert.match(result.reason, /empty|malformed/i, xml);
  }
});

test('strict JUnit verdict honors suite counters and suite status', () => {
  const report = (attributes) => `
    <testsuites>
      <testsuite tests="1" ${attributes}>
        <testcase name="booking" status="SUCCESS"/>
      </testsuite>
    </testsuites>`;

  for (const attributes of [
    'failures="1" errors="0" skipped="0"',
    'failures="0" errors="1" skipped="0"',
    'failures="0" errors="0" skipped="1"',
    'failures="0" errors="0" skipped="0" status="FAILURE"',
    'failures="0" errors="0" skipped="0" status="ERROR"',
    'failures="0" errors="0" skipped="0" status="SKIPPED"'
  ]) {
    const result = verdict(report(attributes));
    assert.equal(result.ok, false, attributes);
  }
});

test('strict JUnit verdict honors testcase nodes and status attributes', () => {
  const reports = [
    '<testsuite tests="1"><testcase name="booking"><failure>assertion</failure></testcase></testsuite>',
    '<testsuite tests="1"><testcase name="booking"><error>runner</error></testcase></testsuite>',
    '<testsuite tests="1"><testcase name="booking"><skipped/></testcase></testsuite>',
    '<testsuite tests="1"><testcase name="booking" status="FAILURE"/></testsuite>',
    '<testsuite tests="1"><testcase name="booking" status="ERROR"/></testsuite>',
    '<testsuite tests="1"><testcase name="booking" status="SKIPPED"/></testsuite>'
  ];

  for (const xml of reports) {
    const result = verdict(xml);
    assert.equal(result.ok, false, xml);
    assert.equal(result.passed, 0, xml);
  }

  assert.equal(verdict(reports[0]).failed, 1);
  assert.equal(verdict(reports[1]).errors, 1);
  assert.equal(verdict(reports[2]).skipped, 1);
});

test('strict JUnit verdict requires at least one genuine testcase pass', () => {
  const noCases = verdict('<testsuites tests="1" failures="0"><testsuite tests="1" failures="0"/></testsuites>');
  assert.equal(noCases.ok, false);
  assert.equal(noCases.total, 0);
  assert.match(noCases.reason, /declared 1 test cases.*contained 0|zero test cases|no passing/i);

  const inconsistent = verdict('<testsuite tests="2" failures="0"><testcase name="only" status="SUCCESS"/></testsuite>');
  assert.equal(inconsistent.ok, false);
  assert.match(inconsistent.reason, /declared 2 test cases.*contained 1/i);
});

test('strict JUnit target name requires every testcase file identity to match', () => {
  const missingFile = verdict(
    '<testsuite tests="1"><testcase name="booking" status="SUCCESS"/></testsuite>',
    { targetName: 'pb-book-session.yaml' }
  );
  assert.equal(missingFile.ok, false);
  assert.match(missingFile.reason, /file identity/i);

  const wrongFile = verdict(
    '<testsuite tests="1"><testcase name="booking" file="flows/regression/other.yaml" status="SUCCESS"/></testsuite>',
    { targetName: 'pb-book-session.yaml' }
  );
  assert.equal(wrongFile.ok, false);
  assert.match(wrongFile.reason, /did not match/i);

  const mixedFiles = verdict(`
    <testsuite tests="2">
      <testcase name="booking-1" file="flows/regression/pb-book-session.yaml" status="SUCCESS"/>
      <testcase name="booking-2" file="flows/regression/other.yaml" status="SUCCESS"/>
    </testsuite>`, { targetName: 'pb-book-session.yaml' });
  assert.equal(mixedFiles.ok, false);
});

test('strict JUnit does not require testcase file identity without an expected target', () => {
  const result = verdict(
    '<testsuite tests="1" failures="0"><testcase name="booking" status="SUCCESS"/></testsuite>'
  );

  assert.equal(result.ok, true);
  assert.equal(result.passed, 1);
});

test('strict JUnit target path compares normalized testcase file paths', () => {
  const xml = `
    <testsuite tests="1" failures="0" errors="0" skipped="0">
      <testcase name="booking" file="flows\\regression\\pb-book-session.yaml" status="SUCCESS"/>
    </testsuite>`;

  assert.equal(verdict(xml, { targetPath: 'flows/regression/pb-book-session.yaml' }).ok, true);
  assert.equal(verdict(xml, { targetPath: 'flows/smoke/pb-book-session.yaml' }).ok, false);
});

test('strict JUnit accepts valid Maestro reports and reports exact counts', () => {
  const xml = `<?xml version='1.0' encoding='UTF-8'?>
    <testsuites tests="2" failures="0" errors="0" skipped="0">
      <!-- Maestro suite -->
      <testsuite name="Test Suite" tests="2" failures="0" errors="0" skipped="0" status="SUCCESS">
        <testcase id="one" name="one" file="flows/regression/pb-book-session.yaml" status="SUCCESS"/>
        <testcase id="two" name="two" file="flows/regression/pb-book-session.yaml">
          <properties><property name="tags" value="generated, regression"/></properties>
          <system-out><![CDATA[command output <without> XML parsing</without>]]></system-out>
        </testcase>
      </testsuite>
    </testsuites>`;

  assert.deepEqual(verdict(xml, { targetName: 'pb-book-session.yaml' }), {
    ok: true,
    reason: '2 passing case(s), 0 failed, 0 errors, 0 skipped.',
    total: 2,
    passed: 2,
    failed: 0,
    errors: 0,
    skipped: 0
  });
});
