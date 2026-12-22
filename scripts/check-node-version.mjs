#!/usr/bin/env node
// Proves one Node version of one entry, for the job "node version checked". The entry has passed
// scripts/check-entry.mjs, so every value has its form. Each fact the entry gives for the version is
// compared with what this script measured or read itself:
//   1. `npm view` gives the address of the package's file; `npm pack` fetches it, unpacked nowhere.
//   2. The file's SHA-512, hashed here, is the entry's integrity. Nothing else is read before this holds.
//   3. The file is read here, strictly, as tar: no link, no path that leaves the package, no name twice, no
//      node_modules of its own. Its package.json (no field twice) names the entry's package and version, and it
//      holds npm-shrinkwrap.json. The check needs that list before npm runs, to write the staging lock from it.
//   4. Every dependency the package or a shrinkwrap entry names is a version range on the registry: no git, no
//      file or link path, no web address, no alias. Every shrinkwrap entry is a package from the registry the
//      file came from, with one sha512 integrity (scripts/install-like-listen-fire.mjs, pinnedTree).
//   5. The install listen-fire add does (the same file): the staging lock written from the shrinkwrap,
//      `npm ci` with install scripts off; what npm placed, in its record and on the disk, is the shrinkwrap, and
//      nothing else sits in any node_modules folder. The package.json and npm-shrinkwrap.json npm placed are, byte
//      for byte, the ones read in 3; so two readers of the file cannot see two packages.
//   6. Every fact but two is read from what npm placed: the name and version, engines, the install entry, the dependency
//      forms, no node_modules of its own, the hosts the package declares (lfNode) and installedBytes (within 1 percent, on the
//      check's machine (Linux, x64); another system's optional packages can make an install larger or smaller). The two are
//      `packages` and `installScripts`, counted from the shrinkwrap read out of the file in 3 (the bytes npm placed, step 5) by the
//      one rule (listedCounts in scripts/install-like-listen-fire.mjs): the number of entries under `packages` of the module's own
//      shrinkwrap: the root, which is the module itself, and every other entry not marked `dev: true`; an optional package counts,
//      whether or not npm places it on a person's machine; and the set of those counted entries flagged hasInstallScript, each written
//      name@version once, the root by the module's own name and version, sorted. A root that carries dev, optional, devOptional or peer,
//      or names another name or version than the module's package.json, is refused, and so is a placed entry marked dev: true. What npm placed is a subset of that list (step 5). A second install of the same list, in its own folder, with the
//      same command line, from the same lock with the fields os, cpu, libc and engines removed from every entry, places every pinned
//      package, those npm leaves out on this machine included; it must have placed every counted entry, with its version and
//      integrity. Every counted package, the module included, declares install scripts if and only if its shrinkwrap entry flags it,
//      read from the disk of that second install: npm unpacked it, and nothing ran.
//   7. The registry's provenance for the version: its statement is about exactly this file (the SHA-512 computed
//      here), and its signing certificate, which the publisher's job cannot write, names the entry's source and
//      revision (scripts/node-provenance.mjs). `npm audit signatures --json` must name this version as verified
//      with a provenance attestation, and find no installed package invalid or unsigned.
// The summary is Markdown in three parts with headings: what this check measured or compared; what the package itself
// declares (read from what npm unpacked, and checked against nothing the module does); and what the entry's
// author states and nothing checks. Every value in it sits inside a fenced block whose fence no value can close.
// Nothing from the package is run: npm runs with --ignore-scripts, and this script reads JSON and tar
// bytes only. npm runs with a scratch home, cache and user config, and no token.
//
//   node scripts/check-node-version.mjs <entry file> <version> [--registry <url>] [--summary <file>] [--no-signature-check]
//
// The registry is https://registry.npmjs.org/ unless named; in GitHub Actions it must be that one, and
// --no-signature-check is refused there. It is for the tests, whose loopback registry serves an answer that is
// not signed. Exit 0 when every fact holds; 1 with each difference named, and the facts as the check found them.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Refusal, caseTwinsIn, install, installEverywhere, listedCounts, npmEnvironment, npmIn, originOf, pinnedTree, placedManifest } from './install-like-listen-fire.mjs';
import { SLSA, auditCovers, provenanceFacts } from './node-provenance.mjs';

const NPM_REGISTRY = 'https://registry.npmjs.org/';
const SHRINKWRAP = 'npm-shrinkwrap.json';
// The figure is the check's own measure on the same runner each time; the margin allows for a platform's optional package.
const SIZE_MARGIN = 0.01;
const MOST_UNPACKED = 512 * 1024 * 1024;
const ACTIONS = process.env.GITHUB_ACTIONS === 'true';

// Every character outside printable ASCII is escaped, so text from a package cannot pass for other text in the log.
const shown = (value) => (JSON.stringify(value) ?? String(value)).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const listed = (items) => (items.length === 0 ? '(none)' : items.join(', '));

function usage() {
  console.error('usage: node scripts/check-node-version.mjs <entry file> <version> [--registry <url>] [--summary <file>] [--no-signature-check]');
  process.exit(2);
}
const args = process.argv.slice(2);
const positional = [];
let registry = NPM_REGISTRY;
let summaryFile;
let signatures = true;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--registry' || args[i] === '--summary') {
    if (args[i + 1] === undefined) usage();
    if (args[i] === '--registry') registry = args[i + 1].replace(/\/?$/, '/');
    else summaryFile = args[i + 1];
    i += 1;
  } else if (args[i] === '--no-signature-check') signatures = false;
  else positional.push(args[i]);
}
if (positional.length !== 2) usage();
const [entryFile, version] = positional;
if (ACTIONS && registry !== NPM_REGISTRY) {
  console.error(`Expected the npm registry, ${NPM_REGISTRY}, in GitHub Actions; found --registry ${registry}.`);
  process.exit(1);
}
if (ACTIONS && !signatures) {
  console.error('Expected no --no-signature-check in GitHub Actions; found it. It is for the tests, whose registry serves an answer nobody signed.');
  process.exit(1);
}

const entry = JSON.parse(fs.readFileSync(entryFile, 'utf8'));
const facts = entry.node?.versions?.[version];
if (facts === undefined) {
  console.error(`Expected ${entryFile} to list ${shown(version)} in "node.versions"; found no such version.`);
  process.exit(1);
}
const written = entry.role === undefined ? entry.name : `${entry.role}=${entry.name}`;
const pkg = entry.node.package;
const start = entry.node.start;
const spec = `${pkg}@${version}`;
const who = `${written} ${version}`;

/** The JSON text's first key named twice in one object, or undefined. JSON.parse keeps the last, and a reader may keep the first. */
function twice(text) {
  const stack = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const top = stack.at(-1);
      if (top !== undefined && top !== 'list' && top.key) {
        const key = JSON.parse(text.slice(i, j + 1));
        if (top.keys.has(key)) return key;
        top.keys.add(key);
        top.key = false;
      }
      i = j;
    } else if (c === '{') stack.push({ keys: new Set(), key: true });
    else if (c === '[') stack.push('list');
    else if (c === '}' || c === ']') stack.pop();
    else if (c === ',' && stack.at(-1) !== 'list' && stack.length > 0) stack.at(-1).key = true;
  }
  return undefined;
}
function strictJson(bytes, what, of = spec) {
  const text = bytes.toString('utf8');
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Refusal(`the file of ${of} holds a ${what} JSON cannot read (${shown(error.message)})`);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Refusal(`the file of ${of} holds a ${what} that is not a JSON object`);
  const key = twice(text);
  if (key !== undefined) throw new Refusal(`the file of ${of}: its ${what} names the field ${shown(key)} twice, so two readers may read two values`);
  return value;
}

/**
 * The package's file read as npm unpacks it, strictly: a gzipped tar of plain files and folders under one top folder, which npm strips.
 * Returns the files by their path inside the package. A link, a device, a path that leaves the package, a name twice, an entry of its own
 * node_modules, or a size in a form this reader does not take, is refused.
 */
function readPackage(bytes, of = spec) {
  let tar;
  try {
    tar = zlib.gunzipSync(bytes, { maxOutputLength: MOST_UNPACKED });
  } catch (error) {
    throw new Refusal(`the file of ${of} is not a gzipped tar this check can read (${shown(error.message)})`);
  }
  const text = (from, to) => tar.subarray(from, to).toString('utf8').split('\0')[0];
  const files = new Map();
  let top;
  let longName;
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) break;
    const sizeText = text(at + 124, at + 136).trim();
    if (!/^[0-7]+$/.test(sizeText)) throw new Refusal(`the file of ${of} has a tar entry whose size is not an octal number`);
    const size = parseInt(sizeText, 8);
    const body = tar.subarray(at + 512, at + 512 + size);
    if (body.length !== size) throw new Refusal(`the file of ${of} has a tar entry that runs past the end of the file`);
    const type = String.fromCharCode(header[156]);
    const ustar = text(at + 257, at + 262) === 'ustar';
    const prefix = ustar ? text(at + 345, at + 500) : '';
    const name = longName ?? (prefix === '' ? text(at, at + 100) : `${prefix}/${text(at, at + 100)}`);
    longName = undefined;
    at += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      longName = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(body.toString('utf8'))?.[1];
      continue;
    }
    if (type === 'L') {
      longName = body.toString('utf8').split('\0')[0];
      continue;
    }
    if (type === 'g') continue;
    if (!['0', '\0', '5'].includes(type)) throw new Refusal(`the file of ${of} holds ${shown(name)} as a link or a device (tar type ${shown(type)}); a package holds plain files and folders`);
    const parts = name.replace(/\/$/, '').split('/');
    if (name.startsWith('/') || name.includes('\\') || parts.some((part) => part === '' || part === '.' || part === '..')) throw new Refusal(`the file of ${of} holds the path ${shown(name)}, which leaves the package or is not plain`);
    top ??= parts[0];
    if (parts[0] !== top) throw new Refusal(`the file of ${of} holds ${shown(name)} outside its top folder ${shown(top)}`);
    const inside = parts.slice(1).join('/');
    if (parts[1] === 'node_modules') throw new Refusal(`the file of ${of} carries its own node_modules (${shown(name)}); listen-fire installs only the packages its ${SHRINKWRAP} pins`);
    if (type === '5' || inside === '') continue;
    if (files.has(inside)) throw new Refusal(`the file of ${of} holds ${shown(inside)} twice; npm keeps one and a reader may keep the other`);
    files.set(inside, body);
  }
  return files;
}

// A dependency named by a version range on the registry; anything with ":" or "/" is git, a path, a web address or an alias,
// and npm reads one that starts with "." as a path and one that ends in a tar name as a file.
const isRegistryForm = (range) => /^[^:/\\]*$/.test(range) && !range.trim().startsWith('.') && !/\.(?:tgz|tar|tar\.gz)$/i.test(range.trim());
function dependencyForms(manifest, shrinkwrap) {
  const named = [[`${spec}'s package.json`, manifest], ...Object.entries(shrinkwrap.packages ?? {}).filter(([at]) => at !== '').map(([at, fields]) => [`${spec}'s ${SHRINKWRAP} entry ${at}`, fields])];
  for (const [whose, fields] of named) {
    for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
      for (const [name, range] of Object.entries(fields?.[field] ?? {})) {
        if (typeof range !== 'string' || !isRegistryForm(range)) throw new Refusal(`${whose} names its dependency ${name} as ${shown(range)}, which is not a version range on the registry: git, a file or link path, a web address and an alias are each refused before npm runs`);
      }
    }
  }
  for (const field of ['bundleDependencies', 'bundledDependencies']) {
    const value = manifest[field];
    if (value !== undefined && value !== false && !(Array.isArray(value) && value.length === 0)) throw new Refusal(`${spec}'s package.json names ${field}, so it would carry packages its ${SHRINKWRAP} cannot pin`);
  }
}

/**
 * What a package's own files declare as install scripts, as npm and listen-fire's declares_install_script count them: a preinstall,
 * install or postinstall script in its package.json, or a binding.gyp at its root (npm builds one with node-gyp when no install script
 * is named, and listen-fire counts a binding.gyp whatever the scripts say). Each is named, for the refusal.
 */
function ownInstallScripts(manifest, hasBindingGyp) {
  const scripts = manifest?.scripts;
  const named = ['preinstall', 'install', 'postinstall'].filter((name) => typeof scripts?.[name] === 'string').map((name) => `its package.json names ${name}`);
  if (hasBindingGyp) named.push('it holds a binding.gyp, which npm builds with node-gyp');
  return named;
}

/** The SLSA provenance the registry holds for the version, { statement, bundle }; undefined when it holds none. */
async function provenanceOf(dist, origin) {
  const address = dist.attestations?.url;
  if (typeof address !== 'string') return undefined;
  if (originOf(address) !== origin) throw new Refusal(`the registry gives ${shown(address)} as the address of ${spec}'s provenance, which is not on the registry its file came from (${origin})`);
  const answer = await fetch(address, { redirect: 'error', signal: AbortSignal.timeout(30000) });
  if (answer.status === 404) return undefined;
  if (answer.status !== 200) throw new Refusal(`the registry answered ${answer.status} for ${spec}'s provenance at ${shown(address)}`);
  const body = await answer.json();
  const slsa = (body.attestations ?? []).filter((attestation) => attestation?.predicateType === SLSA);
  if (slsa.length === 0) return undefined;
  if (slsa.length > 1) throw new Refusal(`the registry holds ${slsa.length} provenance statements for ${spec}; one is expected`);
  try {
    return { statement: JSON.parse(Buffer.from(slsa[0].bundle.dsseEnvelope.payload, 'base64').toString('utf8')), bundle: slsa[0].bundle };
  } catch {
    throw new Refusal(`the registry's provenance statement for ${spec} is not an in-toto statement this check can read`);
  }
}

// A Node package declares the hosts it reaches in its package.json, as `lfNode`: exactly one of `reaches`, a list of hosts written as a
// WebAssembly module's lf.reaches is, or `reachesAnyHost: true`. listen-fire's module export writes it.
function declaredHosts(manifest) {
  const block = manifest.lfNode;
  const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  if (!isObject(block)) return { problem: `${spec}'s package.json has no "lfNode" block, so the package declares no hosts: a Node package says which hosts it reaches ({ "reaches": [...] }) or that it may reach any host ({ "reachesAnyHost": true })` };
  const keys = Object.keys(block);
  const named = Object.hasOwn(block, 'reaches');
  const any = Object.hasOwn(block, 'reachesAnyHost');
  if (named === any || keys.some((key) => key !== 'reaches' && key !== 'reachesAnyHost')) return { problem: `${spec}'s package.json "lfNode" holds ${shown(keys)}; expected exactly one of "reaches" and "reachesAnyHost"` };
  if (any) return block.reachesAnyHost === true ? { anyHost: true } : { problem: `${spec}'s package.json "lfNode.reachesAnyHost" is ${shown(block.reachesAnyHost)}; expected true` };
  const ok = Array.isArray(block.reaches) && block.reaches.length > 0 && block.reaches.every((host) => typeof host === 'string' && /^[\x21-\x7e]{1,253}$/.test(host));
  return ok ? { hosts: [...block.reaches] } : { problem: `${spec}'s package.json "lfNode.reaches" is ${shown(block.reaches)}; expected a list of at least one host` };
}

const differs = [];
const found = { integrity: undefined, engines: undefined, packages: undefined, installedBytes: undefined, installScripts: undefined, source: undefined, revision: undefined };
// The summary's three parts: what this check measured or compared; what the package itself declares, read from what npm unpacked and checked
// against nothing the module does; and what the entry's author states and nothing checks.
const measured = [];
const declares = [];
const stated = [];
let hostsCompared = false;
let signed = 'nothing: the signature step did not run (--no-signature-check)';
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'lf-node-version-check-'));
let status = 1;
try {
  const env = npmEnvironment(path.join(scratch, 'home'), { registry, 'fetch-retries': 2, 'fetch-retry-mintimeout': 2000, 'fetch-retry-maxtimeout': 10000, 'update-notifier': false });
  // npm and anything it starts get none of the files through which a step writes its summary, outputs, environment and path.
  for (const key of ['GITHUB_STEP_SUMMARY', 'GITHUB_OUTPUT', 'GITHUB_ENV', 'GITHUB_PATH', 'GITHUB_STATE']) delete env[key];
  fs.mkdirSync(path.join(scratch, 'staging'));
  const folder = fs.realpathSync(path.join(scratch, 'staging'));
  const npmJson = async (npmArgs) => {
    const ran = await npmIn(npmArgs, folder, env);
    if (ran.status !== 0) throw new Refusal(`${ran.output.trimEnd()}\nExpected \`npm ${npmArgs.join(' ')}\` to answer; it stopped with exit ${ran.status}, as above`);
    try {
      return JSON.parse(ran.stdout);
    } catch {
      throw new Refusal(`\`npm ${npmArgs[0]}\` printed no JSON`);
    }
  };

  // 1, 2. The file, and its own checksum.
  const dist = await npmJson(['view', spec, 'dist', '--json']);
  const origin = originOf(dist?.tarball ?? '');
  if (origin === undefined) throw new Refusal(`the registry gives ${shown(dist?.tarball)} as the address of ${spec}, which is not an https address`);
  if (origin !== originOf(registry)) throw new Refusal(`the registry gives ${shown(dist?.tarball)} as the address of ${spec}, which is not on the registry the check asked (${registry})`);
  const packed = await npmJson(['pack', spec, '--pack-destination', folder, '--json', '--ignore-scripts']);
  const file = packed?.[0]?.filename ?? '';
  if (file === '' || file.startsWith('.') || /[/\\]/.test(file) || !file.endsWith('.tgz')) throw new Refusal(`\`npm pack\` named ${shown(file)} as the file it wrote`);
  const bytes = fs.readFileSync(path.join(folder, file));
  const sha512 = crypto.createHash('sha512').update(bytes).digest();
  found.integrity = `sha512-${sha512.toString('base64')}`;
  if (found.integrity !== facts.integrity) throw new Refusal(`npm fetched ${spec}, and its file's SHA-512 is ${found.integrity}, but the entry records ${facts.integrity}. Nothing from it was installed`);

  // 3, 4. The file read strictly, before npm installs anything: the list the staging lock is written from.
  const files = readPackage(bytes);
  if (!files.has('package.json')) throw new Refusal(`the file of ${spec} holds no package.json`);
  const read = strictJson(files.get('package.json'), 'package.json');
  if (read.name !== pkg || read.version !== version) throw new Refusal(`the package.json inside the file of ${spec} names ${shown(read.name)}@${shown(read.version)}`.replace(/"/g, ''));
  if (!files.has(SHRINKWRAP)) throw new Refusal(`${spec} holds no ${SHRINKWRAP}, so the packages under it are not fixed by its version`);
  const shrinkwrap = strictJson(files.get(SHRINKWRAP), SHRINKWRAP);
  dependencyForms(read, shrinkwrap);
  for (const [at, fields] of Object.entries(shrinkwrap.packages ?? {})) {
    // An entry's "name" is an alias: npm would put another registry package at this place.
    if (at !== '' && fields?.name !== undefined && fields.name !== at.split('node_modules/').at(-1)) throw new Refusal(`${spec}'s ${SHRINKWRAP} entry ${at} names the package ${shown(fields.name)}, another package than its place; an alias is refused before npm runs`);
  }
  const tree = pinnedTree({ shrinkwrap, manifest: read, registry: dist.tarball });
  // The one rule (listedCounts): the root, which is the module itself, and every other entry not marked dev: true; the install script list
  // the set of those counted entries flagged hasInstallScript. A root that is missing, marked, or not the module is refused here, before npm runs.
  const counted = listedCounts(shrinkwrap, read);

  // 5. The install listen-fire add does, and the two files npm placed held byte for byte to the ones read above.
  const done = await install({ folder, file, manifest: read, integrity: found.integrity, tree, env, read: { 'package.json': files.get('package.json'), [SHRINKWRAP]: files.get(SHRINKWRAP) } });
  for (const problem of done.problems) differs.push(`what npm placed differs from ${spec}'s ${SHRINKWRAP}: ${problem}`);
  fs.mkdirSync(path.join(scratch, 'everywhere'));
  const everywhere = fs.realpathSync(path.join(scratch, 'everywhere'));
  const second = await installEverywhere({ folder: everywhere, file, bytes, manifest: read, integrity: found.integrity, tree, env, read: { 'package.json': files.get('package.json'), [SHRINKWRAP]: files.get(SHRINKWRAP) }, first: done });
  for (const problem of second.problems) differs.push(`what npm placed differs from ${spec}'s ${SHRINKWRAP}: ${problem}`);
  // On a disk that ignores letter case one of two such paths is all a person gets, and the check's disk would show both.
  for (const [place, record] of Object.entries(second.placed)) {
    if (place === '' || record.link === true || !fs.existsSync(path.join(everywhere, place))) continue;
    const label = `${record.name ?? place.split('node_modules/').at(-1)}@${record.version}`;
    for (const [one, other] of caseTwinsIn(path.join(everywhere, place))) differs.push(`${label} at ${place} holds ${shown(one)} and ${shown(other)}, two paths a disk that ignores letter case and Unicode form keeps as one file (as on macOS and Windows), so the check's disk does not show what a person gets`);
  }

  // 6. Every fact from what npm placed.
  const packageFolder = path.join(folder, 'node_modules', pkg);
  const placedBytes = (name) => {
    try {
      return fs.readFileSync(path.join(packageFolder, name));
    } catch {
      throw new Refusal(`npm placed no ${name} in node_modules/${pkg}`);
    }
  };
  const manifest = strictJson(placedBytes('package.json'), 'package.json npm placed');
  if (manifest.name !== pkg || manifest.version !== version) differs.push(`the package.json npm placed names ${shown(manifest.name)}@${shown(manifest.version)}, not ${spec}`);
  dependencyForms(manifest, strictJson(placedBytes(SHRINKWRAP), `${SHRINKWRAP} npm placed`));
  if (fs.existsSync(path.join(packageFolder, 'node_modules'))) differs.push(`the package npm unpacked carries its own node_modules (node_modules/${pkg}/node_modules); listen-fire installs only the packages its ${SHRINKWRAP} pins`);
  const placed = Object.entries(done.placed).map(([at, record]) => ({ at, name: record.name ?? at.split('node_modules/').at(-1), version: record.version, record }));
  found.engines = manifest.engines?.node;
  if (found.engines !== facts.engines) differs.push(`engines is ${shown(facts.engines)}, and the package's engines.node is ${shown(found.engines)}`);
  // What npm placed is held to the counted list above (`done.problems`): a subset of it, with each pinned package.
  found.packages = counted.packages;
  if (found.packages !== facts.packages) differs.push(`packages is ${facts.packages}, and the ${SHRINKWRAP} of ${spec} lists ${found.packages} entries under packages: the root, which is the module itself, and every other entry not marked dev: true; an optional package counts, whether or not npm places it on a person's machine`);
  found.installedBytes = done.bytes;
  if (Math.abs(facts.installedBytes - done.bytes) > done.bytes * SIZE_MARGIN) differs.push(`installedBytes is ${facts.installedBytes}, and the check's install put ${done.bytes} bytes on the disk on the check's machine (Linux, x64): more than 1 percent apart; another system's optional packages can make an install larger or smaller`);
  // The list's install scripts are the shrinkwrap's own flags, so each counted entry's flag is held to the package itself, read from the
  // disk of the second install, which placed every pinned package: it declares install scripts if and only if its shrinkwrap entry has
  // hasInstallScript: true. An entry the second install did not place, with its version and integrity, is refused by name.
  const leftOut = [];
  for (const [at, pinned] of counted.entries) {
    const place = at === '' ? `node_modules/${pkg}` : at;
    const label = at === '' ? spec : `${pinned.name ?? at.split('node_modules/').at(-1)}@${pinned.version}`;
    const record = second.placed[place];
    const integrity = at === '' ? found.integrity : pinned.integrity;
    const version = at === '' ? read.version : pinned.version;
    if (record === undefined || record.version !== version || record.integrity !== integrity || !fs.existsSync(path.join(everywhere, place, 'package.json'))) {
      differs.push(`${label} at ${place}: npm could not be made to place it, so it cannot be read (a second install, from a lock without os, cpu, libc and engines, did not place it with the version and integrity the ${SHRINKWRAP} of ${spec} pins)`);
      continue;
    }
    const placedHere = done.placed[place] !== undefined;
    if (!placedHere) leftOut.push(label);
    const declared = ownInstallScripts(placedManifest(everywhere, place), fs.existsSync(path.join(everywhere, place, 'binding.gyp')));
    const elsewhere = placedHere ? '' : '; npm leaves it out of an install on this machine, and the second install placed it to be read';
    if (declared.length > 0 && pinned.hasInstallScript !== true) differs.push(`${label} at ${place} declares an install script, and the ${SHRINKWRAP} of ${spec} does not flag it (hasInstallScript): ${declared.join(', ')}${elsewhere}`);
    if (declared.length === 0 && pinned.hasInstallScript === true) differs.push(`the ${SHRINKWRAP} of ${spec} flags ${label} at ${place} as declaring an install script (hasInstallScript), and its own package.json names no preinstall, install or postinstall and it holds no binding.gyp${elsewhere}`);
  }
  found.installScripts = counted.installScripts;
  if (JSON.stringify(found.installScripts) !== JSON.stringify(facts.installScripts)) differs.push(`installScripts is ${listed(facts.installScripts)}, and the ${SHRINKWRAP} of ${spec} flags an install script (hasInstallScript, not run) for ${listed(found.installScripts)}: the set of the counted entries it flags, each written once`);
  const startAt = path.join(packageFolder, start);
  const startOk = (() => {
    try {
      return fs.lstatSync(startAt).isFile() && fs.realpathSync(startAt).startsWith(fs.realpathSync(packageFolder) + path.sep);
    } catch {
      return false;
    }
  })();
  if (!startOk) differs.push(`the install entry ${start} is not a file in the installed package`);
  const declared = declaredHosts(manifest);
  let hostsLine;
  if (declared.problem !== undefined) {
    differs.push(declared.problem);
    hostsLine = '(the package declares none)';
  } else if (declared.anyHost) {
    if (entry.reachesAnyHost === undefined) differs.push(`${spec}'s package declares it may reach any host (lfNode.reachesAnyHost), and the entry gives no "reachesAnyHost"`);
    if (entry.hosts.length > 0) differs.push(`${spec}'s package declares no list of hosts (lfNode.reachesAnyHost), and the entry lists ${JSON.stringify(entry.hosts)}`);
    hostsLine = 'ANY host: the package declares lfNode.reachesAnyHost, as the entry says';
    hostsCompared = true;
  } else {
    if (JSON.stringify([...declared.hosts].sort()) !== JSON.stringify([...entry.hosts].sort())) differs.push(`hosts is ${JSON.stringify(entry.hosts)}, and the package declares lfNode.reaches ${JSON.stringify(declared.hosts)}`);
    if (entry.reachesAnyHost !== undefined) differs.push(`${spec}'s package declares the hosts it reaches (lfNode.reaches), and the entry says it may reach any host`);
    hostsLine = `${listed(declared.hosts.map(shown))}: the package declares them in lfNode.reaches, as the entry lists them`;
    hostsCompared = true;
  }

  // 7. Provenance, from the certificate, and the signatures.
  const purl = `pkg:npm/${pkg.replace('@', '%40')}@${version}`;
  const provenance = await provenanceOf(dist, origin);
  if (provenance === undefined) {
    differs.push(`the npm registry holds no provenance statement for ${spec}, so nothing says which repository and commit it was built from`);
  } else {
    const facts7 = provenanceFacts({ ...provenance, purl, sha512: sha512.toString('hex') });
    for (const problem of facts7.problems) differs.push(`npm's provenance for ${spec}: ${problem}`);
    found.source = facts7.repository;
    found.revision = facts7.commit;
    if (found.source !== undefined && found.source !== facts.source) differs.push(`the signing certificate of npm's provenance for ${spec} names the repository ${shown(found.source).replace(/"/g, '')}, and the entry gives ${facts.source}`);
    if (found.revision !== undefined && found.revision !== facts.revision) differs.push(`the signing certificate of npm's provenance for ${spec} names the commit ${shown(found.revision).replace(/"/g, '')}, and the entry gives ${facts.revision}`);
  }
  let signatureLine = 'not checked: --no-signature-check';
  if (signatures) {
    // The staging folder names the module by its local file, as listen-fire's does, and npm audits only what came from a registry.
    // So the audit reads a copy whose records name the module by its version and its registry address. npm reads; nothing runs.
    const audited = path.join(scratch, 'audited');
    fs.cpSync(folder, audited, { recursive: true, verbatimSymlinks: true });
    const byRegistry = (at, change) => {
      const text = JSON.parse(fs.readFileSync(path.join(audited, at), 'utf8'));
      change(text);
      fs.writeFileSync(path.join(audited, at), `${JSON.stringify(text, null, 2)}\n`);
    };
    const top = `node_modules/${pkg}`;
    byRegistry('package.json', (text) => (text.dependencies = { [pkg]: version }));
    byRegistry('package-lock.json', (text) => {
      text.packages[''].dependencies = { [pkg]: version };
      text.packages[top].resolved = dist.tarball;
    });
    byRegistry('node_modules/.package-lock.json', (text) => {
      if (text.packages?.[top] !== undefined) text.packages[top].resolved = dist.tarball;
    });
    const audit = await npmIn(['audit', 'signatures', '--json', '--include-attestations'], audited, env);
    const gaps = auditCovers(audit, { name: pkg, version });
    for (const gap of gaps) differs.push(`\`npm audit signatures --json --include-attestations\`: ${gap}`);
    if (gaps.length > 0) differs.push(`\`npm audit signatures\` said: ${audit.output.trim().split('\n').slice(-5).join(' / ')}`);
    if (gaps.length === 0) signed = `each installed package's registry signature, and that the provenance statement for ${spec} is signed by a Sigstore certificate, entered in its public log, about this file`;
    else signed = 'nothing: npm audit signatures did not name this version as verified';
    signatureLine = gaps.length === 0 ? `npm audit signatures names ${spec} as verified, with a provenance attestation, and found no installed package invalid or unsigned` : 'NOT verified: npm audit signatures did not name this version as verified';
  }

  declares.push(
    `needs              node ${found.engines}, npm 10 or later`,
    `hosts              ${hostsLine}. Nothing limits the module to these hosts: it can reach any address.`,
  );
  measured.push(
    `kind               Node module, the npm package ${spec}`,
    `installs           ${placed.length} packages on the check's machine (Linux, x64); the entry counts ${facts.packages}: ${placed.map(({ name, version: v }) => `${name}@${v}`).sort().join(', ')}`,
    `installed size     ${done.bytes} bytes on the check's machine (Linux, x64); another system's optional packages can make an install larger or smaller`,
    `install scripts not run  ${listed(found.installScripts)}`,
    `placed to be read  ${listed([...new Set(leftOut)].sort())}: pinned packages npm leaves out of an install on this machine, placed by a second install from the same lock without its os, cpu, libc and engines fields, and read from its disk`,
    `source             ${found.source ?? '(none read)'} at ${found.revision ?? '(none read)'}: the signing certificate of npm's provenance statement`,
    `signatures         ${signatureLine}`,
    `install            ${done.command}`,
    'limits             listen-fire does not limit what it does: it can reach any address, read and write any file its user can, and start other programs.',
  );
  status = differs.length === 0 ? 0 : 1;
} catch (error) {
  if (!(error instanceof Refusal)) throw error;
  differs.push(error.message);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
// On every run, whatever stopped it: what npm verified, and what nothing here verifies.
measured.push(`verified by npm: ${signed}; not verified by this check: that npm's verification ties the certificate to the GitHub repository it names (the check reads that repository and commit from the certificate's own fields), and that the code at that commit does what its source says.`);
stated.push(`source link        ${shown(entry.source)}`);
if (!hostsCompared && entry.hosts.length > 0) stated.push(`hosts              ${listed(entry.hosts.map(shown))} (not compared with the package)`);
if (entry.reachesAnyHost !== undefined) stated.push(`why any host       ${shown(entry.reachesAnyHost)}`);
if (entry.holdsKey !== undefined) stated.push(`holds a key        ${shown(entry.holdsKey)}`);

const first = `${who} is a Node module, not a WebAssembly component.`;
for (const line of [first, ...measured]) console.log(line);
for (const line of declares) console.log(`the package declares, and nothing checks against what the module does: ${line}`);
for (const line of stated) console.log(`the entry's author states, and nothing checks: ${line}`);
if (differs.length > 0) {
  for (const line of differs) console.error(`failed: ${line}`);
  // Only once the install ran are the facts the check's own; before that, a fact it could not measure would be the entry's.
  if (found.packages !== undefined) {
    console.error(`Write the facts of ${version} as the check found them:`);
    console.error(JSON.stringify(Object.fromEntries(Object.entries(found).map(([field, value]) => [field, value ?? facts[field]])), null, 2));
  }
  console.error(`== FAILED: ${who}: ${differs.length} of its facts are not what the check measured or read`);
} else {
  console.log(`== ${who}: every fact the check can measure is what it measured or read; the entry's other statements are its author's`);
}

/** Lines inside a fenced block whose fence is longer than any run of backticks in them, so no line can close it. */
function fenced(lines) {
  const longest = Math.max(0, ...lines.map((line) => Math.max(0, ...(line.match(/`+/g) ?? []).map((run) => run.length))));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return [`${fence}text`, ...lines, fence];
}
if (summaryFile !== undefined) {
  const parts = [
    '### What this check measured or compared',
    '',
    ...fenced([first, ...measured, ...differs.flatMap((line) => `failed: ${line}`.split('\n'))]),
    '',
    '### What the package itself declares (read from what npm unpacked; nothing checks these against what the module does)',
    '',
    ...fenced(declares.length > 0 ? declares : ['(the check stopped before it read them)']),
    '',
    "### What the entry's author states, and nothing checks",
    '',
    ...fenced(stated),
  ];
  fs.writeFileSync(summaryFile, `${parts.join('\n')}\n`);
}
process.exitCode = status;
