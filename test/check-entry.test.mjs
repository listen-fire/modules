// Proof that the list's check knows the field "reachesAnyHost". Offline: it
// writes entries into a scratch folder and runs the check on them.
//
//   node --test test/check-entry.test.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'lf-list-any-host-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const PATH = 'list/@acme/files.json';
const CHECKSUM = `sha256:${'a'.repeat(64)}`;
const REASON = 'Acme answers a file download with a signed link on a host its documentation does not name.';
// The entry as the check wants it written: the fields in order, two spaces of indent.
function entryText(fields) {
  const base = { name: '@acme/files', address: 'ghcr.io/acme/files', hosts: ['api.acme.example'], source: 'https://github.com/acme/files', versions: { '0.1.0': CHECKSUM } };
  const merged = { ...base, ...fields };
  const order = ['name', 'role', 'address', 'hosts', 'reachesAnyHost', 'source', 'versions'];
  const known = order.filter((key) => key in merged);
  const rest = Object.keys(merged).filter((key) => !order.includes(key));
  return `${JSON.stringify(Object.fromEntries([...known, ...rest].map((key) => [key, merged[key]])), null, 2)}\n`;
}
let folderCount = 0;
function check(text, { was } = {}) {
  folderCount += 1;
  const folder = join(scratch, `check-${folderCount}`);
  mkdirSync(dirname(join(folder, PATH)), { recursive: true });
  writeFileSync(join(folder, PATH), text);
  const extra = [];
  if (was !== undefined) {
    writeFileSync(join(folder, 'was.json'), was);
    extra.push('--was', join(folder, 'was.json'));
  }
  try {
    const out = execFileSync('node', [join(root, 'scripts/check-entry.mjs'), folder, PATH, ...extra], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
    return { ok: true, out: JSON.parse(out.toString()), err: '' };
  } catch (error) {
    return { ok: false, out: null, err: error.stderr.toString() };
  }
}
function refused(text, expected) {
  const result = check(text);
  assert.equal(result.ok, false, `expected a refusal; it passed: ${JSON.stringify(result.out)}`);
  assert.ok(result.err.includes(expected), `expected the message to hold ${JSON.stringify(expected)}; got:\n${result.err}`);
}

test('an entry with a reason passes, and a new entry gets the review line with the reason', () => {
  const result = check(entryText({ reachesAnyHost: REASON }));
  assert.equal(result.ok, true, result.err);
  assert.equal(result.out.review.length, 2);
  assert.equal(
    result.out.review[1],
    `@acme/files may send requests to ANY host. It says why: "${REASON}". A reviewer confirms that the vendor documents no host for this, and reads where the source sends each request.`,
  );
});

test('an entry that names no host may still declare the field', () => {
  const result = check(entryText({ hosts: [], reachesAnyHost: REASON }));
  assert.equal(result.ok, true, result.err);
});

test('an entry without the field gets no any host line', () => {
  const result = check(entryText({}));
  assert.equal(result.ok, true, result.err);
  assert.equal(result.out.review.length, 1);
});

test('the text "false" as a string is a sentence, and the review line shows it', () => {
  const result = check(entryText({ reachesAnyHost: 'false' }));
  assert.equal(result.ok, true, result.err);
  assert.match(result.out.review[1], /It says why: "false"\./);
});

test('a value that is not a sentence is refused by name', () => {
  const expected = 'Expected "reachesAnyHost" to be a sentence of 1 to 300 characters that says why this module cannot name its hosts, or left out; found';
  for (const value of [false, true, null, '', '   ', 7, ['a'], { why: 'a' }, 'x'.repeat(301)]) {
    refused(entryText({ reachesAnyHost: value }), expected);
  }
});

test('a reason of 300 characters passes', () => {
  assert.equal(check(entryText({ reachesAnyHost: 'x'.repeat(300) })).ok, true);
});

test('a reason counts characters, not bytes', () => {
  assert.equal(check(entryText({ reachesAnyHost: 'é'.repeat(300) })).ok, true);
  assert.equal(check(entryText({ reachesAnyHost: 'é'.repeat(301) })).ok, false);
});

test('a misspelled field is refused as unknown, and names the right spelling', () => {
  for (const field of ['reachesAnyhost', 'reaches_any_host', 'ReachesAnyHost', 'reachesanyhost', 'reaches-any-host']) {
    refused(entryText({ [field]: REASON }), `found ${JSON.stringify(field)} too. The field that lets a module reach hosts it cannot name is spelled "reachesAnyHost".`);
  }
});

test('an unrelated unknown field is refused without the spelling hint', () => {
  const result = check(entryText({ reaches: ['api.acme.example'] }));
  assert.equal(result.ok, false);
  assert.ok(!result.err.includes('is spelled'), result.err);
});

test('the field written out of order is refused with the entry as it should be', () => {
  const text = JSON.stringify({ name: '@acme/files', reachesAnyHost: REASON, address: 'ghcr.io/acme/files', hosts: [], source: 'https://github.com/acme/files', versions: { '0.1.0': CHECKSUM } }, null, 2);
  refused(`${text}\n`, 'the fields in the order name, address, hosts, reachesAnyHost, source, versions');
});

test('a reason with an escape code and a line break prints as escapes, never raw', () => {
  const reason = 'a\u001b[31m red\nsecond line \u0007 ‮';
  const result = check(entryText({ reachesAnyHost: reason }));
  assert.equal(result.ok, true, result.err);
  const raw = JSON.stringify(result.out);
  for (const bad of ['\u001b', '\u0007', '‮', '\n']) assert.ok(!result.out.review[1].includes(bad));
  assert.ok(result.out.review[1].includes('\\u001b[31m red\\nsecond line \\u0007 \\u202e'), raw);
});

test('a refusal shows a bad value escaped too', () => {
  const result = check(entryText({ reachesAnyHost: '\u001b[31m'.repeat(61) }));
  assert.equal(result.ok, false);
  assert.ok(!result.err.includes('\u001b'));
});

test('adding the field to a listed entry prints a review line and proves every version', () => {
  const was = entryText({ versions: { '0.2.0': CHECKSUM, '0.1.0': CHECKSUM } });
  const result = check(entryText({ reachesAnyHost: REASON, versions: { '0.2.0': CHECKSUM, '0.1.0': CHECKSUM } }), { was });
  assert.equal(result.ok, true, result.err);
  assert.deepEqual(result.out.prove, ['@acme/files@0.2.0', '@acme/files@0.1.0']);
  assert.equal(result.out.review.length, 1);
  assert.match(result.out.review[0], /^@acme\/files now says it may send requests to ANY host\. It says why: "Acme answers/);
});

test('changing the reason prints a review line and proves every version', () => {
  const was = entryText({ reachesAnyHost: REASON });
  const result = check(entryText({ reachesAnyHost: 'Another reason.' }), { was });
  assert.equal(result.ok, true, result.err);
  assert.deepEqual(result.out.prove, ['@acme/files@0.1.0']);
  assert.match(result.out.review[0], /reason for sending requests to any host changes from ".*" to "Another reason\."/);
});

test('taking the field away prints a review line and proves every version', () => {
  const was = entryText({ reachesAnyHost: REASON });
  const result = check(entryText({}), { was });
  assert.equal(result.ok, true, result.err);
  assert.match(result.out.review[0], /^@acme\/files no longer says it may send requests to any host\./);
  assert.deepEqual(result.out.prove, ['@acme/files@0.1.0']);
});

test('leaving the field as it was prints no line about it', () => {
  const same = entryText({ reachesAnyHost: REASON });
  const result = check(same, { was: same });
  assert.equal(result.ok, true, result.err);
  assert.deepEqual(result.out.review, []);
});
