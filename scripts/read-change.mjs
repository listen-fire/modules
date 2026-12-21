#!/usr/bin/env node
// Reads what a change does to the list, from two commits, through git alone.
// No file of the working folder is opened, and a pull request's commit is
// never checked out: it is data. A link, a device, a folder or a huge file in
// it is never followed or read, and nothing in it runs.
//
//   node scripts/read-change.mjs --repo <checkout> --before <commit, or "" for none>
//        --after <commit> --out <new folder> [--every-entry] [--most-entries <n>]
//
// Both commits are read from --repo. The history of each entry the change
// touches is read back from --before along the first parent, which is main as
// it was. An entry the change does not touch has no history read.
//
// Into --out it writes, for check-pull-request.sh:
//   after/list/<entry>  each entry as the change leaves it, at most 64 KiB, a plain file
//   before/<n>.json     each entry as it was before the change
//   history/<n>.json    {"deletedBy": <commit>|null, "removed": {<version>: {"checksum", "removedBy"}}},
//                       a Node version's checksum being its integrity,
//                       for each entry the change touches
// and prints one JSON object to stdout:
//   others       the paths outside list/ the change touches, at most 20, each as JSON text
//   othersCount  how many paths outside list/ the change touches
//   entries      [{"path", "after", "before", "history"}], each null when absent
//   refused      a sentence for each path under list/ the check will not read, or for a
//                tree that names one path twice
// --every-entry adds every entry the change leaves, touched or not.
// --most-entries refuses a change that touches more paths under list/ than that.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { ROLES } from './roles.mjs';

// The program reads at most this much of an entry.
const MOST_BYTES = 64 * 1024;
// More output than this from git means more files than any list holds.
const MOST_LISTING = 64 * 1024 * 1024;
const MOST_SHOWN = 20;
const PART = '[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?';
// An entry sits at list/@<scope>/<name>.json, or at list/<role>=@<scope>/<name>.json when its module fills a role.
const ENTRY_PATH = new RegExp(`^list/(?:(?:${ROLES.join('|')})=)?@${PART}/${PART}\\.json$`);
const KEEP = 'list/.gitkeep';
const PLAIN_FILE = '100644';

function usage() {
  console.error('usage: node scripts/read-change.mjs --repo <checkout> --before <commit, or ""> --after <commit> --out <new folder> [--every-entry] [--most-entries <n>]');
  process.exit(2);
}

const options = { everyEntry: false, mostEntries: Infinity };
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i += 1) {
  const value = args[i + 1];
  switch (args[i]) {
    case '--repo': options.repo = value; i += 1; break;
    case '--before': options.before = value; i += 1; break;
    case '--after': options.after = value; i += 1; break;
    case '--out': options.out = value; i += 1; break;
    case '--every-entry': options.everyEntry = true; break;
    case '--most-entries': options.mostEntries = Number(value); i += 1; break;
    default: usage();
  }
}
const { repo, before, after, out } = options;
if (repo === undefined || before === undefined || after === undefined || out === undefined) usage();
if (!(options.mostEntries > 0)) usage();

// Paths are kept as latin1 text: one character per byte, so two paths are equal only when their bytes are.
// Shown, every character outside printable ASCII is escaped, so a right to left mark or a control
// character cannot make one name display as another.
const shown = (path) =>
  JSON.stringify(Buffer.from(path, 'latin1').toString('utf8')).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function git(repo, args, most = MOST_LISTING) {
  return execFileSync('git', ['-C', repo, ...args], { maxBuffer: most, stdio: ['ignore', 'pipe', 'pipe'] });
}
function gitText(repo, args) {
  return git(repo, args).toString('latin1').trim();
}

const refused = [];
// path -> {mode, type, object} for every file of a commit's tree.
function tree(commit) {
  const files = new Map();
  if (commit === '') return files;
  let listing;
  try {
    listing = git(repo, ['ls-tree', '-r', '-z', '--full-tree', commit]);
  } catch (error) {
    if (error.code === 'ENOBUFS') {
      console.error(`Expected a commit with no more files than a list holds; ${commit} in ${repo} lists more than ${MOST_LISTING} bytes of names.`);
      process.exit(1);
    }
    throw error;
  }
  for (const record of listing.toString('latin1').split('\0')) {
    if (record === '') continue;
    const tab = record.indexOf('\t');
    const [mode, type, object] = record.slice(0, tab).split(' ');
    const path = record.slice(tab + 1);
    // Git refuses to write such a tree, but a crafted one can be pushed, and the check would read only one copy.
    if (files.has(path)) refused.push(`${shown(path)}: expected each path once in commit ${commit}; its tree names this one twice. The check reads no entry of such a commit.`);
    files.set(path, { mode, type, object });
  }
  return files;
}

// The bytes of a blob, or undefined when it is larger than `most`.
function blob(object, most) {
  const size = Number(gitText(repo, ['cat-file', '-s', object]));
  if (size > most) return { size };
  return { size, bytes: git(repo, ['cat-file', 'blob', object], most + 1) };
}

const afterCommit = gitText(repo, ['rev-parse', '--verify', `${after}^{commit}`]);
const beforeFiles = tree(before);
const afterFiles = tree(afterCommit);

const changed = [];
for (const path of new Set([...beforeFiles.keys(), ...afterFiles.keys()])) {
  const was = beforeFiles.get(path);
  const now = afterFiles.get(path);
  if (was === undefined || now === undefined || was.mode !== now.mode || was.object !== now.object) changed.push(path);
}
changed.sort();
const inList = (path) => path.startsWith('list/');
const others = changed.filter((path) => !inList(path));
const touched = changed.filter(inList);

// The folders exist even when the check reads no entry, so the list it serves is empty rather than missing.
mkdirSync(join(out, 'before'), { recursive: true });
mkdirSync(join(out, 'history'), { recursive: true });
const afterFolder = join(out, 'after');
mkdirSync(join(afterFolder, 'list'), { recursive: true });

const result = { others: others.slice(0, MOST_SHOWN).map(shown), othersCount: others.length, entries: [], refused };
function finish() {
  console.log(JSON.stringify(result));
  process.exit(0);
}

if (refused.length > 0) {
  result.others = [];
  result.othersCount = 0;
  finish();
}

if (touched.length > options.mostEntries) {
  refused.push(`This change touches ${touched.length} paths under list/. Expected at most ${options.mostEntries}, so the check read none of them. List or release fewer modules in each pull request.`);
  finish();
}

let paths = touched;
if (options.everyEntry) {
  paths = [...new Set([...touched, ...[...afterFiles.keys()].filter(inList)])].sort();
}

const touchedPaths = new Set(touched);
const entryPaths = [];
for (const path of paths) {
  if (path === KEEP) {
    const keep = afterFiles.get(path);
    const empty = keep !== undefined && keep.mode === PLAIN_FILE && keep.type === 'blob' && gitText(repo, ['cat-file', '-s', keep.object]) === '0';
    if (!empty) refused.push(`${shown(path)}: expected list/.gitkeep to stay an empty file. It only keeps the folder.`);
  } else if (!ENTRY_PATH.test(path)) {
    refused.push(`${shown(path)}: expected only entries under list/, each at list/@<scope>/<name>.json, or at list/<role>=@<scope>/<name>.json when the module fills one of the roles ${ROLES.join(', ')}, in lower case. This path is not one.`);
  } else {
    entryPaths.push(path);
  }
}


function history(path) {
  const found = { deletedBy: null, removed: {} };
  if (before === '') return found;
  const commits = gitText(repo, ['rev-list', '--first-parent', before, '--', path]).split('\n').filter((line) => line !== '');
  const versionsAt = (commit) => {
    let object;
    try {
      object = gitText(repo, ['rev-parse', '--verify', '--quiet', `${commit}:${path}`]);
    } catch {
      return {};
    }
    const { bytes } = blob(object, MOST_BYTES);
    try {
      const entry = JSON.parse(bytes?.toString('utf8') ?? '');
      const component = typeof entry?.versions === 'object' && entry.versions !== null ? entry.versions : {};
      // A Node version is remembered by its integrity, as a component version is by its checksum.
      const node = typeof entry?.node?.versions === 'object' && entry.node.versions !== null ? entry.node.versions : {};
      return { ...component, ...Object.fromEntries(Object.entries(node).map(([version, facts]) => [version, facts?.integrity])) };
    } catch {
      return {};
    }
  };
  const listedNow = beforeFiles.has(path) ? versionsAt(before) : {};
  if (!beforeFiles.has(path) && commits.length > 0) found.deletedBy = commits[0];
  // Newest first: the commit newer than the newest one that lists a version is the one that removed it.
  let newer = null;
  for (const commit of commits) {
    for (const [version, checksum] of Object.entries(versionsAt(commit))) {
      if (version in listedNow || version in found.removed) continue;
      found.removed[version] = { checksum, removedBy: newer ?? commit };
    }
    newer = commit;
  }
  return found;
}

entryPaths.forEach((path, index) => {
  const entry = { path, after: null, before: null, history: null };
  const now = afterFiles.get(path);
  if (now !== undefined) {
    if (now.type !== 'blob' || now.mode !== PLAIN_FILE) {
      refused.push(`${shown(path)}: expected a plain file; found git mode ${now.mode}, a link, a folder or a program. The list holds only plain JSON files.`);
      return;
    }
    const { size, bytes } = blob(now.object, MOST_BYTES);
    if (bytes === undefined) {
      refused.push(`${shown(path)}: expected at most ${MOST_BYTES} bytes, which is all listen-fire reads of an entry; found ${size}.`);
      return;
    }
    mkdirSync(dirname(join(afterFolder, path)), { recursive: true });
    writeFileSync(join(afterFolder, path), bytes);
    entry.after = afterFolder;
  }
  const was = beforeFiles.get(path);
  if (was !== undefined) {
    const { bytes } = blob(was.object, MOST_BYTES);
    entry.before = join(out, 'before', `${index}.json`);
    writeFileSync(entry.before, bytes ?? '');
  }
  // An entry the change leaves as it was adds no version, so its history has nothing to refuse.
  if (touchedPaths.has(path)) {
    entry.history = join(out, 'history', `${index}.json`);
    writeFileSync(entry.history, `${JSON.stringify(history(path))}\n`);
  }
  result.entries.push(entry);
});

finish();
