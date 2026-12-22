// Proof that the list's check reads an entry's "node" block, the versions
// published as an npm package that runs as a Node process, and "holdsKey".
// Offline: it writes entries into a scratch folder and runs the check on them.
// No npm, no network, no listen-fire program.
//
//   node --test test/node-entry.test.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'lf-list-node-entry-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const PATH = 'list/ocr=@acme/scan.json';
const CHECKSUM = `sha256:${'a'.repeat(64)}`;
const INTEGRITY = `sha512-${Buffer.alloc(64, 7).toString('base64')}`;
const OTHER_INTEGRITY = `sha512-${Buffer.alloc(64, 8).toString('base64')}`;
const COMMIT = 'c'.repeat(40);
const KEY = 'It takes a service account private key as a setting and signs with it itself.';
const facts = (extra = {}) => ({
  integrity: INTEGRITY,
  engines: '>=24.20.0 <25',
  packages: 30,
  installedBytes: 49148575,
  installScripts: ['protobufjs@7.6.1'],
  source: 'https://github.com/acme/scan',
  revision: COMMIT,
  ...extra,
});
const nodeBlock = (versions = { '0.13.0': facts() }, extra = {}) => ({ package: '@acme/scan', start: 'lf-external.yaml', versions, ...extra });
// The entry as the check wants it written: the fields in order, two spaces of indent.
function entryText(fields) {
  const base = { name: '@acme/scan', role: 'ocr', hosts: ['api.acme.example'], source: 'https://github.com/acme/scan', node: nodeBlock() };
  const merged = { ...base, ...fields };
  for (const [key, value] of Object.entries(merged)) if (value === undefined) delete merged[key];
  const order = ['name', 'role', 'address', 'hosts', 'reachesAnyHost', 'holdsKey', 'source', 'versions', 'node'];
  const known = order.filter((key) => key in merged);
  const rest = Object.keys(merged).filter((key) => !order.includes(key));
  return `${JSON.stringify(Object.fromEntries([...known, ...rest].map((key) => [key, merged[key]])), null, 2)}\n`;
}
let folderCount = 0;
function check(text, { was, history, path = PATH, byMaintainer = false } = {}) {
  folderCount += 1;
  const folder = join(scratch, `check-${folderCount}`);
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
  const extra = [];
  if (was !== undefined) {
    writeFileSync(join(folder, 'was.json'), was);
    extra.push('--was', join(folder, 'was.json'));
  }
  if (history !== undefined) {
    writeFileSync(join(folder, 'history.json'), JSON.stringify(history));
    extra.push('--history', join(folder, 'history.json'));
  }
  if (byMaintainer) extra.push('--by-maintainer');
  try {
    const out = execFileSync('node', [join(root, 'scripts/check-entry.mjs'), folder, path, ...extra], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
    return { ok: true, out: JSON.parse(out.toString()), err: '' };
  } catch (error) {
    return { ok: false, out: null, err: error.stderr.toString() };
  }
}
function refused(text, expected, options) {
  const result = check(text, options);
  assert.equal(result.ok, false, `expected a refusal; it passed: ${JSON.stringify(result.out)}`);
  assert.ok(result.err.includes(expected), `expected the message to hold ${JSON.stringify(expected)}; got:\n${result.err}`);
}

test('a Node entry with no address and no component versions passes, and its versions go to the Node job, never to listen-fire add', () => {
  const result = check(entryText({ holdsKey: KEY }));
  assert.equal(result.ok, true, result.err);
  assert.deepEqual(result.out.prove, []);
  assert.deepEqual(result.out.added, ['0.13.0']);
  assert.deepEqual(result.out.node, { package: '@acme/scan', start: 'lf-external.yaml', prove: ['0.13.0'] });
  assert.match(result.out.review[0], /^ocr=@acme\/scan is new to the list\./);
  assert.ok(result.out.review.some((line) => line === `ocr=@acme/scan holds a key itself. It says: ${JSON.stringify(KEY)}. A reviewer reads where the source uses it.`), result.out.review.join('\n'));
  assert.ok(result.out.review.some((line) => line.startsWith('ocr=@acme/scan 0.13.0 is a Node module, the npm package @acme/scan@0.13.0: npm installs it and its packages, and listen-fire does not limit what it does.')), result.out.review.join('\n'));
});

test('an entry with both blocks passes; the component versions go to listen-fire add, the Node versions to the Node job', () => {
  const result = check(entryText({ address: 'ghcr.io/acme/scan', versions: { '0.12.0': CHECKSUM } }));
  assert.equal(result.ok, true, result.err);
  assert.deepEqual(result.out.prove, ['ocr=@acme/scan@0.12.0']);
  assert.deepEqual(result.out.node.prove, ['0.13.0']);
  assert.deepEqual(result.out.added, ['0.13.0', '0.12.0']);
});

test('a version in both blocks fails', () => {
  refused(entryText({ address: 'ghcr.io/acme/scan', versions: { '0.13.0': CHECKSUM } }), 'Expected each version in one block; found 0.13.0 both in "versions", as a WebAssembly component, and in "node.versions", as a Node module.');
});

test('an address without component versions, or component versions without an address, fails', () => {
  refused(entryText({ address: 'ghcr.io/acme/scan' }), 'Expected "address" and "versions" together, or neither for a module published only as a Node module; found "address" alone.');
  refused(entryText({ versions: { '0.12.0': CHECKSUM } }), 'Expected "address" and "versions" together, or neither for a module published only as a Node module; found "versions" alone.');
});

test('an entry that says component and names an npm package fails: an npm integrity as a component checksum, a component checksum as an integrity', () => {
  refused(entryText({ address: 'ghcr.io/acme/scan', versions: { '0.12.0': INTEGRITY } }), 'Expected the checksum of "0.12.0" to be "sha256:" and 64 lower case hex digits');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ integrity: CHECKSUM }) }) }), 'Expected the integrity of Node version "0.13.0" to be "sha512-" and the base64 of a 64 byte checksum, as npm writes it');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ integrity: `sha1-${Buffer.alloc(20, 1).toString('base64')}` }) }) }), 'as npm writes it');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ integrity: INTEGRITY.replace(/=+$/, '') }) }) }), 'as npm writes it');
});

test('each fact of a Node version is required and of its own form', () => {
  for (const field of ['integrity', 'engines', 'packages', 'installedBytes', 'installScripts', 'source', 'revision']) {
    const without = facts();
    delete without[field];
    refused(entryText({ node: nodeBlock({ '0.13.0': without }) }), `Expected Node version "0.13.0" to hold the facts integrity, engines, packages, installedBytes, installScripts, source, revision; found no "${field}".`);
  }
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ size: 1 }) }) }), 'found "size" too.');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ engines: '24' }) }) }), 'Expected the engines of Node version "0.13.0" to be a Node version range such as ">=24.20.0 <25", each comparator with its operator');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ packages: 0 }) }) }), 'Expected "packages" of Node version "0.13.0" to be a whole number of at least 1');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ installedBytes: 1.5 }) }) }), 'Expected "installedBytes" of Node version "0.13.0" to be a whole number: the bytes the check\'s install put on the disk on the check\'s machine (Linux, x64); another system\'s optional packages can make an install larger or smaller');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ installScripts: ['protobufjs'] }) }) }), 'Expected "installScripts" of Node version "0.13.0" to be a list of npm packages, each written name@version, sorted, each once');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ installScripts: ['b@1.0.0', 'a@1.0.0'] }) }) }), 'sorted, each once');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ installScripts: ['a@1.0.0', 'a@1.0.0'] }) }) }), 'the set of those counted entries whose shrinkwrap entry declares install scripts (hasInstallScript), each written name@version (one that sits at two places is written once), sorted');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ packages: 0 }) }) }), "the number of entries under `packages` of the module's own npm-shrinkwrap.json: the root, which is the module itself, and every other entry not marked `dev: true`; an optional package counts, whether or not npm places it on a person's machine");
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ source: 'http://github.com/acme/scan' }) }) }), 'Expected the source of Node version "0.13.0" to be an https:// link');
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ revision: 'c'.repeat(7) }) }) }), 'Expected the revision of Node version "0.13.0" to be the whole commit its provenance names: 40 or 64 lower case hex digits');
  refused(entryText({ node: nodeBlock({ '1.0.0+build': facts() }) }), 'Expected each key of "node.versions" to be a version such as "0.1.0"');
});

test('the node block names an npm package and an install entry that is a file inside it, and no other field', () => {
  for (const bad of ['Acme', '-g', '@acme', '../x', 'x@1.0.0', '@a/b/c']) refused(entryText({ node: nodeBlock(undefined, { package: bad }) }), 'Expected "node.package" to be an npm package name');
  for (const bad of ['../lf-external.yaml', 'x/lf-external.yaml', '.yaml', 'lf-external.yml']) refused(entryText({ node: nodeBlock(undefined, { start: bad }) }), 'Expected "node.start" to be the name of a file directly inside the package, ending in .yaml');
  refused(entryText({ node: nodeBlock(undefined, { bin: 'x' }) }), 'Expected only the fields package, start, versions in "node"; found "bin" too.');
  refused(entryText({ node: nodeBlock({}) }), 'Expected "node.versions" to list at least one version; found none.');
});

test('holdsKey is a sentence, as reachesAnyHost is', () => {
  for (const value of [true, '', '   ', 'x'.repeat(301)]) refused(entryText({ holdsKey: value }), 'Expected "holdsKey" to be a sentence of 1 to 300 characters that says what signing key the module holds itself, or left out');
});

test('a sentence is blank as listen-fire reads it: white space, U+0085 and U+FEFF throughout', () => {
  for (const blank of ['\u0085', '\uFEFF', ' \u0085\uFEFF\t\u00a0']) {
    refused(entryText({ holdsKey: blank }), 'Expected "holdsKey" to be a sentence');
    refused(entryText({ reachesAnyHost: blank }), 'Expected "reachesAnyHost" to be a sentence');
  }
  assert.equal(check(entryText({ holdsKey: `\u0085${KEY}` })).ok, true);
});

test('the length limits on a name and a version belong to the Node block: a component entry that was accepted stays accepted', () => {
  const long = `@acme/${'s'.repeat(209)}`;
  const version = `0.1.0-${'a'.repeat(59)}`;
  const component = entryText({ name: long, role: undefined, address: 'ghcr.io/acme/scan', node: undefined, versions: { [version]: CHECKSUM } });
  const result = check(component, { path: `list/${long}.json` });
  assert.equal(result.ok, true, result.err);
});

test('a Node entry written another way fails, and is shown as it should be: the Node block last, its versions newest first', () => {
  const text = entryText({ node: nodeBlock({ '0.12.0': facts(), '0.13.0': facts({ integrity: OTHER_INTEGRITY }) }) });
  const result = check(text);
  assert.equal(result.ok, false);
  assert.match(result.err, /the fields in the order name, role, hosts, source, node, and the newest version first/);
});

test('a listed Node version keeps every fact and stays; a pull request that changes or removes one fails, a maintainer\'s push reports it', () => {
  const was = entryText({});
  refused(entryText({ node: nodeBlock({ '0.13.0': facts({ packages: 31 }) }) }), 'ocr=@acme/scan 0.13.0 is listed at the base commit as a Node module with', { was });
  refused(entryText({ node: nodeBlock({ '0.14.0': facts() }) }), 'ocr=@acme/scan 0.13.0 is listed at the base commit as a Node module with', { was });
  const pushed = check(entryText({ node: nodeBlock({ '0.13.0': facts({ integrity: OTHER_INTEGRITY }) }) }), { was, byMaintainer: true });
  assert.equal(pushed.ok, true, pushed.err);
  assert.equal(pushed.out.maintainer.length, 1);
});

test('a new Node version of a listed entry goes to the Node job alone, with its review line', () => {
  const was = entryText({});
  const result = check(entryText({ node: nodeBlock({ '0.14.0': facts({ integrity: OTHER_INTEGRITY }), '0.13.0': facts() }) }), { was });
  assert.equal(result.ok, true, result.err);
  assert.deepEqual(result.out.added, ['0.14.0']);
  assert.deepEqual(result.out.node.prove, ['0.14.0']);
  assert.deepEqual(result.out.prove, []);
  assert.equal(result.out.review.length, 1);
  assert.match(result.out.review[0], /^ocr=@acme\/scan 0\.14\.0 is a Node module/);
});

test('a new npm package, install entry, host or holdsKey sentence sends every listed Node version to the Node job again', () => {
  const was = entryText({ node: nodeBlock({ '0.14.0': facts({ integrity: OTHER_INTEGRITY }), '0.13.0': facts() }) });
  for (const [change, line] of [
    [{ node: nodeBlock({ '0.14.0': facts({ integrity: OTHER_INTEGRITY }), '0.13.0': facts() }, { package: '@acme/scan-two' }) }, /npm package changes from "@acme\/scan" to "@acme\/scan-two"/],
    [{ node: nodeBlock({ '0.14.0': facts({ integrity: OTHER_INTEGRITY }), '0.13.0': facts() }, { start: 'lf-external.ocr.yaml' }) }, /install entry changes from "lf-external\.yaml" to "lf-external\.ocr\.yaml"/],
    [{ hosts: ['api.acme.example', 'files.acme.example'], node: nodeBlock({ '0.14.0': facts({ integrity: OTHER_INTEGRITY }), '0.13.0': facts() }) }, /hosts change/],
    [{ holdsKey: KEY, node: nodeBlock({ '0.14.0': facts({ integrity: OTHER_INTEGRITY }), '0.13.0': facts() }) }, /now says it holds a key itself/],
  ]) {
    const result = check(entryText(change), { was });
    assert.equal(result.ok, true, result.err);
    assert.deepEqual(result.out.node.prove, ['0.14.0', '0.13.0']);
    assert.ok(result.out.review.some((text) => line.test(text)), result.out.review.join('\n'));
  }
});

test('a Node version a maintainer removed cannot come back', () => {
  const history = { deletedBy: null, removed: { '0.12.0': { checksum: INTEGRITY, removedBy: 'd'.repeat(40) } } };
  const was = entryText({});
  refused(entryText({ node: nodeBlock({ '0.13.0': facts(), '0.12.0': facts() }) }), `ocr=@acme/scan 0.12.0 was listed before with ${INTEGRITY}, commit ${'d'.repeat(40)} removed it`, { was, history });
});

test('read-change remembers a removed Node version by its integrity', () => {
  const repo = join(scratch, 'history-repo');
  mkdirSync(join(repo, 'list/ocr=@acme'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q');
  writeFileSync(join(repo, PATH), entryText({ node: nodeBlock({ '0.13.0': facts(), '0.12.0': facts({ integrity: OTHER_INTEGRITY }) }) }));
  git('add', '-A');
  git('commit', '-qm', 'two');
  writeFileSync(join(repo, PATH), entryText({}));
  git('commit', '-qam', 'remove 0.12.0');
  const removedBy = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, PATH), entryText({ node: nodeBlock({ '0.13.0': facts(), '0.12.0': facts({ integrity: OTHER_INTEGRITY }) }) }));
  git('commit', '-qam', 'back');
  const head = git('rev-parse', 'HEAD');
  const out = join(scratch, 'history-out');
  const plan = JSON.parse(execFileSync('node', [join(root, 'scripts/read-change.mjs'), '--repo', repo, '--before', removedBy, '--after', head, '--out', out]).toString());
  const history = JSON.parse(readFileSync(plan.entries[0].history, 'utf8'));
  assert.deepEqual(history.removed, { '0.12.0': { checksum: OTHER_INTEGRITY, removedBy } });
});

// A stand in for the listen-fire program: it makes a project, and records each add it is asked for.
function fakeProgram(folder) {
  const program = join(folder, 'listen-fire');
  writeFileSync(program, `#!/bin/sh\nif [ "$1" = init ]; then mkdir -p "$2"; exit 0; fi\necho "$@" >>"${join(folder, 'adds.log')}"\nexit 0\n`);
  chmodSync(program, 0o755);
  return program;
}

test('check-pull-request gives the Node versions to the Node job through the step output, and asks listen-fire add for none of them', () => {
  const repo = join(scratch, 'pr-repo');
  mkdirSync(join(repo, 'list/ocr=@acme'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q');
  writeFileSync(join(repo, 'list/.gitkeep'), '');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  git('switch', '-qc', 'pr');
  writeFileSync(join(repo, PATH), entryText({ holdsKey: KEY }));
  git('add', '-A');
  git('commit', '-qm', 'list scan');
  const head = git('rev-parse', 'HEAD');
  git('switch', '-q', '-');
  assert.equal(git('rev-parse', 'HEAD'), base);
  const programFolder = mkdtempSync(join(scratch, 'program-'));
  const output = join(programFolder, 'output');
  const summary = join(programFolder, 'summary');
  const ran = spawnSync(join(root, 'scripts/check-pull-request.sh'), [repo, head], { encoding: 'utf8', timeout: 60000, env: { ...process.env, LF_PROGRAM: fakeProgram(programFolder), GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, GITHUB_ACTIONS: '' } });
  assert.equal(ran.status, 0, ran.stdout + ran.stderr);
  assert.equal(readFileSync(output, 'utf8'), `node=${JSON.stringify([{ path: PATH, version: '0.13.0' }])}\n`);
  assert.match(ran.stdout, /-- the job "node version checked" proves ocr=@acme\/scan 0\.13\.0/);
  assert.equal(readFileSync(summary, 'utf8').split('\n')[0], 'A maintainer reads every line below.');
  assert.throws(() => readFileSync(join(programFolder, 'adds.log')), /ENOENT/, 'listen-fire add was asked for nothing');
});
