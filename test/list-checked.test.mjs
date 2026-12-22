// Proof of the job "list checked", the one a branch rule requires (scripts/list-checked.sh): it works out which
// Node versions a change sends from the git objects itself, never from another job's output, and fails unless
// the Node job passed whenever that list is not empty. Also the bounds that keep the Node jobs' list small: at
// most 20 Node versions in one change, and a name and a version of bounded length. Offline: a scratch git
// repository; no npm, no network, no listen-fire program.
//
//   node --test test/list-checked.test.mjs
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'lf-list-checked-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const PATH = 'list/ocr=@acme/scan.json';
const COMMIT = 'c'.repeat(40);
const integrity = (n) => `sha512-${Buffer.alloc(64, n).toString('base64')}`;
const facts = (n) => ({ integrity: integrity(n), engines: '>=24.20.0 <25', packages: 30, installedBytes: 49148575, installScripts: [], source: 'https://github.com/acme/scan', revision: COMMIT });
// Versions 0.1.0 … 0.<count>.0, newest first, as the check wants them written.
const nodeEntry = (count, { name = '@acme/scan', path = PATH } = {}) => ({
  path,
  text: `${JSON.stringify(
    {
      name,
      role: 'ocr',
      hosts: ['api.acme.example'],
      source: 'https://github.com/acme/scan',
      node: { package: '@acme/scan', start: 'lf-external.yaml', versions: Object.fromEntries(Array.from({ length: count }, (_, i) => [`0.${count - i}.0`, facts(count - i)])) },
    },
    null,
    2,
  )}\n`,
});
const componentEntry = {
  path: 'list/@acme/weather.json',
  text: `${JSON.stringify({ name: '@acme/weather', address: 'ghcr.io/acme/weather', hosts: ['api.weather.example'], source: 'https://github.com/acme/weather', versions: { '0.1.0': `sha256:${'a'.repeat(64)}` } }, null, 2)}\n`,
};

let repos = 0;
// A base commit with an empty list, and a pull request's head commit that adds `entries`; the base stays checked out.
function pullRequest(entries) {
  repos += 1;
  const repo = join(scratch, `repo-${repos}`);
  mkdirSync(join(repo, 'list'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q');
  writeFileSync(join(repo, 'list/.gitkeep'), '');
  git('add', '-A');
  git('commit', '-qm', 'base');
  git('switch', '-qc', 'pr');
  for (const { path, text } of entries) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git('add', '-A');
  git('commit', '-qm', 'the change');
  const head = git('rev-parse', 'HEAD');
  git('switch', '-q', '-');
  return { repo, head };
}
const env = (extra) => ({ PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: scratch, GITHUB_ACTIONS: '', ...extra });
const listChecked = ({ repo, head }, results) => spawnSync(join(root, 'scripts/list-checked.sh'), [repo, head], { encoding: 'utf8', timeout: 60000, env: env(results) });

test('"list checked" fails when the change sends a Node version and the Node job was skipped, cancelled or absent, and passes when it passed', () => {
  const change = pullRequest([nodeEntry(1)]);
  for (const [NODE, passes] of [['success', true], ['skipped', false], ['cancelled', false], ['failure', false], ['', false]]) {
    const ran = listChecked(change, { ENTRIES: 'success', NODE });
    assert.equal(ran.status === 0, passes, `node ${JSON.stringify(NODE)}:\n${ran.stdout}${ran.stderr}`);
    assert.match(ran.stdout, /this change sends 1 Node versions to be proved/);
  }
  assert.match(listChecked(change, { ENTRIES: 'success', NODE: 'skipped' }).stdout, /== FAILED: the change sends 1 Node versions, and "node version checked" is skipped, not success/);
  assert.notEqual(listChecked(change, { ENTRIES: 'failure', NODE: 'success' }).status, 0);
});

test('"list checked" passes a change with no Node version when the Node job was skipped, and fails it when "entries checked" did not pass', () => {
  const change = pullRequest([componentEntry]);
  for (const [ENTRIES, NODE, passes] of [['success', 'skipped', true], ['success', 'success', true], ['success', 'cancelled', false], ['failure', 'skipped', false], ['cancelled', 'skipped', false]]) {
    const ran = listChecked(change, { ENTRIES, NODE });
    assert.equal(ran.status === 0, passes, `entries ${ENTRIES}, node ${NODE}:\n${ran.stdout}${ran.stderr}`);
    assert.match(ran.stdout, /this change sends 0 Node versions to be proved/);
  }
});

test('a change that sends more than 20 Node versions fails "entries checked" by name, and proves none of them', () => {
  const change = pullRequest([nodeEntry(21)]);
  const programFolder = mkdtempSync(join(scratch, 'program-'));
  const output = join(programFolder, 'output');
  const program = join(programFolder, 'listen-fire');
  writeFileSync(program, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const ran = spawnSync(join(root, 'scripts/check-pull-request.sh'), [change.repo, change.head], { encoding: 'utf8', timeout: 60000, env: env({ LF_PROGRAM: program, GITHUB_OUTPUT: output }) });
  assert.equal(ran.status, 1, ran.stdout + ran.stderr);
  assert.match(ran.stdout, /failed: This change asks for 21 Node versions to be proved, each in a job of its own\. Expected at most 20, so the check proves none of them\./);
  assert.equal(readFileSync(output, 'utf8'), 'node=[]\n');
  // Twenty pass.
  const twenty = pullRequest([nodeEntry(20)]);
  const ok = spawnSync(join(root, 'scripts/check-pull-request.sh'), ['--node-versions', join(programFolder, 'twenty.json'), twenty.repo, twenty.head], { encoding: 'utf8', timeout: 60000, env: env({}) });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(JSON.parse(readFileSync(join(programFolder, 'twenty.json'), 'utf8')).length, 20);
  // And "list checked" fails on the 21 too, whatever the Node job did.
  assert.notEqual(listChecked(change, { ENTRIES: 'success', NODE: 'success' }).status, 0);
});

test('a name longer than 214 characters, or a version longer than 64, is refused', () => {
  const long = `@acme/${'s'.repeat(209)}`;
  const named = nodeEntry(1, { name: long, path: `list/ocr=${long}.json` });
  const folder = join(scratch, 'long');
  mkdirSync(dirname(join(folder, named.path)), { recursive: true });
  writeFileSync(join(folder, named.path), named.text);
  const ran = spawnSync('node', [join(root, 'scripts/check-entry.mjs'), folder, named.path], { encoding: 'utf8', timeout: 20000 });
  assert.equal(ran.status, 1);
  assert.match(ran.stderr, /Expected "name" to be at most 214 characters, as npm's names are; found 215\./);
  const version = `0.1.0-${'a'.repeat(59)}`;
  const versioned = nodeEntry(1);
  versioned.text = versioned.text.replace('"0.1.0"', JSON.stringify(version));
  const other = join(scratch, 'long-version');
  mkdirSync(dirname(join(other, PATH)), { recursive: true });
  writeFileSync(join(other, PATH), versioned.text);
  const refused = spawnSync('node', [join(root, 'scripts/check-entry.mjs'), other, PATH], { encoding: 'utf8', timeout: 20000 });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /of at most 64 characters/);
});
