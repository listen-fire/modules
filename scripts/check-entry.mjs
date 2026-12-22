#!/usr/bin/env node
// Checks one entry of the list on its own, with no program and no network:
// its path, its fields, and the way it is written. With --was, it also
// compares the entry with the same file at the base commit: a version listed
// there keeps its checksum and stays, and the name does not change. With
// --history, a version or an entry that was listed before and removed stays
// removed.
//
//   node scripts/check-entry.mjs <folder that holds list/> <entry path> [--was <the entry at the base commit>]
//        [--history <file read-change.mjs wrote>] [--by-maintainer] [--allow-this-machine]
//
// An entry's address names a registry on the internet by a public domain name:
// never this machine, never an IP address, and never a name whose last label
// is kept for names that are not public (NOT_PUBLIC below).
// --allow-this-machine lets an address on this machine through, for
// scripts/against-local-engine.sh and its local registry. Only that proof passes it; the workflow never does.
//
// Each failure goes to stderr and says what was expected and what was found,
// and the exit code is 1. On success it prints one JSON object to stdout for
// scripts/check-pull-request.sh:
//   name        the module's name as written: with its role in front when the entry has one (limiter=@acme/postgres)
//   role        the entry's role, or null
//   prove       what to give `listen-fire add`, each with --yes: "<name>@<version>", or "<name>" for the newest
//   added       the versions the change adds
//   review      a sentence for each change a reviewer must read
//   maintainer  a sentence for each change only a maintainer makes: a version removed, restored, or given another checksum
//   node        only for an entry with a "node" block: {package, start, prove}, where prove lists the Node versions
//               the job "node version checked" proves (scripts/check-node-version.sh). A listen-fire release before
//               the Node kind cannot install one, so none of them is in "prove".
// An entry may hold a "node" block, the versions published as an npm package that runs as a Node process, each with
// the facts that job proves, and "holdsKey", a sentence. With "node", "address" and "versions" may both be left out.
// With --by-maintainer, those changes are reported in "maintainer" and do not
// fail: a maintainer removes a harmful release, or restores one, by hand.
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROLES } from './roles.mjs';

// The program reads at most this much of an entry.
const MOST_BYTES = 64 * 1024;
const FIELDS = ['name', 'role', 'address', 'hosts', 'reachesAnyHost', 'holdsKey', 'source', 'versions', 'node'];
const OPTIONAL = ['role', 'reachesAnyHost', 'holdsKey', 'node'];
// With a "node" block, "address" and "versions" may both be left out: the module publishes no component.
const COMPONENT = ['address', 'versions'];
const NODE_FIELDS = ['package', 'start', 'versions'];
// The facts of a Node version, as the check measured or read them; the job "node version checked" proves each one.
const NODE_FACTS = ['integrity', 'engines', 'packages', 'installedBytes', 'installScripts', 'source', 'revision'];
// A reason is 1 to this many characters, as the engine reads lf.reachesAnyHost.
const MOST_REASON = 300;
const PART = '[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?';
const NAME = new RegExp(`^@${PART}/${PART}$`);
// A name that carries its role in front, as a command writes it: `limiter=@acme/postgres`.
const NAME_WITH_ROLE = new RegExp(`^[a-z]+=@${PART}/${PART}$`);
const LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const REGISTRY = new RegExp(`^(?:${LABEL}(?:\\.${LABEL})*|\\[::1\\])(?::[0-9]+)?$`);
// A domain name's last label starts with a letter. Without one, a resolver may read the name as an IP address (127.1, 0x7f.1).
const DOMAIN = new RegExp(`^(?:${LABEL}\\.)+[a-z](?:[a-z0-9-]*[a-z0-9])?$`);
const THIS_MACHINE = /^(?:localhost|.+\.localhost|127(?:\.(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])){3}|\[::1\])$/;
// Last labels kept for names that are not public: a resolver may answer them with this machine or its network.
const NOT_PUBLIC = /\.(?:localhost|localdomain|local|internal|lan|home|test|example|invalid)$/;
// A host as listen-fire reads one in a manifest's "reaches" (is_host_name in the engine's crates/lf/src/installed.rs):
// at most 253 characters, in labels of 1 to 63 lower case ASCII letters, digits and "-", none starting or ending with "-".
const HOST = /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const REPOSITORY = new RegExp(`^${PART}(?:/${PART})*$`);
// A registry tag cannot hold `+`, so a version with build data cannot be published.
const NUMBER = '(?:0|[1-9][0-9]*)';
const IDENTIFIER = '(?:0|[1-9][0-9]*|[0-9]*[A-Za-z-][0-9A-Za-z-]*)';
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${IDENTIFIER}(?:\\.${IDENTIFIER})*)?$`);
// The longest name and version the list takes: npm's limit on a package name, and room for any prerelease a release uses.
// They bound the list of Node jobs scripts/check-pull-request.sh hands the workflow, far inside GitHub's limit on a job's output.
const MOST_NAME = 214;
const MOST_VERSION = 64;
const isVersion = (text) => VERSION.test(text);
const isNodeVersion = (text) => text.length <= MOST_VERSION && VERSION.test(text);
const CHECKSUM = /^sha256:[0-9a-f]{64}$/;
// npm's rules for a published package name, as listen-fire reads one (is_package_name in crates/lf/src/node_module.rs).
const NPM_PART = '[a-z0-9][a-z0-9._~-]*';
const NPM_NAME = new RegExp(`^(?:@${NPM_PART}/)?${NPM_PART}$`);
const isPackageName = (text) => typeof text === 'string' && text.length <= 214 && NPM_NAME.test(text);
// The install entry is a file directly inside the package, never a path (is_install_entry).
const INSTALL_ENTRY = /^[A-Za-z0-9][A-Za-z0-9._-]*\.yaml$/;
// npm's integrity of a package file: sha512- and the base64 of 64 bytes, in the one spelling npm writes (is_integrity).
function isIntegrity(text) {
  if (typeof text !== 'string' || !text.startsWith('sha512-')) return false;
  const encoded = text.slice('sha512-'.length);
  const bytes = Buffer.from(encoded, 'base64');
  return bytes.length === 64 && bytes.toString('base64') === encoded;
}
// A Node version range as engines.node states it: comparators joined by spaces, alternatives by "||", each comparator with its operator (Engines::parse).
const COMPARATOR = /^(?:>=|<=|>|<|=|\^|~)(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?)?)?$/;
const isEngines = (text) => typeof text === 'string' && text.split('||').every((alternative) => {
  const comparators = alternative.trim().split(/\s+/).filter((part) => part !== '');
  return comparators.length > 0 && comparators.every((comparator) => COMPARATOR.test(comparator));
});
// The commit a provenance statement names, whole: a short form could be made to match another commit.
const COMMIT = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const isLink = (text) => {
  try {
    return typeof text === 'string' && new URL(text).protocol === 'https:' && text.startsWith('https://') && /^[\x21-\x7e]+$/.test(text);
  } catch {
    return false;
  }
};
// A sentence is blank as listen-fire's reader counts it: Rust white space (JavaScript's, plus U+0085) or U+FEFF throughout.
const isBlank = (text) => /^[\s\u0085\uFEFF]*$/.test(text);
const isSentence = (text) => typeof text === 'string' && !isBlank(text) && [...text].length <= MOST_REASON;

// Every character outside printable ASCII is escaped, so text from an entry cannot pass for other text in the log.
const shown = (value) => (JSON.stringify(value) ?? String(value)).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function usage() {
  console.error('usage: node scripts/check-entry.mjs <folder that holds list/> <entry path> [--was <the entry at the base commit>] [--history <file>] [--by-maintainer] [--allow-this-machine]');
  process.exit(2);
}

const args = process.argv.slice(2);
const positional = [];
let was;
let historyFile;
let byMaintainer = false;
let allowThisMachine = false;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--was' || args[i] === '--history') {
    const value = args[i + 1];
    if (value === undefined) usage();
    if (args[i] === '--was') was = value;
    else historyFile = value;
    i += 1;
  } else if (args[i] === '--by-maintainer') {
    byMaintainer = true;
  } else if (args[i] === '--allow-this-machine') {
    allowThisMachine = true;
  } else {
    positional.push(args[i]);
  }
}
if (positional.length !== 2) usage();
const [folder, path] = positional;
const file = join(folder, path);

const failures = [];
const fail = (text) => failures.push(text);
function stop() {
  for (const text of failures) console.error(`${path}: ${text}`);
  process.exit(1);
}

let stat;
try {
  stat = lstatSync(file);
} catch {
  fail('Expected an entry file here; found nothing.');
  stop();
}
if (!stat.isFile()) {
  fail('Expected a plain file; found a link, a folder or something else. The list holds only plain JSON files.');
  stop();
}
if (stat.size > MOST_BYTES) {
  fail(`Expected at most ${MOST_BYTES} bytes, which is all listen-fire reads of an entry; found ${stat.size}.`);
  stop();
}
const text = readFileSync(file, 'utf8');
let entry;
try {
  entry = JSON.parse(text);
} catch (error) {
  fail(`Expected JSON; found text JSON cannot read (${shown(error.message)}).`);
  stop();
}
if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
  fail(`Expected a JSON object; found ${shown(entry)}.`);
  stop();
}

for (const field of Object.keys(entry)) {
  if (FIELDS.includes(field)) continue;
  // A field that differs from "reachesAnyHost" only in case or "_" or "-" is a slip, and the engine would ignore it.
  const slip = field.replace(/[_-]/g, '').toLowerCase() === 'reachesanyhost' ? ` The field that lets a module reach hosts it cannot name is spelled "reachesAnyHost".` : '';
  fail(`Expected only the fields ${FIELDS.join(', ')}; found ${shown(field)} too.${slip}`);
}
const hasNode = 'node' in entry;
const hasComponent = !hasNode || COMPONENT.some((field) => field in entry);
for (const field of FIELDS.filter((field) => !OPTIONAL.includes(field) && (hasComponent || !COMPONENT.includes(field)))) {
  if (!(field in entry)) {
    if (hasNode && COMPONENT.includes(field)) fail(`Expected "address" and "versions" together, or neither for a module published only as a Node module; found "${COMPONENT.find((other) => other !== field)}" alone.`);
    else fail(`Expected the field "${field}"; found none.`);
  }
}
if (failures.length > 0) stop();

const { name, role, address, hosts, reachesAnyHost, holdsKey, source, node } = entry;
const versions = hasComponent ? entry.versions : {};
const hasRole = 'role' in entry;
const hasAnyHost = 'reachesAnyHost' in entry;
const hasKey = 'holdsKey' in entry;

if (hasAnyHost && (typeof reachesAnyHost !== 'string' || isBlank(reachesAnyHost) || [...reachesAnyHost].length > MOST_REASON)) {
  fail(`Expected "reachesAnyHost" to be a sentence of 1 to ${MOST_REASON} characters that says why this module cannot name its hosts, or left out; found ${shown(reachesAnyHost)}.`);
}

if (hasKey && !isSentence(holdsKey)) {
  fail(`Expected "holdsKey" to be a sentence of 1 to ${MOST_REASON} characters that says what signing key the module holds itself, or left out; found ${shown(holdsKey)}.`);
}

let roleOk = true;
if (hasRole && (typeof role !== 'string' || !ROLES.includes(role))) {
  roleOk = false;
  fail(`Expected "role" to be one of ${ROLES.join(', ')}, or left out for an adapter or a plugin; found ${shown(role)}.`);
}
if (typeof name === 'string' && NAME_WITH_ROLE.test(name)) {
  const [held, plain] = name.split('=');
  fail(`Expected "name" to be the plain name, with no role in it; found ${shown(name)}. Write "name": ${shown(plain)} and "role": ${shown(held)}.`);
} else if (hasNode && typeof name === 'string' && name.length > MOST_NAME) {
  fail(`Expected "name" to be at most ${MOST_NAME} characters, as npm's names are; found ${name.length}.`);
} else if (typeof name !== 'string' || !NAME.test(name)) {
  fail(`Expected "name" to be a module name such as "@acme/weather": lower case letters, digits, "-", "_" and ".", each part starting and ending with a letter or a digit; found ${shown(name)}.`);
} else if (name.startsWith('@builtin/')) {
  fail(`Expected "name" outside the scope @builtin, which is kept for the parts built into listen-fire; found ${shown(name)}. A listed module takes another scope.`);
} else if (roleOk) {
  const plainPath = `list/${name}.json`;
  const rolePath = hasRole ? `list/${role}=${name}.json` : undefined;
  if (hasRole && path === plainPath) {
    fail(`Expected the entry for ${role}=${name} at ${rolePath}, because it has "role": ${shown(role)}; found it at ${plainPath}. An entry that fills a role sits in a folder that starts with the role. Move the file, or take "role" out if the module fills no role.`);
  } else if (!hasRole && /^list\/[a-z]+=@/.test(path) && path.endsWith(`=${name}.json`)) {
    const held = path.slice('list/'.length, path.indexOf('='));
    fail(`Expected the entry for ${name} at ${plainPath}, because it has no "role"; found it at ${path}. A path with a role in front holds an entry whose "role" is ${shown(held)}. Add that "role" to the entry, or move the file.`);
  } else if (path !== (rolePath ?? plainPath)) {
    fail(`Expected the entry for ${hasRole ? `${role}=${name}` : name} at ${rolePath ?? plainPath}; found it here.`);
  }
}

if (!hasComponent) {
  // A module published only as a Node module has no registry address.
} else if (typeof address !== 'string') {
  fail(`Expected "address" to be a registry address such as "ghcr.io/acme/weather"; found ${shown(address)}.`);
} else {
  const cut = address.indexOf('/');
  const registry = cut === -1 ? '' : address.slice(0, cut);
  const repository = cut === -1 ? '' : address.slice(cut + 1);
  const named = REGISTRY.test(registry) && (registry.includes('.') || registry.includes(':') || registry === 'localhost' || registry === '[::1]');
  if (!named || !REPOSITORY.test(repository)) {
    fail(`Expected "address" to be a registry address such as "ghcr.io/acme/weather", in lower case, with no "https://" and no "/" at the end; found ${shown(address)}.`);
  } else {
    const host = registry.replace(/:[0-9]+$/, '');
    const onThisMachine = THIS_MACHINE.test(host);
    if (onThisMachine ? !allowThisMachine : !DOMAIN.test(host) || NOT_PUBLIC.test(host)) {
      fail(`Expected "address" to name its registry by a public domain name, such as "ghcr.io/acme/weather"; found ${shown(address)}. The list holds no address on this machine, no IP address, and no name that ends in .localhost, .localdomain, .local, .internal, .lan, .home, .test, .example or .invalid, because every listen-fire that adds the module fetches it from there.`);
    }
  }
}

if (!Array.isArray(hosts)) {
  fail(`Expected "hosts" to be a list of hosts such as ["api.weather.example"]; found ${shown(hosts)}.`);
} else {
  for (const host of hosts) {
    if (typeof host !== 'string' || !HOST.test(host)) {
      fail(`Expected each host written as the module's lf.reaches writes it: lower case letters a to z, digits, "-" and ".", in labels that start and end with a letter or a digit. Write a name outside ASCII in punycode ("xn--…"). Found ${shown(host)}.`);
    }
  }
}

let link;
try {
  link = typeof source === 'string' ? new URL(source) : undefined;
} catch {
  link = undefined;
}
if (link === undefined || link.protocol !== 'https:' || !source.startsWith('https://') || !/^[\x21-\x7e]+$/.test(source)) {
  fail(`Expected "source" to be an https:// link to the module's source, in printable ASCII with no spaces; found ${shown(source)}.`);
}

const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
if (!hasComponent) {
  // No component versions: the Node block below holds every version.
} else if (!isObject(versions)) {
  fail(`Expected "versions" to be an object such as { "0.1.0": "sha256:…" }; found ${shown(versions)}.`);
} else if (Object.keys(versions).length === 0) {
  fail('Expected "versions" to list at least one version; found none.');
} else {
  for (const [version, checksum] of Object.entries(versions)) {
    if (!isVersion(version)) fail(`Expected each key of "versions" to be a version such as "0.1.0"; found ${shown(version)}.`);
    if (typeof checksum !== 'string' || !CHECKSUM.test(checksum)) {
      fail(`Expected the checksum of ${shown(version)} to be "sha256:" and 64 lower case hex digits, as listen-fire modules publish prints it; found ${shown(checksum)}.`);
    }
  }
}

// The Node block: the npm package, the install entry inside it, and each version with the facts the Node job proves.
if (hasNode) {
  if (!isObject(node)) {
    fail(`Expected "node" to be an object such as { "package": "@acme/scan", "start": "lf-external.yaml", "versions": { … } }; found ${shown(node)}.`);
  } else {
    for (const field of Object.keys(node)) if (!NODE_FIELDS.includes(field)) fail(`Expected only the fields ${NODE_FIELDS.join(', ')} in "node"; found ${shown(field)} too.`);
    if (!isPackageName(node.package)) fail(`Expected "node.package" to be an npm package name such as "@acme/scan": lower case, with an optional scope, nothing npm's command line reads as an option, a path or a version; found ${shown(node.package)}.`);
    if (typeof node.start !== 'string' || !INSTALL_ENTRY.test(node.start)) fail(`Expected "node.start" to be the name of a file directly inside the package, ending in .yaml, such as "lf-external.yaml"; found ${shown(node.start)}.`);
    if (!isObject(node.versions)) {
      fail(`Expected "node.versions" to be an object such as { "0.1.0": { "integrity": "sha512-…", … } }; found ${shown(node.versions)}.`);
    } else if (Object.keys(node.versions).length === 0) {
      fail('Expected "node.versions" to list at least one version; found none.');
    } else {
      for (const [version, facts] of Object.entries(node.versions)) {
        const which = `Node version ${shown(version)}`;
        if (!isNodeVersion(version)) fail(`Expected each key of "node.versions" to be a version such as "0.1.0" of at most ${MOST_VERSION} characters, with no build data, which npm installs as written; found ${shown(version)}.`);
        if (isObject(versions) && Object.hasOwn(versions, version)) fail(`Expected each version in one block; found ${version} both in "versions", as a WebAssembly component, and in "node.versions", as a Node module.`);
        if (!isObject(facts)) {
          fail(`Expected ${which} to be an object of its facts; found ${shown(facts)}.`);
          continue;
        }
        for (const field of Object.keys(facts)) if (!NODE_FACTS.includes(field)) fail(`Expected ${which} to hold the facts ${NODE_FACTS.join(', ')}; found ${shown(field)} too.`);
        const missing = NODE_FACTS.filter((field) => !(field in facts));
        for (const field of missing) fail(`Expected ${which} to hold the facts ${NODE_FACTS.join(', ')}; found no "${field}".`);
        if (missing.length > 0) continue;
        if (!isIntegrity(facts.integrity)) fail(`Expected the integrity of ${which} to be "sha512-" and the base64 of a 64 byte checksum, as npm writes it; found ${shown(facts.integrity)}.`);
        if (!isEngines(facts.engines)) fail(`Expected the engines of ${which} to be a Node version range such as ">=24.20.0 <25", each comparator with its operator, as the package's engines.node states it; found ${shown(facts.engines)}.`);
        if (!Number.isSafeInteger(facts.packages) || facts.packages < 1) fail(`Expected "packages" of ${which} to be a whole number of at least 1: the number of entries under \`packages\` of the module's own npm-shrinkwrap.json: the root, which is the module itself, and every other entry not marked \`dev: true\`; an optional package counts, whether or not npm places it on a person's machine; found ${shown(facts.packages)}.`);
        if (!Number.isSafeInteger(facts.installedBytes) || facts.installedBytes < 0) fail(`Expected "installedBytes" of ${which} to be a whole number: the bytes the check's install put on the disk on the check's machine (Linux, x64); another system's optional packages can make an install larger or smaller; found ${shown(facts.installedBytes)}.`);
        const scripts = facts.installScripts;
        const scriptsOk = Array.isArray(scripts) && scripts.every((item, index) => {
          const at = typeof item === 'string' ? item.lastIndexOf('@') : -1;
          return at > 0 && isPackageName(item.slice(0, at)) && VERSION.test(item.slice(at + 1)) && (index === 0 || scripts[index - 1] < item);
        });
        if (!scriptsOk) fail(`Expected "installScripts" of ${which} to be a list of npm packages, each written name@version, sorted, each once: the set of those counted entries whose shrinkwrap entry declares install scripts (hasInstallScript), each written name@version (one that sits at two places is written once), sorted, which npm does not run; found ${shown(scripts)}.`);
        if (!isLink(facts.source)) fail(`Expected the source of ${which} to be an https:// link to the repository its provenance names, in printable ASCII with no spaces; found ${shown(facts.source)}.`);
        if (typeof facts.revision !== 'string' || !COMMIT.test(facts.revision)) fail(`Expected the revision of ${which} to be the whole commit its provenance names: 40 or 64 lower case hex digits; found ${shown(facts.revision)}.`);
      }
    }
  }
}
if (failures.length > 0) stop();

// Semantic version order: numbers as numbers, and a prerelease before its release.
function compare(a, b) {
  const [aCore, ...aRest] = a.split('-');
  const [bCore, ...bRest] = b.split('-');
  const aNumbers = aCore.split('.').map(Number);
  const bNumbers = bCore.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if (aNumbers[i] !== bNumbers[i]) return aNumbers[i] - bNumbers[i];
  const aPre = aRest.join('-');
  const bPre = bRest.join('-');
  if (aPre === bPre) return 0;
  if (aPre === '') return 1;
  if (bPre === '') return -1;
  const aIds = aPre.split('.');
  const bIds = bPre.split('.');
  for (let i = 0; i < Math.min(aIds.length, bIds.length); i += 1) {
    if (aIds[i] === bIds[i]) continue;
    const aNumeric = /^[0-9]+$/.test(aIds[i]);
    const bNumeric = /^[0-9]+$/.test(bIds[i]);
    if (aNumeric && bNumeric) return Number(aIds[i]) - Number(bIds[i]);
    if (aNumeric) return -1;
    if (bNumeric) return 1;
    return aIds[i] < bIds[i] ? -1 : 1;
  }
  return aIds.length - bIds.length;
}
const newestFirst = Object.keys(versions).sort((a, b) => compare(b, a));
const nodeNewestFirst = hasNode ? Object.keys(node.versions).sort((a, b) => compare(b, a)) : [];

// One way to write an entry, with the newest version first: a release then adds
// exactly one line, and a version cannot be written twice with two checksums.
const fieldOrder = FIELDS.filter((field) => field in entry);
const nodeWritten = () => ({
  package: node.package,
  start: node.start,
  versions: Object.fromEntries(nodeNewestFirst.map((version) => [version, Object.fromEntries(NODE_FACTS.map((field) => [field, node.versions[version][field]]))])),
});
const written = `${JSON.stringify(
  {
    name,
    ...(hasRole ? { role } : {}),
    ...(hasComponent ? { address } : {}),
    hosts,
    ...(hasAnyHost ? { reachesAnyHost } : {}),
    ...(hasKey ? { holdsKey } : {}),
    source,
    ...(hasComponent ? { versions: Object.fromEntries(newestFirst.map((version) => [version, versions[version]])) } : {}),
    ...(hasNode ? { node: nodeWritten() } : {}),
  },
  null,
  2,
)}\n`;
if (text !== written) {
  fail(`Expected the entry written with two spaces of indent, the fields in the order ${fieldOrder.join(', ')}, and the newest version first; found it written another way. Write it as:\n${written}`);
  stop();
}

// The name as a command writes it: the role in front when the entry has one.
const writtenName = hasRole ? `${role}=${name}` : name;
const review = [];
const maintainer = [];
const added = [];
// A change only a maintainer makes: reported for a maintainer's push, a failure in a pull request.
function byHand(text, expected) {
  if (byMaintainer) maintainer.push(`${text} A maintainer did this.`);
  else fail(`${text} ${expected}`);
}

let history = { deletedBy: null, removed: {} };
if (historyFile !== undefined) {
  history = JSON.parse(readFileSync(historyFile, 'utf8'));
}
const RESTORE = 'Only a maintainer restores a removed version or entry, by hand, as MAINTAINING.md says.';

// The reviewer's lines for a module that says it reaches hosts it cannot name. The reason is the author's text, so it is shown escaped.
function anyHostLine(who, reason) {
  return `${who} may send requests to ANY host. It says why: ${shown(reason)}. A reviewer confirms that the vendor documents no host for this, and reads where the source sends each request.`;
}
function anyHostChange(who, was, now) {
  return was === undefined
    ? `${who} now says it may send requests to ANY host. It says why: ${shown(now)}. A reviewer confirms that the vendor documents no host for this, and reads where the source sends each request. Every listed version is added again.`
    : `${who}'s reason for sending requests to any host changes from ${shown(was)} to ${shown(now)}. A reviewer reads the new reason, and checks that it is still true of the source.`;
}

// The reviewer's lines for a Node version: what it is, and the job that proves its facts.
function nodeLine(version) {
  const facts = node.versions[version];
  return `${writtenName} ${version} is a Node module, the npm package ${node.package}@${version}: npm installs it and its packages, and listen-fire does not limit what it does. The entry says: ${facts.packages} packages, ${facts.installedBytes} bytes installed on the check's machine (Linux, x64), node ${shown(facts.engines)}, install scripts not run: ${facts.installScripts.join(', ') || '(none)'}, built from ${shown(facts.source)} at ${facts.revision}. The job "node version checked" proves each of these for ${version}, and a reviewer reads its summary.`;
}
const keyLine = (who, sentence) => `${who} holds a key itself. It says: ${shown(sentence)}. A reviewer reads where the source uses it.`;
const sameFacts = (a, b) => NODE_FACTS.every((field) => JSON.stringify(a?.[field]) === JSON.stringify(b?.[field]));

let prove;
// The Node versions the Node job proves: listen-fire add of a release before the Node kind cannot install one.
let nodeProve = [];
if (was === undefined) {
  if (history.deletedBy !== null) {
    byHand(`${writtenName} was in the list before, commit ${history.deletedBy} removed it, and this change adds it again.`, `Expected a removed entry to stay removed. ${RESTORE}`);
  }
  review.push(`${writtenName} is new to the list. A reviewer reads its source at ${shown(source)}, and checks its hosts: ${hosts.map(shown).join(', ') || '(none)'}.`);
  if (hasAnyHost) review.push(anyHostLine(writtenName, reachesAnyHost));
  if (hasKey) review.push(keyLine(writtenName, holdsKey));
  review.push(...nodeNewestFirst.map(nodeLine));
  added.push(...nodeNewestFirst, ...newestFirst);
  prove = newestFirst.map((version) => `${writtenName}@${version}`);
  nodeProve = nodeNewestFirst;
} else {
  let before;
  try {
    before = JSON.parse(readFileSync(was, 'utf8'));
  } catch (error) {
    fail(`Expected the entry at the base commit to be JSON; found text JSON cannot read (${shown(error.message)}).`);
    stop();
  }
  if (typeof before !== 'object' || before === null || Array.isArray(before)) {
    fail(`Expected the entry at the base commit to be a JSON object; found ${shown(before)}.`);
    stop();
  }
  if (before.name !== name) {
    fail(`Expected "name" to stay ${shown(before.name)}, as it is at the base commit; found ${shown(name)}. A module's name never changes in the list.`);
  }
  if (before.role !== (hasRole ? role : undefined)) {
    fail(`Expected "role" to stay ${before.role === undefined ? 'absent' : shown(before.role)}, as it is at the base commit; found ${hasRole ? shown(role) : 'none'}. A module's role never changes in the list.`);
  }
  const listed = typeof before.versions === 'object' && before.versions !== null && !Array.isArray(before.versions) ? before.versions : {};
  for (const [version, checksum] of Object.entries(listed)) {
    const expected = 'Expected a listed version to keep its checksum and stay. To release a change, publish a new version. Only a maintainer removes a version, by hand.';
    if (!(version in versions)) {
      byHand(`${writtenName} ${version} is listed at the base commit with ${checksum}, and this change removes it.`, expected);
    } else if (versions[version] !== checksum) {
      byHand(`${writtenName} ${version} is listed at the base commit with ${checksum}, and this change gives it ${versions[version]}.`, expected);
    }
  }
  const listedNode = typeof before.node?.versions === 'object' && before.node.versions !== null && !Array.isArray(before.node.versions) ? before.node.versions : {};
  for (const [version, facts] of Object.entries(listedNode)) {
    const expected = 'Expected a listed Node version to keep every fact and stay. To release a change, publish a new version. Only a maintainer removes a version, by hand.';
    if (!hasNode || !Object.hasOwn(node.versions, version)) {
      byHand(`${writtenName} ${version} is listed at the base commit as a Node module with ${facts?.integrity}, and this change removes it.`, expected);
    } else if (!sameFacts(facts, node.versions[version])) {
      byHand(`${writtenName} ${version} is listed at the base commit as a Node module with ${shown(facts)}, and this change gives it ${shown(node.versions[version])}.`, expected);
    }
  }
  const nodeAdded = nodeNewestFirst.filter((version) => !Object.hasOwn(listedNode, version));
  added.push(...nodeAdded, ...newestFirst.filter((version) => !(version in listed)));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (before.address !== address) {
    review.push(`${writtenName}'s address changes from ${shown(before.address)} to ${shown(address)}. A reviewer checks that the new address belongs to the module's author. Every listed version was added from it below.`);
  }
  if (!same(before.hosts, hosts)) {
    review.push(`${writtenName}'s hosts change from ${shown(before.hosts)} to ${shown(hosts)}. A reviewer checks that each host belongs to the system the module is for.`);
  }
  if (before.reachesAnyHost !== reachesAnyHost) {
    review.push(
      hasAnyHost
        ? `${anyHostChange(writtenName, before.reachesAnyHost, reachesAnyHost)}`
        : `${writtenName} no longer says it may send requests to any host. It said ${shown(before.reachesAnyHost)}. A reviewer checks that the module's own lf.reachesAnyHost is gone too. Every listed version is added again.`,
    );
  }
  if (before.source !== source) {
    review.push(`${writtenName}'s source changes from ${shown(before.source)} to ${shown(source)}. A reviewer reads the source at the new link.`);
  }
  if (before.holdsKey !== holdsKey) {
    review.push(
      before.holdsKey === undefined
        ? `${writtenName} now says it holds a key itself: ${shown(holdsKey)}. A reviewer reads where the source uses it. Every listed Node version is checked again.`
        : hasKey
          ? `${writtenName}'s sentence about the key it holds changes from ${shown(before.holdsKey)} to ${shown(holdsKey)}. A reviewer reads it against the source. Every listed Node version is checked again.`
          : `${writtenName} no longer says it holds a key. It said ${shown(before.holdsKey)}. A reviewer checks that the source no longer holds one. Every listed Node version is checked again.`,
    );
  }
  if (hasNode && before.node?.package !== undefined && before.node.package !== node.package) {
    review.push(`${writtenName}'s npm package changes from ${shown(before.node.package)} to ${shown(node.package)}. A reviewer checks that the new package belongs to the module's author. Every listed Node version is checked again.`);
  }
  if (hasNode && before.node?.start !== undefined && before.node.start !== node.start) {
    review.push(`${writtenName}'s install entry changes from ${shown(before.node.start)} to ${shown(node.start)}. A reviewer reads the new file in the package. Every listed Node version is checked again.`);
  }
  review.push(...nodeAdded.map(nodeLine));
  // What every Node version depends on: the package, its install entry, the hosts and the key it says it holds.
  const nodeAgain = hasNode && (before.node?.package !== node.package || before.node?.start !== node.start || !same(before.hosts, hosts) || before.reachesAnyHost !== reachesAnyHost || before.holdsKey !== holdsKey);
  nodeProve = nodeAgain ? nodeNewestFirst : nodeAdded;
  const componentAdded = newestFirst.filter((version) => !(version in listed));
  if (before.address !== address || !same(before.hosts, hosts) || before.reachesAnyHost !== reachesAnyHost) {
    // A new address must serve every listed release unchanged, and new hosts must still allow every listed release.
    prove = newestFirst.map((version) => `${writtenName}@${version}`);
  } else if (componentAdded.length > 0) {
    prove = componentAdded.map((version) => `${writtenName}@${version}`);
  } else if (hasNode) {
    // A release that knows the Node kind would pick the newest version of either block; this names the newest component.
    prove = newestFirst.slice(0, 1).map((version) => `${writtenName}@${version}`);
  } else {
    prove = [writtenName];
  }
}
// A version a maintainer removed, such as a harmful release, cannot come back as a new one.
for (const version of added) {
  const gone = history.removed[version];
  if (gone !== undefined) {
    byHand(`${writtenName} ${version} was listed before with ${gone.checksum}, commit ${gone.removedBy} removed it, and this change adds it again.`, `Expected a removed version to stay removed. Publish a new version instead. ${RESTORE}`);
  }
}
if (failures.length > 0) stop();

// "node" is there only for an entry with a Node block, so an entry without one reads exactly as before.
const nodeOut = hasNode ? { node: { package: node.package, start: node.start, prove: nodeProve } } : {};
console.log(JSON.stringify({ name: writtenName, role: hasRole ? role : null, prove, added, review, maintainer, ...nodeOut }));
