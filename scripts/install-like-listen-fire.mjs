// The install `listen-fire add` does of a Node module, mirrored, for the job "node version checked"
// (scripts/check-node-version.mjs). It writes a staging folder's lock from the package's npm-shrinkwrap.json (the
// list's tree laid beside the module), runs `npm ci` with install scripts off, and compares what npm placed, in
// its own record and on the disk, with the list.
//
// THE SEAM. This file stands in for listen-fire itself. The list repository cannot import from another
// repository, so the parts below are copied, not imported, from
// scripts/module-export/install-matches-shrinkwrap.mjs of listen-fire at commit 3c8ee2815a, which mirrors `stage`
// in crates/lf/src/node_install.rs at commit ee90d97961 (pinned_tree, every_dependency_pinned, write_lock, the npm
// ci command line and compare_placed), with the two rules the gate added in commit 959100b3c8: what may sit in a
// node_modules folder (packagesOnDisk), and the module's package.json and list as npm placed them held byte for
// byte to what was read (placedFilesDiffer). The copy changes three things: Refusal is defined here; the registry's
// origin is the one `npm view` gives for the package's file (as listen-fire takes it), with http on 127.0.0.1
// allowed only outside GitHub Actions, for the tests; and `install` takes the file `npm pack` fetched. pinnedTree also
// refuses, as pinned_tree and every_dependency_pinned in crates/lf/src/node_install.rs at commit 008ed11927 do, an entry that
// bundles packages or is bundled (inBundle), and a dependency or optional dependency of any entry, one npm may leave out included,
// that the list does not pin.
// listen-fire 0.18.0, which programs.json names, knows the Node kind. The change that is not built yet replaces
// `install` by `listen-fire add <name>@<version> --yes` in a new project against the served list, and reads its
// folder lf-modules/<name>/ in place of the staging folder (test/node-version.test.mjs, the skipped test
// "the released listen-fire installs the Node version, in place of the mirror").
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export class Refusal extends Error {}

const SHRINKWRAP = 'npm-shrinkwrap.json';
// listen-fire's own names, as node_install.rs gives them.
const STAGING_NAME = 'lf-node-module';
const PLACED_RECORD = 'node_modules/.package-lock.json';
// What listen-fire runs, as node_install.rs gives it; npm_in adds the last two to every npm command.
export const LISTEN_FIRE_CI = ['ci', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund', '--install-strategy=hoisted', '--legacy-peer-deps=false'];
const inFolder = (folder) => ['--prefix', folder, '--workspaces=false'];
const isPart = (part) => /^[a-z0-9][a-z0-9\-._~]*$/.test(part);
export const isPackageName = (text) => text.length <= 214 && (text.startsWith('@') ? /^@([^/]+)\/([^/]+)$/.test(text) && text.slice(1).split('/').every(isPart) : isPart(text));
export function isIntegrity(text) {
  if (typeof text !== 'string' || !text.startsWith('sha512-')) return false;
  const encoded = text.slice('sha512-'.length);
  const bytes = Buffer.from(encoded, 'base64');
  return bytes.length === 64 && bytes.toString('base64') === encoded;
}

/** The place of a package in a node_modules tree read as the package names along it; undefined for any other path. */
export function namesAlong(at) {
  if (!at.startsWith('node_modules/')) return undefined;
  const names = at.slice('node_modules/'.length).split('/node_modules/');
  return names.every(isPackageName) ? names : undefined;
}

const lastName = (at) => at.split('node_modules/').at(-1);

/**
 * The facts of a Node version that listen-fire holds a list entry to, counted from the module's own shrinkwrap, the same on every machine
 * (the one rule, in the same words in listen-fire's export scripts, this check and `listen-fire add`):
 * - The package count of a Node version is the number of entries under `packages` of the module's own shrinkwrap: the root, which is the
 *   module itself, and every other entry not marked `dev: true`; an optional package counts, whether or not npm places it on a person's
 *   machine.
 * - Its install script list is the SET of those counted entries whose shrinkwrap entry declares install scripts (`hasInstallScript`), each
 *   written `name@version` (one that sits at two places is written once), sorted; the root is written with the module's own name and version.
 * The root is refused when it is missing, when it carries `dev`, `optional`, `devOptional` or `peer` at all, or when its name or version is
 * not that of `manifest`, the module's own package.json. Returns { packages, installScripts, entries }, `entries` being the counted
 * [place, entry] pairs.
 */
export function listedCounts(shrinkwrap, manifest) {
  const listed = shrinkwrap.packages ?? {};
  const whose = `the ${SHRINKWRAP} of ${manifest.name}@${manifest.version}`;
  const root = listed[''];
  if (!Object.hasOwn(listed, '')) throw new Refusal(`${whose} has no root entry ("") under packages, so it does not say the module is the list's root: a shrinkwrap with no root entry is refused`);
  if (root === null || typeof root !== 'object' || Array.isArray(root)) throw new Refusal(`the root entry ("") of ${whose} is not a JSON object`);
  for (const mark of ['dev', 'optional', 'devOptional', 'peer']) {
    if (Object.hasOwn(root, mark)) throw new Refusal(`the root entry ("") of ${whose} carries ${mark}: the root is the module itself, which an install always places, so a root entry carrying dev, optional, devOptional or peer at all is refused`);
  }
  if (root.name !== manifest.name || root.version !== manifest.version) throw new Refusal(`the root entry ("") of ${whose} names ${typeof root.name === 'string' ? root.name : '(no name)'}@${root.version}: the root is the module itself, so its name and version are those of the module's own package.json`);
  const entries = [['', root], ...Object.entries(listed).filter(([at, entry]) => at !== '' && entry?.dev !== true)];
  const label = ([at, entry]) => (at === '' ? `${manifest.name}@${manifest.version}` : `${entry.name ?? lastName(at)}@${entry.version}`);
  const installScripts = [...new Set(entries.filter(([, entry]) => entry.hasInstallScript === true).map(label))].sort();
  return { packages: entries.length, installScripts, entries };
}

/** An origin a list's addresses must all be on: https, or http on this machine's loopback for a test's registry, never in GitHub Actions. */
export function originOf(address) {
  try {
    const url = new URL(address);
    if (url.protocol === 'https:' || (url.protocol === 'http:' && url.hostname === '127.0.0.1' && process.env.GITHUB_ACTIONS !== 'true')) return url.origin;
  } catch {}
  return undefined;
}
// npm unpacks an entry marked hasShrinkwrap first and reads that package's own npm-shrinkwrap.json, whose packages come from any
// address and are held to no checksum of this list, so the entry is refused by name; the key's other spelling is read the same way.
function refuseOwnShrinkwrap(entry, whose) {
  for (const mark of ['hasShrinkwrap', '_hasShrinkwrap']) {
    if (entry[mark] !== undefined && entry[mark] !== false) throw new Refusal(`${whose} as carrying ${mark}, so npm would read that package's own list of packages, which this list does not pin`);
  }
}

/**
 * The list read and checked before npm installs anything, as listen-fire's pinned_tree and every_dependency_pinned do: every entry is a
 * package from the registry, at an address on it, with one sha512 checksum, never a link; and every package the module or a listed package
 * depends on (a non-optional peer included) is listed where Node looks for it, so npm chooses nothing by range. Returns { packages, entries }:
 * `packages` maps each place to { version, integrity, mayBeAbsent }, and `entries` holds the list's entries as written.
 */
export function pinnedTree({ shrinkwrap, manifest, registry }) {
  const top = manifest.name;
  const whose = `${top}@${manifest.version}'s ${SHRINKWRAP}`;
  const origin = originOf(registry);
  if (origin === undefined) throw new Refusal(`Expected the registry to be an https address (or http on 127.0.0.1, for a test); found ${registry}.`);
  const listed = shrinkwrap.packages;
  if (listed === null || typeof listed !== 'object' || Array.isArray(listed)) throw new Refusal(`${whose} has no "packages": it is not a lock npm 7 or later wrote`);
  const packages = new Map();
  const entries = {};
  for (const [at, entry] of Object.entries(listed)) {
    if (at === '') {
      refuseOwnShrinkwrap(entry, `${whose} lists the module itself`);
      continue;
    }
    const names = namesAlong(at);
    if (names === undefined) throw new Refusal(`${whose} places a package at ${at}, which is not a place in node_modules`);
    if (at === `node_modules/${top}`) throw new Refusal(`${whose} lists ${top} itself`);
    const label = `${names.at(-1)}@${entry.version ?? ''}`;
    if (entry.link === true) throw new Refusal(`${whose} lists ${label} at ${at} as a link to ${entry.resolved ?? ''}, not a package from the registry`);
    // As listen-fire's pinned_tree, which reads these flags as JavaScript does (truthy).
    if (entry.bundleDependencies || entry.bundledDependencies) throw new Refusal(`${whose} lists ${label} at ${at} as bundling packages inside its own file, which npm takes from that file, not from the registry`);
    refuseOwnShrinkwrap(entry, `${whose} lists ${label} at ${at}`);
    if (entry.inBundle) throw new Refusal(`${whose} lists ${label} at ${at} as bundled inside another package, which npm takes from that package's file, not from the registry`);
    if ((entry.integrity ?? '') === '') throw new Refusal(`${whose} lists ${label} with no integrity value`);
    if (!isIntegrity(entry.integrity)) throw new Refusal(`${whose} lists ${label} with the integrity value ${entry.integrity}, which is not one sha512 value`);
    if (originOf(entry.resolved ?? '') !== origin) throw new Refusal(`${whose} lists ${label} from ${entry.resolved ?? ''}, which is not an address on the registry ${top} is installed from (${origin})`);
    packages.set(at, { version: entry.version ?? '', integrity: entry.integrity, mayBeAbsent: entry.dev === true || entry.optional === true || entry.devOptional === true, dev: entry.dev === true });
    entries[at] = entry;
  }
  const topPlace = `node_modules/${top}`;
  // As listen-fire's every_dependency_pinned: the dependencies of every entry, one npm may leave out included, and optional dependencies too;
  // npm asks the registry about any such name the lock does not place before `npm ci` refuses.
  const dependents = [['', manifest], ...Object.entries(entries)];
  for (const [place, fields] of dependents) {
    const optionalPeer = (name) => fields.peerDependenciesMeta?.[name]?.optional === true;
    const needed = [...Object.keys(fields.dependencies ?? {}).map((name) => [name, '']), ...Object.keys(fields.optionalDependencies ?? {}).map((name) => [name, ' optionally']), ...Object.keys(fields.peerDependencies ?? {}).filter((name) => !optionalPeer(name)).map((name) => [name, ' as a peer'])];
    for (const [name, how] of needed) {
      let found = false;
      for (let at = place; ; ) {
        const candidate = at === '' ? `node_modules/${name}` : `${at}/node_modules/${name}`;
        if (packages.has(candidate) || candidate === topPlace) {
          found = true;
          break;
        }
        const cut = at.lastIndexOf('/node_modules/');
        if (cut >= 0) at = at.slice(0, cut);
        else if (at !== '') at = '';
        else break;
      }
      if (!found) throw new Refusal(`${whose} pins no ${name}, which ${place === '' ? top : namesAlong(place).at(-1)} depends on${how}, so npm would choose its version by range`);
    }
  }
  return { packages, entries };
}

/** The staging folder's package.json and package-lock.json, as listen-fire's write_lock writes them. */
export function stagingFiles({ manifest, file, integrity, tree }) {
  const dependencies = { [manifest.name]: `file:${file}` };
  const top = { version: manifest.version, resolved: `file:${file}`, integrity };
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta']) {
    const value = manifest[field];
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) top[field] = value;
  }
  const packages = { '': { name: STAGING_NAME, dependencies }, [`node_modules/${manifest.name}`]: top, ...tree.entries };
  return { packageJson: { name: STAGING_NAME, private: true, dependencies }, lock: { name: STAGING_NAME, lockfileVersion: 3, requires: true, packages } };
}

/**
 * A placed package's own package.json (`place` its place under `folder`), read as npm reads it: a leading byte order mark dropped, then
 * parsed. One that still is not a JSON object is refused by name.
 */
export function placedManifest(folder, place) {
  let bytes = fs.readFileSync(path.join(folder, place, 'package.json'));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) bytes = bytes.subarray(3);
  let value;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {}
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refusal(`the package.json npm placed at ${place} is not a JSON object (read as npm reads it, a leading byte order mark dropped)`);
  return value;
}

/**
 * What is under a node_modules folder, by place. A package's folder is named by its own package.json: { name, version }; a link is { link: true };
 * anything else a node_modules folder may not hold is { stray: <what it is> }. Node looks a name up in a node_modules folder as a file before it
 * tries the folder, so a stray file such as node_modules/lodash.js, or a folder whose name starts with a dot, would run in place of a pinned
 * package. Only these may sit directly in a node_modules folder: a package's folder, a scope folder (@name) of packages, `.bin` (links that
 * point inside the top node_modules folder), and, at the top, npm's own record file.
 */
export function packagesOnDisk(folder, under = 'node_modules', top = path.join(folder, 'node_modules')) {
  const found = new Map();
  const at = path.join(folder, under);
  if (!fs.existsSync(at)) return found;
  const stray = (place, what) => found.set(place, { stray: what });
  for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
    const here = `${under}/${entry.name}`;
    if (entry.name === '.bin') {
      if (!entry.isDirectory()) stray(here, 'a .bin that is not a folder');
      else
        for (const bin of fs.readdirSync(path.join(at, '.bin'), { withFileTypes: true })) {
          const inside = bin.isSymbolicLink() && `${path.resolve(path.join(at, '.bin'), fs.readlinkSync(path.join(at, '.bin', bin.name)))}${path.sep}`.startsWith(`${top}${path.sep}`);
          if (!inside) stray(`${here}/${bin.name}`, 'a .bin entry that is not a link pointing inside node_modules');
        }
      continue;
    }
    if (entry.name === '.package-lock.json' && under === 'node_modules' && entry.isFile()) continue;
    if (entry.name.startsWith('.')) {
      stray(here, entry.isDirectory() ? 'a folder whose name starts with a dot' : 'a file whose name starts with a dot');
      continue;
    }
    const scoped = entry.name.startsWith('@') && entry.isDirectory();
    const names = scoped ? fs.readdirSync(path.join(at, entry.name), { withFileTypes: true }).map((inner) => ({ entry: inner, name: `${entry.name}/${inner.name}` })) : [{ entry, name: entry.name }];
    for (const { entry: each, name } of names) {
      const place = `${under}/${name}`;
      if (each.isSymbolicLink()) {
        found.set(place, { link: true });
        continue;
      }
      if (each.name.startsWith('.')) {
        stray(place, each.isDirectory() ? 'a folder whose name starts with a dot' : 'a file whose name starts with a dot');
        continue;
      }
      if (!each.isDirectory()) {
        stray(place, 'a file');
        continue;
      }
      const own = fs.existsSync(path.join(folder, place, 'package.json')) ? placedManifest(folder, place) : {};
      found.set(place, { name: own.name, version: own.version });
      for (const [inner, value] of packagesOnDisk(folder, `${place}/node_modules`, top)) found.set(inner, value);
    }
  }
  return found;
}

/**
 * The module's own package.json and npm-shrinkwrap.json as npm placed them in the staging folder, held to the bytes the check read out of the
 * packed file (`read`: { 'package.json': Buffer, 'npm-shrinkwrap.json': Buffer }). The check judges the list from what it read; this is what
 * makes that the list npm unpacked. Returns the differences, each by file name.
 */
export function placedFilesDiffer({ folder, name, read }) {
  const sum = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
  const problems = [];
  for (const [file, expected] of Object.entries(read)) {
    const at = path.join(folder, 'node_modules', name, file);
    const placed = fs.existsSync(at) ? fs.readFileSync(at) : undefined;
    if (placed === undefined) problems.push(`one file different: npm placed no ${file} in node_modules/${name}, and the check read one out of the packed file`);
    else if (!placed.equals(expected)) problems.push(`one file different: the ${file} npm placed in node_modules/${name} (${placed.length} bytes, sha256 ${sum(placed)}) is not byte for byte the ${file} the check read out of the packed file (${expected.length} bytes, sha256 ${sum(expected)})`);
  }
  return problems;
}

/**
 * Every difference between what is expected (`expected`, a map of place to { version, integrity, mayBeAbsent, name }) and npm's record of what
 * it placed (`placed`, the packages of node_modules/.package-lock.json) and the folders on the disk (`onDisk`, from packagesOnDisk). As
 * listen-fire's differences, with the disk compared as well; every difference is named, not only the first.
 */
export function differences({ placed, onDisk, expected, whose }) {
  const problems = [];
  const left = new Map(expected);
  for (const [at, entry] of Object.entries(placed)) {
    const label = `${lastName(at)}@${entry.version ?? ''}`;
    if (entry.link === true) {
      problems.push(`one package different: npm placed ${label} at ${at} as a link, which ${whose} does not pin`);
      left.delete(at);
      continue;
    }
    const pinned = left.get(at);
    if (pinned === undefined) {
      problems.push(`one package more: npm installed ${label} at ${at}, which ${whose} does not list`);
      continue;
    }
    left.delete(at);
    if (pinned.dev === true) problems.push(`one package different: npm placed ${label} at ${at}, which ${whose} marks dev: true; npm leaves such an entry out of an install, and the list does not count it`);
    if (entry.version !== pinned.version || entry.integrity !== pinned.integrity) problems.push(`one package different: npm installed ${label} with integrity ${entry.integrity ?? ''} at ${at}, and ${whose} pins ${lastName(at)}@${pinned.version} with integrity ${pinned.integrity}`);
  }
  for (const [at, pinned] of left) if (!pinned.mayBeAbsent) problems.push(`one package less: ${whose} pins ${lastName(at)}@${pinned.version} at ${at}, and npm did not install it`);
  for (const [at, found] of onDisk) {
    const pinned = expected.get(at);
    if (found.stray !== undefined) problems.push(`one entry more: the disk holds ${found.stray} at ${at}, which ${whose} does not account for (a node_modules folder holds only the folders of pinned packages, scope folders of them, .bin links that point inside, and npm's own record file)`);
    else if (found.link === true) problems.push(`one package different: the disk holds a link at ${at}, which ${whose} does not pin`);
    else if (pinned === undefined) problems.push(`one package more: the disk holds ${found.name ?? '?'}@${found.version ?? '?'} at ${at}, which ${whose} does not list`);
    else if (found.version !== pinned.version || found.name !== pinned.name) problems.push(`one package different: the disk holds ${found.name ?? '?'}@${found.version ?? '?'} at ${at}, and ${whose} pins ${pinned.name}@${pinned.version}`);
  }
  for (const [at, pinned] of expected) if (!pinned.mayBeAbsent && !onDisk.has(at) && placed[at] !== undefined) problems.push(`one package less: npm's record holds ${lastName(at)}@${pinned.version} at ${at}, and the disk holds no folder there`);
  return problems;
}

/** The environment npm runs in: none of this machine user's npm settings, no token; `settings` are written as its user config. */
export function npmEnvironment(home, settings = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^npm_config_/i.test(key) || /token|auth|password/i.test(key)) continue;
    env[key] = value;
  }
  fs.mkdirSync(path.join(home, 'cache'), { recursive: true });
  fs.writeFileSync(path.join(home, 'npmrc'), Object.entries(settings).map(([key, value]) => `${key}=${value}\n`).join(''));
  fs.writeFileSync(path.join(home, 'npmrc-global'), '');
  return { ...env, HOME: home, npm_config_userconfig: path.join(home, 'npmrc'), npm_config_globalconfig: path.join(home, 'npmrc-global'), npm_config_cache: path.join(home, 'cache') };
}

/** The bytes of every file under a folder, links not followed: what an install puts on the disk. */
export function bytesUnder(folder) {
  let total = 0;
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const at = path.join(folder, entry.name);
    if (entry.isDirectory()) total += bytesUnder(at);
    else total += fs.lstatSync(at).size;
  }
  return total;
}

const NPM_TIMEOUT_MS = 15 * 60 * 1000;

/** npm with `args` in `cwd`; its output and its status. Nothing is read from the package: npm itself is the only program that runs. */
export function runNpm(args, { cwd, env }) {
  return new Promise((resolve) => {
    const child = spawn('npm', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.stderr.on('data', (chunk) => (stderr += chunk));
    const timer = setTimeout(() => child.kill('SIGTERM'), NPM_TIMEOUT_MS);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, output: `${stdout}${stderr}${error.message}` });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, output: `${stdout}${stderr}` });
    });
  });
}

/** npm in `folder` and nowhere else, as listen-fire's npm_in runs it. */
export const npmIn = (args, folder, env) => runNpm([...args, ...inFolder(folder)], { cwd: folder, env });

// A disk that ignores letter case and Unicode form (macOS, Windows) keeps one file for two names equal under this fold. Upper then lower
// case folds the most pairs (ß and SS, ſ and s, the Kelvin sign and k); refusing a pair such a disk would keep apart costs nothing.
const folded = (name) => name.normalize('NFD').toUpperCase().toLowerCase().normalize('NFD');

/** Every pair among `names` (of one folder) that are equal when letter case is folded and Unicode is normalised, each sorted, in name order. */
export function foldedTwins(names) {
  const seen = new Map();
  const twins = [];
  for (const name of [...names].sort()) {
    const key = folded(name);
    if (seen.has(key)) twins.push([seen.get(key), name].sort());
    else seen.set(key, name);
  }
  return twins;
}

/**
 * The pairs of paths inside one placed package's folder that a disk which ignores letter case keeps as one, each as [path, path] relative
 * to the folder. Its own node_modules folder is compared by name but not walked: the packages in it are walked at their own places.
 * Links are not followed.
 */
export function caseTwinsIn(folder) {
  const twins = [];
  const walk = (relative) => {
    const entries = fs.readdirSync(path.join(folder, relative), { withFileTypes: true });
    const at = (name) => (relative === '' ? name : `${relative}/${name}`);
    for (const pair of foldedTwins(entries.map((entry) => entry.name))) twins.push(pair.map(at));
    for (const entry of entries) if (entry.isDirectory() && !(relative === '' && entry.name === 'node_modules')) walk(at(entry.name));
  };
  walk('');
  return twins;
}

/** `npm ci` with listen-fire's command line in `folder`, from `packageJson` and `lock`; npm's record of what it placed. */
async function ci({ folder, packageJson, lock, env, refused }) {
  fs.writeFileSync(path.join(folder, 'package.json'), `${JSON.stringify(packageJson, null, 2)}\n`);
  fs.writeFileSync(path.join(folder, 'package-lock.json'), `${JSON.stringify(lock, null, 2)}\n`);
  const command = `npm ${[...LISTEN_FIRE_CI, ...inFolder(folder)].join(' ')}`;
  const ran = await npmIn(LISTEN_FIRE_CI, folder, env);
  if (ran.status !== 0) throw new Refusal(`${ran.output.trimEnd()}\n${refused(command)} npm refused, as above (exit ${ran.status}).`);
  const recordAt = path.join(folder, PLACED_RECORD);
  if (!fs.existsSync(recordAt)) throw new Refusal(`Expected npm to write its record of what it installed, ${recordAt}; found none.`);
  return { placed: JSON.parse(fs.readFileSync(recordAt, 'utf8')).packages ?? {}, command };
}

const expectedOf = ({ manifest, integrity, tree }) => {
  const expected = new Map([...tree.packages].map(([at, pinned]) => [at, { ...pinned, name: tree.entries[at].name ?? lastName(at) }]));
  expected.set(`node_modules/${manifest.name}`, { version: manifest.version, integrity, mayBeAbsent: false, name: manifest.name });
  return expected;
};

/**
 * The install itself, as `stage` does it after the file is fetched and checked: the staging folder's package.json and lock (written from
 * `tree`, the list pinnedTree read), `npm ci` with listen-fire's command line, then npm's record and the disk compared with the list.
 * `folder` is the staging folder, by its real path, holding `file`, the package's file as npm pack fetched it; `read` holds the bytes of
 * its package.json and npm-shrinkwrap.json as the check read them out of that file.
 * Returns { problems, placed, packages, bytes, command, packageJson, lock }; throws a Refusal when npm refuses.
 */
export async function install({ folder, file, manifest, integrity, tree, env, read }) {
  const { packageJson, lock } = stagingFiles({ manifest, file, integrity, tree });
  const whose = `${manifest.name}@${manifest.version}`;
  const { placed, command } = await ci({ folder, packageJson, lock, env, refused: (command) => `Expected npm to install ${whose} from its ${SHRINKWRAP} the way listen-fire add does (${command});` });
  const problems = [...differences({ placed, onDisk: packagesOnDisk(folder), expected: expectedOf({ manifest, integrity, tree }), whose: `${whose}'s ${SHRINKWRAP}` }), ...placedFilesDiffer({ folder, name: manifest.name, read })];
  return { problems, placed, packages: Object.keys(placed).length, bytes: bytesUnder(path.join(folder, 'node_modules')), command, packageJson, lock };
}

const PLATFORM_FIELDS = ['os', 'cpu', 'libc', 'engines'];

/** A lock with the fields `os`, `cpu`, `libc` and `engines` removed from every entry, and nothing else changed. */
export function everywhereLock(lock) {
  const copy = structuredClone(lock);
  for (const entry of Object.values(copy.packages)) for (const field of PLATFORM_FIELDS) delete entry[field];
  return copy;
}

/**
 * A second install of the same pinned list, in its own fresh folder, with the same command line, placing every package npm leaves out of the
 * first on this machine. `first` is what `install` returned; `bytes` is the module's file, written into `folder` under the same name.
 * Returns { problems, placed, command }: npm's record and the disk compared with the list, every package being allowed to be absent here
 * (the caller refuses each counted entry this install did not place), and the module's two files held byte for byte to `read`.
 */
export async function installEverywhere({ folder, file, bytes, manifest, integrity, tree, env, read, first }) {
  fs.writeFileSync(path.join(folder, file), bytes);
  // npm ci decides whether to place a package for this machine from the os, cpu, libc and engines of its LOCK entry, not from the package's
  // own package.json, so a lock without them makes npm place every pinned package wherever the check runs. The rewrite can only make npm place more of the
  // pinned files: every resolved address, integrity, version, mark and place is as the shrinkwrap wrote it, and npm holds each file to its
  // integrity. So the check reads what npm itself unpacked, not a package's file read by a tar reader of its own.
  const whose = `${manifest.name}@${manifest.version}`;
  const { placed, command } = await ci({ folder, packageJson: first.packageJson, lock: everywhereLock(first.lock), env, refused: (command) => `Expected npm to place every package ${whose}'s ${SHRINKWRAP} pins, from the same lock without the fields os, cpu, libc and engines (${command});` });
  const expected = new Map([...expectedOf({ manifest, integrity, tree })].map(([at, pinned]) => [at, { ...pinned, mayBeAbsent: true }]));
  const problems = [...differences({ placed, onDisk: packagesOnDisk(folder), expected, whose: `${whose}'s ${SHRINKWRAP}` }), ...placedFilesDiffer({ folder, name: manifest.name, read })].map((problem) => `the second install: ${problem}`);
  return { problems, placed, command };
}
