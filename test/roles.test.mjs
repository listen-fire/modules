// Proof that the list's scripts know the field "role". Offline: it reads files
// it writes into a scratch folder, runs git on a scratch repository, and
// serves on 127.0.0.1.
//
//   node --test test/roles.test.mjs
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { ROLES } from '../scripts/roles.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const scratch = mkdtempSync(join(tmpdir(), 'lf-list-roles-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const CHECKSUM = `sha256:${'a'.repeat(64)}`;
// The entry as the check wants it written: the fields in order, two spaces of indent.
function entryText(fields) {
  const base = { name: '@acme/postgres', address: 'ghcr.io/acme/postgres', hosts: [], source: 'https://github.com/acme/postgres', versions: { '0.1.0': CHECKSUM } };
  const merged = { ...base, ...fields };
  const order = ['name', 'role', 'address', 'hosts', 'source', 'versions'];
  const ordered = Object.fromEntries(order.filter((key) => key in merged).map((key) => [key, merged[key]]));
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
let folderCount = 0;
function check(path, text, extra = []) {
  folderCount += 1;
  const folder = join(scratch, `check-${folderCount}`);
  mkdirSync(dirname(join(folder, path)), { recursive: true });
  writeFileSync(join(folder, path), text);
  try {
    const out = execFileSync('node', [join(root, 'scripts/check-entry.mjs'), folder, path, ...extra], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 });
    return { ok: true, out: JSON.parse(out.toString()), err: '' };
  } catch (error) {
    return { ok: false, out: null, err: error.stderr.toString() };
  }
}
function refused(path, text, expected) {
  const result = check(path, text);
  assert.equal(result.ok, false, `expected a refusal; it passed: ${JSON.stringify(result.out)}`);
  assert.ok(result.err.includes(expected), `expected the message to hold ${JSON.stringify(expected)}; got:\n${result.err}`);
}

test('a role entry at its role path passes, and is proved by its written name', () => {
  const result = check('list/limiter=@acme/postgres.json', entryText({ role: 'limiter' }));
  assert.deepEqual(result.out, {
    name: 'limiter=@acme/postgres',
    role: 'limiter',
    prove: ['limiter=@acme/postgres@0.1.0'],
    added: ['0.1.0'],
    review: [result.out.review[0]],
    maintainer: [],
  });
  assert.match(result.out.review[0], /^limiter=@acme\/postgres is new to the list\./);
});

test('every one of the ten roles passes at its own path', () => {
  assert.equal(ROLES.length, 10);
  for (const role of ROLES) assert.ok(check(`list/${role}=@acme/postgres.json`, entryText({ role })).ok, role);
});

test('a plain entry passes exactly as before', () => {
  const result = check('list/@acme/postgres.json', entryText({}));
  assert.deepEqual(result.out, {
    name: '@acme/postgres',
    role: null,
    prove: ['@acme/postgres@0.1.0'],
    added: ['0.1.0'],
    review: [result.out.review[0]],
    maintainer: [],
  });
  assert.match(result.out.review[0], /^@acme\/postgres is new to the list\./);
});

test('a role that is not one of the ten is refused', () => {
  refused('list/vision=@acme/postgres.json', entryText({ role: 'vision' }), 'Expected "role" to be one of models, judge, store, files, limiter, browser, wake, ocr, secrets, movements, or left out for an adapter or a plugin; found "vision".');
});

test('a role that is not text is refused', () => {
  refused('list/@acme/postgres.json', entryText({ role: 3 }), 'Expected "role" to be one of');
});

test('a name that holds a role is refused, and says where the role goes', () => {
  refused('list/limiter=@acme/postgres.json', entryText({ name: 'limiter=@acme/postgres', role: 'limiter' }), 'Expected "name" to be the plain name, with no role in it; found "limiter=@acme/postgres". Write "name": "@acme/postgres" and "role": "limiter".');
});

test('a role entry at a plain path is refused', () => {
  refused('list/@acme/postgres.json', entryText({ role: 'limiter' }), 'Expected the entry for limiter=@acme/postgres at list/limiter=@acme/postgres.json, because it has "role": "limiter"; found it at list/@acme/postgres.json.');
});

test('a plain entry at a role path is refused', () => {
  refused('list/limiter=@acme/postgres.json', entryText({}), 'Expected the entry for @acme/postgres at list/@acme/postgres.json, because it has no "role"; found it at list/limiter=@acme/postgres.json.');
});

test('a role entry under another role path is refused', () => {
  refused('list/store=@acme/postgres.json', entryText({ role: 'limiter' }), 'Expected the entry for limiter=@acme/postgres at list/limiter=@acme/postgres.json; found it here.');
});

test('a name under @builtin is refused, with or without a role', () => {
  const message = 'Expected "name" outside the scope @builtin, which is kept for the parts built into listen-fire; found "@builtin/sqlite".';
  refused('list/@builtin/sqlite.json', entryText({ name: '@builtin/sqlite' }), message);
  refused('list/store=@builtin/sqlite.json', entryText({ name: '@builtin/sqlite', role: 'store' }), message);
});

test('a scope that only starts with builtin is an ordinary name', () => {
  assert.ok(check('list/store=@builtinx/y.json', entryText({ name: '@builtinx/y', role: 'store' })).ok);
});

test('a role written after the address is another way to write the file, and is refused with the right order', () => {
  const text = JSON.stringify({ name: '@acme/postgres', address: 'ghcr.io/acme/postgres', role: 'limiter', hosts: [], source: 'https://github.com/acme/postgres', versions: { '0.1.0': CHECKSUM } }, null, 2) + '\n';
  refused('list/limiter=@acme/postgres.json', text, 'the fields in the order name, role, address, hosts, source, versions');
});

test('a changed entry keeps its role: dropping or changing it is refused against the base commit', () => {
  const path = 'list/limiter=@acme/postgres.json';
  const base = join(scratch, 'base.json');
  writeFileSync(base, entryText({ role: 'limiter' }));
  const dropped = check('list/@acme/postgres.json', entryText({}), ['--was', base]);
  assert.equal(dropped.ok, false);
  assert.ok(dropped.err.includes('Expected "role" to stay "limiter", as it is at the base commit; found none.'), dropped.err);
  const same = check(path, entryText({ role: 'limiter', versions: { '0.2.0': CHECKSUM, '0.1.0': CHECKSUM } }), ['--was', base]);
  assert.deepEqual(same.out.prove, ['limiter=@acme/postgres@0.2.0']);
});

function git(repo, ...args) {
  return execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).toString().trim();
}

test('read-change reads a role path as an entry, and refuses an unknown role path', () => {
  const repo = join(scratch, 'repo');
  mkdirSync(join(repo, 'list/limiter=@acme'), { recursive: true });
  execFileSync('git', ['init', '-q', repo], { timeout: 20000 });
  writeFileSync(join(repo, 'list/.gitkeep'), '');
  git(repo, 'add', 'list/.gitkeep');
  git(repo, 'commit', '-q', '-m', 'empty');
  const before = git(repo, 'rev-parse', 'HEAD');
  writeFileSync(join(repo, 'list/limiter=@acme/postgres.json'), entryText({ role: 'limiter' }));
  git(repo, 'add', 'list/limiter=@acme/postgres.json');
  git(repo, 'commit', '-q', '-m', 'role entry');
  const ok = JSON.parse(execFileSync('node', [join(root, 'scripts/read-change.mjs'), '--repo', repo, '--before', before, '--after', 'HEAD', '--out', join(scratch, 'out-ok')], { timeout: 20000 }).toString());
  assert.deepEqual(ok.refused, []);
  assert.deepEqual(ok.entries.map((entry) => entry.path), ['list/limiter=@acme/postgres.json']);

  mkdirSync(join(repo, 'list/vision=@acme'), { recursive: true });
  writeFileSync(join(repo, 'list/vision=@acme/postgres.json'), entryText({ role: 'limiter' }));
  git(repo, 'add', 'list/vision=@acme/postgres.json');
  git(repo, 'commit', '-q', '-m', 'unknown role');
  const bad = JSON.parse(execFileSync('node', [join(root, 'scripts/read-change.mjs'), '--repo', repo, '--before', 'HEAD~1', '--after', 'HEAD', '--out', join(scratch, 'out-bad')], { timeout: 20000 }).toString());
  assert.equal(bad.refused.length, 1);
  assert.match(bad.refused[0], /"list\/vision=@acme\/postgres\.json": expected only entries under list\/, each at list\/@<scope>\/<name>\.json, or at list\/<role>=@<scope>\/<name>\.json/);
});

test('serve-list serves a role entry at the path the program asks for, and a plain entry as before', async () => {
  const checkout = join(scratch, 'served');
  mkdirSync(join(checkout, 'list/limiter=@acme'), { recursive: true });
  mkdirSync(join(checkout, 'list/@acme'), { recursive: true });
  writeFileSync(join(checkout, 'list/limiter=@acme/postgres.json'), entryText({ role: 'limiter' }));
  writeFileSync(join(checkout, 'list/@acme/postgres.json'), entryText({}));
  const server = spawn('node', [join(root, 'scripts/serve-list.mjs'), checkout], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('serve-list.mjs did not listen in 10 seconds')), 10000);
      server.stdout.once('data', (chunk) => { clearTimeout(timer); resolve(chunk.toString().trim().replace(/^listening /, '')); });
    });
    const ask = async (path) => { const answer = await fetch(`${base}${path}`); return [answer.status, await answer.text()]; };
    const [roleStatus, roleBody] = await ask('/limiter=@acme/postgres.json');
    assert.equal(roleStatus, 200);
    assert.equal(JSON.parse(roleBody).role, 'limiter');
    assert.equal((await ask('/limiter%3D%40acme/postgres.json'))[0], 200);
    assert.equal((await ask('/@acme/postgres.json'))[0], 200);
    assert.equal((await ask('/store=@acme/postgres.json'))[0], 404);
  } finally {
    server.kill('SIGTERM');
  }
});
