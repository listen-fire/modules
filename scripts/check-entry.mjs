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
// With --by-maintainer, those changes are reported in "maintainer" and do not
// fail: a maintainer removes a harmful release, or restores one, by hand.
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROLES } from './roles.mjs';

// The program reads at most this much of an entry.
const MOST_BYTES = 64 * 1024;
const FIELDS = ['name', 'role', 'address', 'hosts', 'reachesAnyHost', 'source', 'versions'];
const OPTIONAL = ['role', 'reachesAnyHost'];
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
const CHECKSUM = /^sha256:[0-9a-f]{64}$/;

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
for (const field of FIELDS.filter((field) => !OPTIONAL.includes(field))) {
  if (!(field in entry)) fail(`Expected the field "${field}"; found none.`);
}
if (failures.length > 0) stop();

const { name, role, address, hosts, reachesAnyHost, source, versions } = entry;
const hasRole = 'role' in entry;
const hasAnyHost = 'reachesAnyHost' in entry;

if (hasAnyHost && (typeof reachesAnyHost !== 'string' || reachesAnyHost.trim() === '' || [...reachesAnyHost].length > MOST_REASON)) {
  fail(`Expected "reachesAnyHost" to be a sentence of 1 to ${MOST_REASON} characters that says why this module cannot name its hosts, or left out; found ${shown(reachesAnyHost)}.`);
}

let roleOk = true;
if (hasRole && (typeof role !== 'string' || !ROLES.includes(role))) {
  roleOk = false;
  fail(`Expected "role" to be one of ${ROLES.join(', ')}, or left out for an adapter or a plugin; found ${shown(role)}.`);
}
if (typeof name === 'string' && NAME_WITH_ROLE.test(name)) {
  const [held, plain] = name.split('=');
  fail(`Expected "name" to be the plain name, with no role in it; found ${shown(name)}. Write "name": ${shown(plain)} and "role": ${shown(held)}.`);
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

if (typeof address !== 'string') {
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

if (typeof versions !== 'object' || versions === null || Array.isArray(versions)) {
  fail(`Expected "versions" to be an object such as { "0.1.0": "sha256:…" }; found ${shown(versions)}.`);
} else if (Object.keys(versions).length === 0) {
  fail('Expected "versions" to list at least one version; found none.');
} else {
  for (const [version, checksum] of Object.entries(versions)) {
    if (!VERSION.test(version)) fail(`Expected each key of "versions" to be a version such as "0.1.0"; found ${shown(version)}.`);
    if (typeof checksum !== 'string' || !CHECKSUM.test(checksum)) {
      fail(`Expected the checksum of ${shown(version)} to be "sha256:" and 64 lower case hex digits, as listen-fire modules publish prints it; found ${shown(checksum)}.`);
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

// One way to write an entry, with the newest version first: a release then adds
// exactly one line, and a version cannot be written twice with two checksums.
const fieldOrder = FIELDS.filter((field) => field in entry);
const written = `${JSON.stringify(
  { name, ...(hasRole ? { role } : {}), address, hosts, ...(hasAnyHost ? { reachesAnyHost } : {}), source, versions: Object.fromEntries(newestFirst.map((version) => [version, versions[version]])) },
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

let prove;
if (was === undefined) {
  if (history.deletedBy !== null) {
    byHand(`${writtenName} was in the list before, commit ${history.deletedBy} removed it, and this change adds it again.`, `Expected a removed entry to stay removed. ${RESTORE}`);
  }
  review.push(`${writtenName} is new to the list. A reviewer reads its source at ${shown(source)}, and checks its hosts: ${hosts.map(shown).join(', ') || '(none)'}.`);
  if (hasAnyHost) review.push(anyHostLine(writtenName, reachesAnyHost));
  added.push(...newestFirst);
  prove = newestFirst.map((version) => `${writtenName}@${version}`);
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
  added.push(...newestFirst.filter((version) => !(version in listed)));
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
  if (before.address !== address || !same(before.hosts, hosts) || before.reachesAnyHost !== reachesAnyHost) {
    // A new address must serve every listed release unchanged, and new hosts must still allow every listed release.
    prove = newestFirst.map((version) => `${writtenName}@${version}`);
  } else if (added.length > 0) {
    prove = added.map((version) => `${writtenName}@${version}`);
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

console.log(JSON.stringify({ name: writtenName, role: hasRole ? role : null, prove, added, review, maintainer }));
