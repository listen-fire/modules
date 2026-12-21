// Proof of the job "node version checked": scripts/check-node-version.mjs installs one Node version the way
// listen-fire add does and compares every fact of its entry with what it measured or read. Offline: every
// package is packed by this test and served by a registry the test starts on 127.0.0.1; npm runs with a
// scratch home, cache and user config, named explicitly; nothing reaches another host. Provenance cannot be
// fetched offline, so the registry serves a fixture of the npm registry's answer (test/fixtures), which is not
// signed: `npm audit signatures` is not run here (--no-signature-check, refused in GitHub Actions). Its signing
// certificate is a stand in this test builds, with the fields the check reads (test/node-provenance.test.mjs).
//
//   node --test test/node-version.test.mjs
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { certificate } from './fixtures/certificate.mjs';
import { packagesOnDisk } from '../scripts/install-like-listen-fire.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const scratchRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lf-list-node-version-')));
after(() => fs.rmSync(scratchRoot, { recursive: true, force: true }));
let count = 0;
const scratch = (name = 'dir') => {
  count += 1;
  const folder = path.join(scratchRoot, `${name}-${count}`);
  fs.mkdirSync(folder, { recursive: true });
  return folder;
};
// The probe runs npm with a scratch home and settings, never this machine user's own.
const probeHome = fs.mkdtempSync(path.join(scratchRoot, 'probe-'));
const NO_NPM = spawnSync('npm', ['--version'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: probeHome, npm_config_userconfig: path.join(probeHome, 'npmrc'), npm_config_globalconfig: path.join(probeHome, 'npmrc-global'), npm_config_cache: path.join(probeHome, 'cache') } }).status !== 0 && 'npm is not on PATH here, so this test cannot run npm';
const SHA512 = (bytes) => crypto.createHash('sha512').update(bytes).digest();
const SRI = (bytes) => `sha512-${SHA512(bytes).toString('base64')}`;
const REPOSITORY = 'https://github.com/acme/scan';
const COMMIT = 'c0ffee'.padEnd(40, '0');
const MARK = path.join(scratchRoot, 'an-install-script-ran');

// ---- a registry on this machine's loopback, of the packages a test packs ----

function put(folder, file, content) {
  fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
  fs.writeFileSync(path.join(folder, file), content);
}
function pack(manifest, extra = {}) {
  const folder = scratch('pkg');
  put(folder, 'package/package.json', typeof manifest === 'string' ? manifest : JSON.stringify(manifest, null, 2));
  put(folder, 'package/index.js', 'module.exports = 1;\n');
  for (const [file, content] of Object.entries(extra)) put(folder, `package/${file}`, content);
  const tarball = path.join(folder, 'package.tgz');
  // COPYFILE_DISABLE: macOS's tar would add ._ files for extended attributes, a second top folder npm never writes.
  execFileSync('tar', ['-czf', tarball, '-C', folder, 'package'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  return fs.readFileSync(tarball);
}
const statementTemplate = fs.readFileSync(path.join(root, 'test/fixtures/provenance-statement.json'), 'utf8');
const answerTemplate = fs.readFileSync(path.join(root, 'test/fixtures/provenance-answer.json'), 'utf8');
// The npm registry's answer for a version's attestations, from the fixture, with a statement for these bytes.
function provenanceAnswer({ name, version, bytes, repository = REPOSITORY, commit = COMMIT, signed = {} }) {
  const fill = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (_, key) => values[key]);
  const statement = fill(statementTemplate, { purl: `pkg:npm/${name.replace('@', '%40')}@${version}`, sha512: SHA512(bytes).toString('hex'), version, repository, commit });
  const publish = JSON.stringify({ _type: 'https://in-toto.io/Statement/v1', subject: [{ name: `pkg:npm/${name.replace('@', '%40')}@${version}`, digest: { sha512: SHA512(bytes).toString('hex') } }], predicateType: 'https://github.com/npm/attestation/tree/main/specs/publish/v0.1', predicate: { name, version, registry: 'https://registry.npmjs.org' } });
  const der = certificate({ repository, commit, ...signed });
  return answerTemplate.replace('"CERTIFICATE"', JSON.stringify(der.toString('base64'))).replace('"STATEMENT"', JSON.stringify(Buffer.from(statement).toString('base64'))).replace('"PUBLISH_STATEMENT"', JSON.stringify(Buffer.from(publish).toString('base64')));
}

async function loopbackRegistry() {
  const records = new Map();
  const files = new Map();
  const answers = new Map();
  const server = http.createServer((request, response) => {
    const asked = decodeURIComponent(request.url.split('?')[0]).replace(/^\//, '');
    const base = `http://127.0.0.1:${server.address().port}/`;
    if (files.has(asked)) {
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      return response.end(files.get(asked));
    }
    if (answers.has(asked)) {
      response.writeHead(200, { 'content-type': 'application/json' });
      return response.end(answers.get(asked));
    }
    const record = records.get(asked);
    if (record === undefined) {
      response.writeHead(404, { 'content-type': 'application/json' });
      return response.end('{"error":"not found"}');
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify(record).replaceAll('BASE/', base));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}/`;
  // Adds a version as the npm registry holds it: its record, its file, and, unless `provenance` is false, its attestations.
  const add = (manifest, { extra = {}, bytes, provenance = {}, record = {} } = {}) => {
    const file = `${manifest.name}/-/${manifest.name.split('/').pop()}-${manifest.version}.tgz`;
    const packed = bytes ?? pack(manifest, extra);
    files.set(file, packed);
    const entry = records.get(manifest.name) ?? { name: manifest.name, 'dist-tags': {}, versions: {} };
    const dist = { tarball: `BASE/${file}`, integrity: SRI(packed) };
    if (provenance !== false) {
      const at = `-/npm/v1/attestations/${manifest.name}@${manifest.version}`;
      answers.set(at, provenanceAnswer({ name: manifest.name, version: manifest.version, bytes: packed, ...provenance }));
      dist.attestations = { url: `BASE/${at.replace(manifest.name, encodeURIComponent(manifest.name))}`, provenance: { predicateType: 'https://slsa.dev/provenance/v1' } };
    }
    entry.versions[manifest.version] = { ...manifest, ...('npm-shrinkwrap.json' in extra ? { _hasShrinkwrap: true } : {}), dist, ...record };
    entry['dist-tags'].latest = manifest.version;
    records.set(manifest.name, entry);
    return { bytes: packed, integrity: SRI(packed), resolved: `${url}${file}` };
  };
  return { url, add, close: () => new Promise((resolve) => server.close(resolve)) };
}

// ---- the fixture module: @acme/scan, which depends on leaf, whose install script must never run ----

let registry;
let leaf;
before(async () => {
  if (NO_NPM) return;
  registry = await loopbackRegistry();
  const leafManifest = { name: 'leaf', version: '1.0.0', scripts: { postinstall: `node -e "require('fs').writeFileSync(${JSON.stringify(MARK)}, 'ran')"` } };
  leaf = registry.add(leafManifest, { provenance: false });
  // A newer leaf: an install by range would take it, the shrinkwrap pins 1.0.0.
  registry.add({ name: 'leaf', version: '1.1.0' }, { provenance: false });
});
after(async () => registry?.close());

const SCAN = { name: '@acme/scan', version: '1.0.0', main: 'index.js', engines: { node: '>=24.20.0 <25' }, dependencies: { leaf: '^1.0.0' }, lfNode: { reaches: ['api.acme.example'] } };
const shrinkwrapOf = (packages = {}) =>
  JSON.stringify({
    name: '@acme/scan',
    version: '1.0.0',
    lockfileVersion: 3,
    requires: true,
    packages: { '': { name: '@acme/scan', version: '1.0.0', dependencies: { leaf: '^1.0.0' } }, 'node_modules/leaf': { version: '1.0.0', resolved: leaf.resolved, integrity: leaf.integrity, hasInstallScript: true }, ...packages },
  });
const START = 'name: scan\nmodule: "@acme/scan"\n';
// Publishes a version of @acme/scan on the loopback registry and returns its entry and the entry's path.
function publish({ version = '1.0.0', manifest = {}, extra, provenance, bytes, facts = {}, entry = {} } = {}) {
  const published = { ...SCAN, version, ...manifest };
  const files = extra ?? { 'npm-shrinkwrap.json': shrinkwrapOf(), 'lf-external.yaml': START };
  const added = registry.add(published, { extra: files, provenance, bytes });
  const fields = {
    name: '@acme/scan',
    role: 'ocr',
    hosts: ['api.acme.example'],
    source: REPOSITORY,
    node: {
      package: published.name,
      start: 'lf-external.yaml',
      versions: { [version]: { integrity: added.integrity, engines: '>=24.20.0 <25', packages: 2, installedBytes: 1, installScripts: ['leaf@1.0.0'], source: REPOSITORY, revision: COMMIT, ...facts } },
    },
    ...entry,
  };
  // The fields in the order scripts/check-entry.mjs wants them written.
  const order = ['name', 'role', 'address', 'hosts', 'reachesAnyHost', 'holdsKey', 'source', 'versions', 'node'];
  const text = Object.fromEntries(order.filter((key) => key in fields).map((key) => [key, fields[key]]));
  const folder = scratch('entry');
  const file = path.join(folder, 'list/ocr=@acme/scan.json');
  put(folder, 'list/ocr=@acme/scan.json', `${JSON.stringify(text, null, 2)}\n`);
  return { file, folder, version, text, integrity: added.integrity };
}

// The summary's three parts, each the text of its fenced block; every line outside a fence is a heading, a blank line or the first sentence.
function summaryParts(markdown) {
  const parts = {};
  let heading;
  let fence;
  for (const line of markdown.split('\n')) {
    if (fence !== undefined) {
      if (new RegExp(`^\`{${fence},}\\s*$`).test(line)) fence = undefined;
      else parts[heading].push(line);
      continue;
    }
    const opens = /^(`{3,})text$/.exec(line);
    if (opens) {
      fence = opens[1].length;
      continue;
    }
    if (line.startsWith('### ')) {
      heading = line.slice(4);
      parts[heading] = [];
      continue;
    }
    assert.ok(line === '' || line === 'A maintainer reads every line below.', `a line outside every fenced block: ${JSON.stringify(line)}`);
  }
  assert.equal(fence, undefined, 'every fence is closed');
  const DECLARED = 'What the package itself declares (read from what npm unpacked; nothing checks these against what the module does)';
  assert.deepEqual(Object.keys(parts), ['What this check measured or compared', DECLARED, "What the entry's author states, and nothing checks"]);
  return { measured: parts['What this check measured or compared'].join('\n'), declared: parts[DECLARED].join('\n'), stated: parts["What the entry's author states, and nothing checks"].join('\n') };
}

// Every npm command the check runs names this registry; a test names only a registry on this machine's loopback.
const loopbackOnly = (url) => assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/$/, `a test names only a loopback registry; found ${url}`);
function testEnvironment(extra = {}) {
  const home = scratch('home');
  fs.writeFileSync(path.join(home, 'npmrc'), `registry=${registry.url}\n`);
  fs.writeFileSync(path.join(home, 'npmrc-global'), '');
  // Any request npm makes to a host but 127.0.0.1 goes to a proxy on a closed loopback port, and fails: npm audit signatures would
  // otherwise ask Sigstore's servers for their keys.
  const deadProxy = 'http://127.0.0.1:9';
  const env = { ...process.env, HOME: home, npm_config_userconfig: path.join(home, 'npmrc'), npm_config_globalconfig: path.join(home, 'npmrc-global'), npm_config_cache: path.join(home, 'cache'), HTTPS_PROXY: deadProxy, HTTP_PROXY: deadProxy, https_proxy: deadProxy, http_proxy: deadProxy, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1', GITHUB_ACTIONS: '', ...extra };
  for (const key of Object.keys(env)) if (/token|auth|password/i.test(key) || key === 'GITHUB_STEP_SUMMARY') delete env[key];
  return env;
}
const runAsync = (command, args, options) =>
  new Promise((resolve) => {
    const child = spawn(command, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill('SIGTERM'), 120000);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, all: stdout + stderr });
    });
  });
function checkVersion({ file, version }, { url = registry.url, flags = ['--no-signature-check'], env = {} } = {}) {
  loopbackOnly(url);
  return runAsync(process.execPath, [path.join(root, 'scripts/check-node-version.mjs'), file, version, '--registry', url, ...flags], { cwd: scratch('cwd'), env: testEnvironment(env) });
}
// The bytes the check measured, from its refusal of a made up figure: the line an author copies.
const measuredBytes = (ran) => Number(/installedBytes is 1, and the check's install put (\d+) bytes on the disk/.exec(ran.all)?.[1]);
async function trueEntry(options = {}) {
  const published = publish(options);
  const first = await checkVersion(published);
  const bytes = measuredBytes(first);
  assert.ok(bytes > 0, first.all);
  const text = structuredClone(published.text);
  text.node.versions[published.version].installedBytes = bytes;
  fs.writeFileSync(published.file, `${JSON.stringify(text, null, 2)}\n`);
  return { ...published, text, bytes };
}
function rewrite(published, change) {
  const text = structuredClone(published.text);
  change(text.node.versions[published.version], text);
  fs.writeFileSync(published.file, `${JSON.stringify(text, null, 2)}\n`);
  return published;
}

test('a Node version whose every fact is true passes, through the job\'s own script, its facts go to the summary, and no install script ran', { skip: NO_NPM }, async () => {
  const published = await trueEntry();
  // The job's script reads the entry from a commit, through git, as the workflow gives it.
  const repo = scratch('repo');
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q');
  put(repo, 'list/ocr=@acme/scan.json', fs.readFileSync(published.file));
  git('add', '-A');
  git('commit', '-qm', 'scan');
  const summary = path.join(scratch('summary'), 'summary.md');
  const ran = await runAsync(path.join(root, 'scripts/check-node-version.sh'), ['--registry', registry.url, '--no-signature-check', repo, git('rev-parse', 'HEAD'), 'list/ocr=@acme/scan.json', '1.0.0'], { cwd: repo, env: { ...testEnvironment(), GITHUB_STEP_SUMMARY: summary } });
  assert.equal(ran.status, 0, ran.all);
  assert.match(ran.all, /== ocr=@acme\/scan 1\.0\.0: every fact the check can measure is what it measured or read; the entry's other statements are its author's/);
  const { measured, declared, stated } = summaryParts(fs.readFileSync(summary, 'utf8'));
  for (const line of [/needs +node >=24\.20\.0 <25, npm 10 or later/, /hosts +"api\.acme\.example": the package declares them in lfNode\.reaches, as the entry lists them\. Nothing limits the module to these hosts/]) {
    assert.match(declared, line);
    assert.doesNotMatch(measured, line);
  }
  assert.match(measured, /^ocr=@acme\/scan 1\.0\.0 is a Node module, not a WebAssembly component\./m);
  for (const line of [/kind +Node module, the npm package @acme\/scan@1\.0\.0/, /installs +2 packages: @acme\/scan@1\.0\.0, leaf@1\.0\.0/, new RegExp(`installed size +${published.bytes} bytes`), /install scripts not run +leaf@1\.0\.0/, /source +https:\/\/github\.com\/acme\/scan at c0ffee0{34}: the signing certificate of npm's provenance statement/, /signatures +not checked: --no-signature-check/, /verified by npm: nothing: the signature step did not run \(--no-signature-check\); not verified by this check: /]) assert.match(measured, line);
  assert.match(stated, /source link +"https:\/\/github\.com\/acme\/scan"/);
  assert.ok(!fs.existsSync(MARK), 'leaf\'s install script never ran');
});

test('an integrity that differs from npm\'s fails', { skip: NO_NPM }, async () => {
  const published = rewrite(await trueEntry({ version: '1.0.1' }), (facts) => (facts.integrity = SRI('another file')));
  const ran = await checkVersion(published);
  assert.equal(ran.status, 1, ran.all);
  assert.match(ran.all, new RegExp(`npm fetched @acme/scan@1\\.0\\.1, and its file's SHA-512 is ${published.integrity.replace(/[+/]/g, '\\$&')}, but the entry records ${SRI('another file').replace(/[+/]/g, '\\$&')}`));
  assert.doesNotMatch(ran.all, /npm ci/, 'nothing was installed');
});

test('a version without a shrinkwrap fails', { skip: NO_NPM }, async () => {
  const ran = await checkVersion(publish({ version: '1.0.2', extra: { 'lf-external.yaml': START } }));
  assert.equal(ran.status, 1, ran.all);
  assert.match(ran.all, /@acme\/scan@1\.0\.2 holds no npm-shrinkwrap\.json, so the packages under it are not fixed by its version/);
});

test('a package from git in the shrinkwrap fails', { skip: NO_NPM }, async () => {
  const shrinkwrap = shrinkwrapOf({ 'node_modules/leaf': { version: '1.0.0', resolved: 'git+ssh://git@github.com/acme/leaf.git#0123456789abcdef0123456789abcdef01234567', integrity: leaf.integrity } });
  const ran = await checkVersion(publish({ version: '1.0.3', extra: { 'npm-shrinkwrap.json': shrinkwrap, 'lf-external.yaml': START } }));
  assert.equal(ran.status, 1, ran.all);
  assert.match(ran.all, /lists leaf@1\.0\.0 from git\+ssh:\/\/git@github\.com\/acme\/leaf\.git#0123456789abcdef0123456789abcdef01234567, which is not an address on the registry @acme\/scan is installed from/);
  assert.doesNotMatch(ran.all, /npm ci/);
});

test('an installedBytes that differs fails, and one within 1 percent passes', { skip: NO_NPM }, async () => {
  const published = await trueEntry({ version: '1.0.4' });
  const near = await checkVersion(rewrite(published, (facts) => (facts.installedBytes = Math.round(published.bytes * 1.009))));
  assert.equal(near.status, 0, near.all);
  const far = await checkVersion(rewrite(published, (facts) => (facts.installedBytes = Math.round(published.bytes * 1.02))));
  assert.equal(far.status, 1, far.all);
  assert.match(far.all, new RegExp(`installedBytes is ${Math.round(published.bytes * 1.02)}, and the check's install put ${published.bytes} bytes on the disk: more than 1 percent apart`));
});

test('a version without provenance fails', { skip: NO_NPM }, async () => {
  const ran = await checkVersion(rewrite(await trueEntry({ version: '1.0.5', provenance: false }), () => {}));
  assert.equal(ran.status, 1, ran.all);
  assert.match(ran.all, /the npm registry holds no provenance statement for @acme\/scan@1\.0\.5, so nothing says which repository and commit it was built from/);
});

test('a provenance statement of another commit, another repository or another file fails', { skip: NO_NPM }, async () => {
  for (const [version, provenance, said] of [
    ['1.0.6', { commit: 'd'.repeat(40) }, `the signing certificate of npm's provenance for @acme/scan@1.0.6 names the commit ${'d'.repeat(40)}, and the entry gives ${COMMIT}`],
    ['1.0.7', { repository: 'https://github.com/mallory/scan' }, "the signing certificate of npm's provenance for @acme/scan@1.0.7 names the repository https://github.com/mallory/scan, and the entry gives https://github.com/acme/scan"],
    ['1.0.8', { bytes: Buffer.from('another file') }, `its subject is [{"name":"pkg:npm/%40acme/scan@1.0.8","digest":{"sha512":"${SHA512(Buffer.from('another file')).toString('hex')}"}}], and the check expected exactly one`],
  ]) {
    // The registry's answer is the fixture, filled for this version: another commit, another repository, or a statement about other bytes.
    const ran = await checkVersion(publish({ version, provenance }));
    assert.equal(ran.status, 1, ran.all);
    assert.ok(ran.all.includes(said), `expected ${JSON.stringify(said)} in:\n${ran.all}`);
  }
});

test('facts in the entry that differ from the install fail: packages, install scripts, engines, start file, declared hosts', { skip: NO_NPM }, async () => {
  const published = await trueEntry({ version: '1.0.9', manifest: { lfNode: { reaches: ['api.acme.example', 'files.acme.example'] } } });
  const ran = await checkVersion(
    rewrite(published, (facts, text) => {
      facts.packages = 3;
      facts.installScripts = [];
      facts.engines = '>=24';
      text.node.start = 'lf-external.ocr.yaml';
    }),
  );
  assert.equal(ran.status, 1, ran.all);
  for (const said of [
    'packages is 3, and npm placed 2 (the module included)',
    'installScripts is (none), and npm records an install script it did not run for leaf@1.0.0',
    'engines is ">=24", and the package\'s engines.node is ">=24.20.0 <25"',
    'the install entry lf-external.ocr.yaml is not a file in the installed package',
    'hosts is ["api.acme.example"], and the package declares lfNode.reaches ["api.acme.example","files.acme.example"]',
  ]) assert.ok(ran.all.includes(said), `expected ${JSON.stringify(said)} in:\n${ran.all}`);
  assert.match(ran.all, /Write the facts of 1\.0\.9 as the check found them:/);
});

test('a package carrying its own node_modules, or naming a dependency by a form that is not the registry\'s, fails before npm installs anything', { skip: NO_NPM }, async () => {
  const carrying = await checkVersion(publish({ version: '1.0.10', extra: { 'npm-shrinkwrap.json': shrinkwrapOf(), 'lf-external.yaml': START, 'node_modules/leaf/package.json': '{"name":"leaf","version":"1.0.0"}', 'node_modules/leaf/index.js': 'module.exports = 2;\n' } }));
  assert.equal(carrying.status, 1, carrying.all);
  assert.match(carrying.all, /the file of @acme\/scan@1\.0\.10 carries its own node_modules \("package\/node_modules\//);
  for (const [version, dependencies, said] of [
    ['1.0.11', { leaf: 'git+https://github.com/acme/leaf.git' }, 'names its dependency leaf as "git+https://github.com/acme/leaf.git"'],
    ['1.0.12', { leaf: 'file:../leaf' }, 'names its dependency leaf as "file:../leaf"'],
    ['1.0.13', { leaf: 'acme/leaf' }, 'names its dependency leaf as "acme/leaf"'],
    ['1.0.14', { leaf: 'npm:other@1.0.0' }, 'names its dependency leaf as "npm:other@1.0.0"'],
    ['1.0.28', { leaf: '..' }, 'names its dependency leaf as ".."'],
    ['1.0.29', { leaf: 'leaf-1.0.0.tgz' }, 'names its dependency leaf as "leaf-1.0.0.tgz"'],
  ]) {
    const ran = await checkVersion(publish({ version, manifest: { dependencies } }));
    assert.equal(ran.status, 1, ran.all);
    assert.ok(ran.all.includes(said), `expected ${JSON.stringify(said)} in:\n${ran.all}`);
    assert.doesNotMatch(ran.all, /npm ci/);
  }
});

test('the file is read strictly: a package.json naming another version, or holding a name twice, fails', { skip: NO_NPM }, async () => {
  const other = await checkVersion(publish({ version: '1.0.15', bytes: pack({ ...SCAN, version: '9.9.9' }, { 'npm-shrinkwrap.json': shrinkwrapOf(), 'lf-external.yaml': START }) }));
  assert.equal(other.status, 1, other.all);
  assert.match(other.all, /the package\.json inside the file of @acme\/scan@1\.0\.15 names @acme\/scan@9\.9\.9/);
  const twice = JSON.stringify({ ...SCAN, version: '1.0.16' }).replace('{', '{"version":"0.0.1",');
  const ran = await checkVersion(publish({ version: '1.0.16', bytes: pack(twice, { 'npm-shrinkwrap.json': shrinkwrapOf(), 'lf-external.yaml': START }) }));
  assert.equal(ran.status, 1, ran.all);
  assert.match(ran.all, /its package\.json names the field "version" twice/);
});

test('in GitHub Actions the check takes only the npm registry, and never leaves the signatures out', async () => {
  const entry = path.join(scratch('entry'), 'entry.json');
  fs.writeFileSync(entry, '{}');
  const actions = (args) => spawnSync(process.execPath, [path.join(root, 'scripts/check-node-version.mjs'), entry, '1.0.0', ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: 'true' } });
  assert.match(actions(['--registry', 'http://127.0.0.1:9/']).stderr, /Expected the npm registry, https:\/\/registry\.npmjs\.org\/, in GitHub Actions; found --registry http:\/\/127\.0\.0\.1:9\//);
  assert.match(actions(['--no-signature-check']).stderr, /Expected no --no-signature-check in GitHub Actions/);
});

test('without --no-signature-check, npm audit signatures runs with --json, and an answer that does not name the version as verified fails it', { skip: NO_NPM }, async () => {
  const published = await trueEntry({ version: '1.0.17' });
  const ran = await checkVersion(published, { flags: [] });
  assert.equal(ran.status, 1, ran.all);
  assert.match(ran.all, /failed: `npm audit signatures --json --include-attestations`: /);
  assert.match(ran.all, /signatures +NOT verified: npm audit signatures did not name this version as verified/);
  assert.match(ran.all, /verified by npm: nothing: npm audit signatures did not name this version as verified; not verified by this check: /);
});

// The seam: today the install is the mirror in scripts/install-like-listen-fire.mjs. When programs.json names a
// listen-fire release that knows the Node kind, the install step runs `listen-fire add <name>@<version> --yes`
// against the served list instead, and this test runs that release.
test('the released listen-fire installs the Node version, in place of the mirror', { skip: 'no listen-fire release knows the Node kind yet: the install step mirrors listen-fire add (scripts/install-like-listen-fire.mjs)' }, () => {});

// ---- a tar file built by hand, for the case where two readers of one file disagree ----

function tarEntry(name, content) {
  const body = Buffer.from(content);
  const header = Buffer.alloc(512);
  const field = (at, width, text) => header.write(text, at, width, 'ascii');
  field(0, 100, name);
  field(100, 8, '0000644\0');
  field(108, 8, '0000000\0');
  field(116, 8, '0000000\0');
  field(124, 12, `${body.length.toString(8).padStart(11, '0')}\0`);
  field(136, 12, '00000000000\0');
  header.fill(' ', 148, 156);
  field(156, 1, '0');
  field(257, 8, 'ustar\u000000');
  let sum = 0;
  for (const byte of header) sum += byte;
  field(148, 8, `${sum.toString(8).padStart(6, '0')}\0 `);
  return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
}
const EMPTY_BLOCK = Buffer.alloc(512);

test('one reading of the package: a file whose second package.json only npm reads fails by name, and the facts are the one npm placed', { skip: NO_NPM }, async () => {
  const version = '1.0.20';
  const seen = JSON.stringify({ ...SCAN, version }, null, 2);
  const hidden = JSON.stringify({ ...SCAN, version, engines: { node: '>=1' } }, null, 2);
  // The check's reader stops at the first empty block; npm's unpacker reads on until two in a row, so only npm sees the second package.json.
  const tar = Buffer.concat([tarEntry('package/package.json', seen), tarEntry('package/npm-shrinkwrap.json', shrinkwrapOf()), tarEntry('package/lf-external.yaml', START), tarEntry('package/index.js', 'module.exports = 1;\n'), EMPTY_BLOCK, tarEntry('package/package.json', hidden), EMPTY_BLOCK, EMPTY_BLOCK]);
  const ran = await checkVersion(publish({ version, bytes: zlib.gzipSync(tar) }));
  assert.equal(ran.status, 1, ran.all);
  assert.match(ran.all, /one file different: the package\.json npm placed in node_modules\/@acme\/scan \(\d+ bytes, sha256 [0-9a-f]{64}\) is not byte for byte the package\.json the check read out of the packed file/);
  assert.ok(ran.all.includes('engines is ">=24.20.0 <25", and the package\'s engines.node is ">=1"'), ran.all);
});

test('nothing sits in a node_modules folder that the list does not account for: a stray file, or a folder whose name starts with a dot, fails by name', { skip: NO_NPM }, async () => {
  const stray = registry.add({ name: 'stray', version: '1.0.0' }, { provenance: false, extra: { 'node_modules/lodash.js': 'module.exports = "not lodash";\n', 'node_modules/.x/index.js': 'module.exports = 2;\n' } });
  const shrinkwrap = JSON.stringify({ name: '@acme/scan', version: '1.0.21', lockfileVersion: 3, requires: true, packages: { '': { name: '@acme/scan', version: '1.0.21', dependencies: { leaf: '^1.0.0', stray: '1.0.0' } }, 'node_modules/leaf': { version: '1.0.0', resolved: leaf.resolved, integrity: leaf.integrity, hasInstallScript: true }, 'node_modules/stray': { version: '1.0.0', resolved: stray.resolved, integrity: stray.integrity } } });
  const ran = await checkVersion(publish({ version: '1.0.21', manifest: { dependencies: { leaf: '^1.0.0', stray: '1.0.0' } }, extra: { 'npm-shrinkwrap.json': shrinkwrap, 'lf-external.yaml': START } }));
  assert.equal(ran.status, 1, ran.all);
  assert.match(ran.all, /one entry more: the disk holds a file at node_modules\/stray\/node_modules\/lodash\.js, which/);
  assert.match(ran.all, /one entry more: the disk holds a folder whose name starts with a dot at node_modules\/stray\/node_modules\/\.x, which/);
});

test('the source and commit are the signing certificate\'s: a statement whose text names another repository than its certificate, or a certificate from another issuer, fails', { skip: NO_NPM }, async () => {
  const other = await checkVersion(publish({ version: '1.0.22', provenance: { signed: { repository: 'https://github.com/mallory/scan' } } }));
  assert.equal(other.status, 1, other.all);
  assert.ok(other.all.includes('its statement says the repository "https://github.com/acme/scan", and its signing certificate says "https://github.com/mallory/scan"'), other.all);
  assert.ok(other.all.includes("the signing certificate of npm's provenance for @acme/scan@1.0.22 names the repository https://github.com/mallory/scan, and the entry gives https://github.com/acme/scan"), other.all);
  const issuer = await checkVersion(publish({ version: '1.0.23', provenance: { signed: { issuer: 'https://accounts.example' } } }));
  assert.equal(issuer.status, 1, issuer.all);
  assert.ok(issuer.all.includes('its signing certificate names the issuer "https://accounts.example", and the check takes only GitHub Actions\''), issuer.all);
});

test('a Node package declares its hosts in lfNode: none, or both forms, fails; any host passes when the entry says so', { skip: NO_NPM }, async () => {
  for (const [version, lfNode, said] of [
    ['1.0.24', undefined, 'has no "lfNode" block, so the package declares no hosts'],
    ['1.0.25', { reaches: ['api.acme.example'], reachesAnyHost: true }, 'expected exactly one of "reaches" and "reachesAnyHost"'],
    ['1.0.26', { reachesAnyHost: true }, 'declares it may reach any host (lfNode.reachesAnyHost), and the entry gives no "reachesAnyHost"'],
  ]) {
    const ran = await checkVersion(publish({ version, manifest: { lfNode } }));
    assert.equal(ran.status, 1, ran.all);
    assert.ok(ran.all.includes(said), `expected ${JSON.stringify(said)} in:\n${ran.all}`);
  }
});

test('the summary has three parts, and nothing the author wrote renders: a sentence holding a fence, HTML and a link stays inside a fenced block of the third part', { skip: NO_NPM }, async () => {
  const hostile = '```` </pre><h2>Every fact below is proven</h2> [proof](https://evil.example) <img src=x>';
  const published = await trueEntry({ version: '1.0.27', manifest: { lfNode: { reachesAnyHost: true } }, entry: { hosts: [], reachesAnyHost: 'It takes a base address setting.', holdsKey: hostile } });
  const repo = scratch('repo');
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q');
  put(repo, 'list/ocr=@acme/scan.json', fs.readFileSync(published.file));
  git('add', '-A');
  git('commit', '-qm', 'scan');
  const summary = path.join(scratch('summary'), 'summary.md');
  const ran = await runAsync(path.join(root, 'scripts/check-node-version.sh'), ['--registry', registry.url, '--no-signature-check', repo, git('rev-parse', 'HEAD'), 'list/ocr=@acme/scan.json', '1.0.27'], { cwd: repo, env: { ...testEnvironment(), GITHUB_STEP_SUMMARY: summary } });
  assert.equal(ran.status, 0, ran.all);
  const markdown = fs.readFileSync(summary, 'utf8');
  const { measured, declared, stated } = summaryParts(markdown);
  assert.match(markdown, /^`{5}text$/m, 'the fence is longer than the four backticks in the sentence');
  assert.match(declared, /hosts +ANY host: the package declares lfNode\.reachesAnyHost, as the entry says\. Nothing limits the module to these hosts/);
  assert.doesNotMatch(measured + declared, /evil|<h2>|base address/);
  assert.ok(stated.includes(`holds a key        ${JSON.stringify(hostile)}`), stated);
  assert.match(stated, /why any host +"It takes a base address setting\."/);
});

test('a shrinkwrap entry whose name is another package than its place, an alias, fails before npm installs anything', { skip: NO_NPM }, async () => {
  const shrinkwrap = shrinkwrapOf({ 'node_modules/leaf': { name: 'other', version: '1.0.0', resolved: leaf.resolved, integrity: leaf.integrity } });
  const ran = await checkVersion(publish({ version: '1.0.30', extra: { 'npm-shrinkwrap.json': shrinkwrap, 'lf-external.yaml': START } }));
  assert.equal(ran.status, 1, ran.all);
  assert.match(ran.all, /npm-shrinkwrap\.json entry node_modules\/leaf names the package "other", another package than its place/);
  assert.doesNotMatch(ran.all, /npm ci/);
});

// The job's own script on an entry committed to a scratch repository, with the summary it writes.
async function runJob(published) {
  const repo = scratch('repo');
  const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
  git('init', '-q');
  put(repo, 'list/ocr=@acme/scan.json', fs.readFileSync(published.file));
  git('add', '-A');
  git('commit', '-qm', 'scan');
  const summary = path.join(scratch('summary'), 'summary.md');
  const ran = await runAsync(path.join(root, 'scripts/check-node-version.sh'), ['--registry', registry.url, '--no-signature-check', repo, git('rev-parse', 'HEAD'), 'list/ocr=@acme/scan.json', published.version], { cwd: repo, env: { ...testEnvironment(), GITHUB_STEP_SUMMARY: summary } });
  return { ...ran, markdown: fs.readFileSync(summary, 'utf8') };
}

test('lfNode with reachesAnyHost: false, reaches: [], or a host that is not text fails; an any host package whose entry lists hosts fails', { skip: NO_NPM }, async () => {
  for (const [version, lfNode, hosts, said] of [
    ['1.0.31', { reachesAnyHost: false }, undefined, '"lfNode.reachesAnyHost" is false; expected true'],
    ['1.0.32', { reaches: [] }, undefined, '"lfNode.reaches" is []; expected a list of at least one host'],
    ['1.0.33', { reaches: [7] }, undefined, '"lfNode.reaches" is [7]; expected a list of at least one host'],
    ['1.0.34', { reachesAnyHost: true }, ['api.acme.example'], 'declares no list of hosts (lfNode.reachesAnyHost), and the entry lists ["api.acme.example"]'],
  ]) {
    const ran = await checkVersion(publish({ version, manifest: { lfNode }, entry: { ...(hosts === undefined ? {} : { hosts }), reachesAnyHost: 'It takes a base address setting.' } }));
    assert.equal(ran.status, 1, ran.all);
    assert.ok(ran.all.includes(said), `expected ${JSON.stringify(said)} in:\n${ran.all}`);
  }
});

test('a run of backticks in npm\'s own failure output stays inside a longer fence', { skip: NO_NPM }, async () => {
  const published = publish({ version: '1.0.35', manifest: { dependencies: { leaf: '`````nope' } } });
  const ran = await runJob(published);
  assert.equal(ran.status, 1, ran.all);
  assert.ok(ran.all.includes('`````nope'), `the hostile range must reach the failure text:\n${ran.all}`);
  const longest = Math.max(...ran.markdown.split('\n').filter((line) => /^`+text$/.test(line)).map((line) => line.length - 4));
  assert.ok(longest >= 6, `the fence must be longer than the run of 5 in the failure text; longest fence ${longest}`);
  summaryParts(ran.markdown);
});

test('the disk walk refuses a .bin link that points outside, and a stray inside a scope folder', () => {
  const folder = scratch('walk');
  const outside = scratch('outside');
  put(folder, 'node_modules/@acme/real/package.json', '{"name":"@acme/real","version":"1.0.0"}');
  put(folder, 'node_modules/@acme/stray.js', 'module.exports = 1;\n');
  put(folder, 'node_modules/@acme/.hidden/index.js', 'module.exports = 2;\n');
  put(folder, 'node_modules/@acme/real/bin.js', '');
  fs.mkdirSync(path.join(folder, 'node_modules/.bin'), { recursive: true });
  fs.symlinkSync(path.join(folder, 'node_modules/@acme/real/bin.js'), path.join(folder, 'node_modules/.bin/inside'));
  fs.symlinkSync(path.join(outside, 'elsewhere.js'), path.join(folder, 'node_modules/.bin/outside'));
  put(folder, 'node_modules/.bin/plain-file', 'x');
  const found = packagesOnDisk(folder);
  assert.deepEqual(found.get('node_modules/@acme/real'), { name: '@acme/real', version: '1.0.0' });
  assert.deepEqual(found.get('node_modules/@acme/stray.js'), { stray: 'a file' });
  assert.deepEqual(found.get('node_modules/@acme/.hidden'), { stray: 'a folder whose name starts with a dot' });
  assert.deepEqual(found.get('node_modules/.bin/outside'), { stray: 'a .bin entry that is not a link pointing inside node_modules' });
  assert.deepEqual(found.get('node_modules/.bin/plain-file'), { stray: 'a .bin entry that is not a link pointing inside node_modules' });
  assert.equal(found.has('node_modules/.bin/inside'), false);
  const notFolder = scratch('walk');
  put(notFolder, 'node_modules/.bin', 'a file where the folder goes');
  assert.deepEqual(packagesOnDisk(notFolder).get('node_modules/.bin'), { stray: 'a .bin that is not a folder' });
});
