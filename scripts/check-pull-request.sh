#!/usr/bin/env bash
# The check of a change to the list, exactly as .github/workflows/check.yml runs it.
#
#   scripts/check-pull-request.sh <base checkout> <pull request's head commit>
#   scripts/check-pull-request.sh --push <checkout> <commit before the push>
#   scripts/check-pull-request.sh --node-versions <file> [--push] <checkout> <commit>
#
# A pull request. <base checkout> is the base branch with its full history;
# this script, every script it runs and programs.json come from there.
# scripts/fetch-pull-request.sh fetched the pull request's head commit into it,
# and that commit is data: it is never checked out, and scripts/read-change.mjs
# reads it through git alone. Nothing in it is run, sourced, installed or opened.
#   1. A pull request that changes any file outside list/ gets no entry check,
#      and fails: a maintainer reads every file of it.
#   2. It may touch at most 10 paths under list/, each an entry, a plain file
#      of at most 64 KiB.
#   3. scripts/check-entry.mjs reads each entry on its own, compares it with
#      the base, and with every earlier copy of it on main: a listed version
#      keeps its checksum and stays, and a removed version or entry stays removed.
#   4. The entries the pull request leaves are served on this machine
#      (scripts/serve-list.mjs) and LF_MODULES_LIST points at them. For each
#      version the pull request adds, `listen-fire add <name>@<version> --yes`
#      runs in a new project: the program refuses a version that reaches a host
#      the entry does not list, or whose checksum is not the listed one. When
#      the address or the hosts change, every listed version is added.
#   5. A version in an entry's "node" block is a Node module, which a
#      listen-fire release before the Node kind cannot install. It is not
#      given to `listen-fire add`. With GITHUB_OUTPUT set, the step's output
#      "node" lists each one as {"path", "version"}, and the workflow's job
#      "node version checked" proves it, one job each
#      (scripts/check-node-version.sh). Every one gets a line a reviewer reads.
#      A change may ask for at most MOST_NODE_VERSIONS of them; more fails.
# --node-versions <file> does steps 1 to 3 and 5 only, with no program: it
# writes the Node versions, the same JSON list as the output "node", to
# <file>, and writes no summary and no output. The job "list checked" runs it
# (scripts/list-checked.sh) to work the list out again itself, from the git
# objects, rather than trust another job's output. It fails as this script
# fails when an entry is refused.
# A push to main. Each entry the push touched is checked the same way, or
# every entry when the push changes a file outside list/. A version or an
# entry removed, restored or given another checksum is reported, not failed,
# because maintainers make those changes by hand. An entry the check cannot
# read, or a version the program refuses, fails the push's check.
#
# LF_PROGRAM names the listen-fire to run, as scripts/program.sh prints it. It
# runs without the files GitHub gives a step (GITHUB_STEP_SUMMARY and the rest),
# so nothing it prints or runs can write the summary or the job's outputs.
# The log ends with a line that starts "==". With GITHUB_STEP_SUMMARY set, a
# summary goes there too, and its first line is one of two sentences:
#   Only new versions, and listen-fire accepted each one.
#   A maintainer reads every line below.
# In GitHub Actions, the whole log is one ::stop-commands:: block with a new
# random token, so no text from a pull request or a registry is read as a
# workflow command.
# --allow-this-machine lets an entry's address name this machine. Only
# scripts/against-local-engine.sh passes it, for its local registry; in GitHub
# Actions it is refused.
# The work happens in a new folder under $TMPDIR, removed at the end.
set -euo pipefail

block=""
end_block() { [ -z "$block" ] || printf '::%s::\n' "$block"; }
if [ "${GITHUB_ACTIONS:-}" = true ]; then
  # One stream, so the end of the block comes after every line, in order.
  exec 2>&1
  block="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  [ ${#block} -eq 32 ] || { echo "Expected 16 random bytes for the log's token; found none."; exit 1; }
  printf '::stop-commands::%s\n' "$block"
fi
trap end_block EXIT

# A release or a new module touches one entry. Ten leaves room for an author
# who releases several modules at once, and keeps one check well inside its
# 30 minutes; it also bounds what a hostile pull request makes the check read.
MOST_ENTRIES=10
# A release adds one Node version, and each one is a job of its own of 1 to 2
# minutes that downloads 20 to 60 MB. Twenty bound what one push costs the
# runners, and keep the job list far inside GitHub's limits on a matrix (256
# jobs) and on a job's output (1 MB): an entry's name is at most 214
# characters and a version at most 64 (scripts/check-entry.mjs).
MOST_NODE_VERSIONS=20
MOST_SHOWN=20
ONLY_NEW="Only new versions, and listen-fire accepted each one."
READ_ALL="A maintainer reads every line below."

usage() {
  echo "usage: scripts/check-pull-request.sh [--allow-this-machine] <base checkout> <pull request's head commit>" >&2
  echo "       scripts/check-pull-request.sh [--allow-this-machine] --push <checkout> <commit before the push>" >&2
  echo "       scripts/check-pull-request.sh --node-versions <file> [--push] <checkout> <commit>" >&2
  exit 2
}
mode=pull-request
this_machine=()
node_versions=""
while [ $# -gt 0 ]; do
  case "$1" in
    --push) mode=push; shift ;;
    --allow-this-machine) this_machine=(--allow-this-machine); shift ;;
    --node-versions) [ $# -ge 2 ] && [ -n "$2" ] || usage; node_versions="$2"; shift 2 ;;
    *) break ;;
  esac
done
[ $# -eq 2 ] || usage
root="$(cd "$(dirname "$0")/.." && pwd)"

# summary <first sentence> <line>…: the summary a reviewer sees first. Each
# line is indented as code, so no text from an entry is read as Markdown.
summary() {
  [ -n "${GITHUB_STEP_SUMMARY:-}" ] && [ -z "$node_versions" ] || return 0
  {
    printf '%s\n' "$1"
    shift
    if [ $# -gt 0 ]; then
      printf '\n'
      for line in "$@"; do printf '    %s\n' "$line"; done
    fi
  } >>"$GITHUB_STEP_SUMMARY"
}
stop() {
  echo "$1" >&2
  echo "== FAILED: the check could not start" >&2
  summary "$READ_ALL" "$1" "The check could not start, so it checked no entry."
  exit 1
}

[ ${#this_machine[@]} -eq 0 ] || [ "${GITHUB_ACTIONS:-}" != true ] || stop "Expected no --allow-this-machine in GitHub Actions; found it. It is for the proof on a maintainer's machine, so the list never holds an address on the machine that checks it."
[ -n "$node_versions" ] || { [ -n "${LF_PROGRAM:-}" ] && [ -x "$LF_PROGRAM" ]; } || stop "Expected LF_PROGRAM to name the listen-fire program to run, as scripts/program.sh prints it; found \"${LF_PROGRAM:-}\"."
lf="${LF_PROGRAM:-}"
full_history() { [ "$(git -C "$1" rev-parse --is-shallow-repository)" = false ]; }
is_commit_name() { [[ "$1" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]]; }

extra=()
repo="$1"
if [ "$mode" = pull-request ]; then
  after="$2"
  before="$(git -C "$repo" rev-parse --verify --quiet 'HEAD^{commit}' 2>/dev/null)" || stop "Expected the base branch checked out at $repo; found no commit there. A pull request is always checked against the commit at the head of its base branch."
  full_history "$repo" || stop "Expected the base branch with its full history at $repo; found a shallow clone. The check reads every earlier copy of each entry."
  is_commit_name "$after" || stop "Expected the pull request's head commit as 40 or 64 lower case hex digits; found \"$after\"."
  git -C "$repo" cat-file -e "$after^{commit}" 2>/dev/null || stop "Expected the pull request's head commit $after in $repo; found none. scripts/fetch-pull-request.sh fetches it."
  extra=(--most-entries "$MOST_ENTRIES")
else
  before="$2"
  after="$(git -C "$repo" rev-parse --verify --quiet 'HEAD^{commit}' 2>/dev/null)" || stop "Expected main checked out at $repo; found no commit there."
  full_history "$repo" || stop "Expected main with its full history at $repo; found a shallow clone."
  if [ -z "$before" ] || [[ "$before" =~ ^0+$ ]]; then
    # The first push to main: there is nothing before it, so every entry is new.
    before=""
    extra=(--every-entry)
  elif ! is_commit_name "$before" || ! git -C "$repo" cat-file -e "$before^{commit}" 2>/dev/null; then
    stop "Expected the commit before the push, $before, in main's history; found none. Force pushes to main are blocked, so find out how this push happened."
  fi
fi

scratch="$(mktemp -d "${TMPDIR:-/tmp}/lf-modules-list-check-XXXXXX")"
scratch="${scratch%/}"
server_pid=""
finish() {
  [ -n "$server_pid" ] && kill "$server_pid" 2>/dev/null || true
  case "$scratch" in
    */lf-modules-list-check-*) rm -rf "$scratch" ;;
  esac
  end_block
}
trap finish EXIT

plan="$scratch/plan.json"
read_change() {
  node "$root/scripts/read-change.mjs" --repo "$repo" --before "$before" --after "$after" --out "$scratch/change" "$@" >"$plan"
}
read_change "${extra[@]+"${extra[@]}"}" || stop "Expected scripts/read-change.mjs to read the change; it failed, as above."
# lines_of <JSON file> <field>: one line for each item of a list, or the value itself.
lines_of() { node -e 'for (const line of [].concat(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]])) console.log(line)' "$1" "$2"; }
field() { lines_of "$plan" "$1"; }

others="$(field othersCount)"
if [ "$others" -gt 0 ]; then
  if [ "$mode" = pull-request ]; then
    lines=("This pull request changes $others files outside list/:")
    while IFS= read -r path; do [ -n "$path" ] && lines+=("  $path"); done < <(field others)
    [ "$others" -le "$MOST_SHOWN" ] || lines+=("  and $((others - MOST_SHOWN)) more")
    lines+=("The check reads only list/, so it checks no entry of a pull request like this, and fails it. A maintainer reads every file of it.")
    lines+=("If your branch is behind main, bring it up to date with main first: each file that differs from main counts as a change.")
    printf '%s\n' "${lines[@]}"
    echo ""
    echo "== FAILED: this pull request changes files outside list/"
    summary "$READ_ALL" "${lines[@]}"
    exit 1
  fi
  # A push that changes a script or programs.json: every entry is added again with the program.
  echo "This push changes $others files outside list/, so the check adds the newest version of every entry."
  rm -rf "$scratch/change"
  read_change --every-entry || stop "Expected scripts/read-change.mjs to read the change; it failed, as above."
fi

failed=()
review=()
maintainer=()
accepted=()
node_jobs=()
added_any=0
project=0
entries=0

while IFS= read -r line; do
  [ -n "$line" ] || continue
  echo "$line"
  failed+=("$line")
done < <(field refused)

if [ -z "$node_versions" ]; then
  node "$root/scripts/serve-list.mjs" "$scratch/change/after" >"$scratch/list.log" 2>&1 &
  server_pid=$!
  list_base=""
  for _ in $(seq 1 150); do
    list_base="$(sed -n 's/^listening //p' "$scratch/list.log")"
    [ -n "$list_base" ] && break
    kill -0 "$server_pid" 2>/dev/null || { cat "$scratch/list.log" >&2; stop "Expected scripts/serve-list.mjs to serve the entries; it ended first."; }
    sleep 0.2
  done
  [ -n "$list_base" ] || { cat "$scratch/list.log" >&2; stop "Expected scripts/serve-list.mjs to serve the entries within 30 seconds; it did not."; }
  export LF_MODULES_LIST="$list_base"
  export LF_CACHE_DIR="$scratch/cache"
  # An empty folder of bundled modules, so none stands in for the module the registry serves.
  mkdir "$scratch/no-bundled-modules"
  export LF_MODULES_DIR="$scratch/no-bundled-modules"
fi
# The program runs without the files through which a step writes its summary, outputs, environment and path.
lf_run() { env -u GITHUB_STEP_SUMMARY -u GITHUB_OUTPUT -u GITHUB_ENV -u GITHUB_PATH -u GITHUB_STATE "$lf" "$@"; }

# One line for each entry: its path, the folder that holds it after the change, its file before, its history.
entry_lines() { node -e 'for (const e of JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).entries) console.log([e.path, e.after ?? "-", e.before ?? "-", e.history ?? "-"].join("\t"))' "$plan"; }

while IFS=$'\t' read -r path folder was history; do
  entries=$((entries + 1))
  printf '\n== %s\n' "$path"
  if [ "$folder" = - ]; then
    if [ "$mode" = push ]; then
      echo "$path is in the list at the base commit, and a maintainer removed it."
      maintainer+=("$path was removed by a maintainer.")
    else
      echo "$path is in the list at the base commit, and this change removes it. Expected an entry to stay. Only a maintainer removes an entry, by hand."
      failed+=("$path: removed")
    fi
    continue
  fi
  args=("$folder" "$path" "${this_machine[@]+"${this_machine[@]}"}")
  [ "$history" = - ] || args+=(--history "$history")
  [ "$was" = - ] || args+=(--was "$was")
  [ "$mode" = pull-request ] || args+=(--by-maintainer)
  if ! node "$root/scripts/check-entry.mjs" "${args[@]}" </dev/null >"$scratch/entry.json"; then
    failed+=("$path: the entry is not right, as said above")
    continue
  fi
  while IFS= read -r line; do [ -n "$line" ] && echo "$line" && review+=("$line"); done < <(lines_of "$scratch/entry.json" review)
  while IFS= read -r line; do [ -n "$line" ] && echo "$line" && maintainer+=("$line"); done < <(lines_of "$scratch/entry.json" maintainer)
  [ -z "$(lines_of "$scratch/entry.json" added)" ] || added_any=1
  while IFS= read -r spec; do
    [ -n "$spec" ] && [ -z "$node_versions" ] || continue
    project=$((project + 1))
    mkdir "$scratch/project-$project"
    if ! (cd "$scratch/project-$project" && lf_run init proj) </dev/null >"$scratch/init.log" 2>&1; then
      cat "$scratch/init.log"
      echo "Expected listen-fire init to make a project to add $spec to; it failed, as above."
      failed+=("$path: listen-fire init failed")
      continue
    fi
    echo "-- listen-fire add $spec --yes"
    if (cd "$scratch/project-$project/proj" && lf_run add "$spec" --yes) </dev/null 2>&1; then
      echo "-- the program accepted $spec"
      accepted+=("the program accepted $spec")
    else
      echo "-- the program refused $spec, as above"
      failed+=("$path: listen-fire add $spec --yes was refused")
    fi
  done < <(lines_of "$scratch/entry.json" prove)
  # The Node versions, for the Node job: check-entry.mjs read the path and each version by their forms, so each is plain text.
  while IFS= read -r version; do
    [ -n "$version" ] || continue
    echo "-- the job \"node version checked\" proves $(lines_of "$scratch/entry.json" name) $version"
    accepted+=("the job \"node version checked\" proves $(lines_of "$scratch/entry.json" name) $version")
    node_jobs+=("$path"$'\t'"$version")
  done < <(node -e 'for (const version of JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).node?.prove ?? []) console.log(version)' "$scratch/entry.json")
done < <(entry_lines)

if [ ${#node_jobs[@]} -gt "$MOST_NODE_VERSIONS" ]; then
  line="This change asks for ${#node_jobs[@]} Node versions to be proved, each in a job of its own. Expected at most $MOST_NODE_VERSIONS, so the check proves none of them. Release fewer versions in each pull request; a maintainer splits a change that sends every listed version of an entry again."
  echo "$line"
  failed+=("$line")
  node_jobs=()
fi
# node_list: the Node versions the workflow proves, as one JSON list of {"path", "version"}.
node_list() {
  printf '%s\n' "${node_jobs[@]+"${node_jobs[@]}"}" | node -e '
    const jobs = require("node:fs").readFileSync(0, "utf8").split("\n").filter((line) => line !== "").map((line) => { const [path, version] = line.split("\t"); return { path, version }; });
    process.stdout.write(JSON.stringify(jobs));
  '
}
if [ -n "$node_versions" ]; then
  node_list >"$node_versions"
  if [ ${#failed[@]} -gt 0 ]; then
    with_failed="$(printf 'failed: %s\n' "${failed[@]}")"
    printf '%s\n== FAILED: %s of the checks above did not pass\n' "$with_failed" "${#failed[@]}"
    exit 1
  fi
  echo "== the change asks for $(node -e 'process.stdout.write(String(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).length))' "$node_versions") Node versions to be proved"
  exit 0
fi
# The step's output "node": the Node versions the workflow proves, each in a job of its own.
if [ -n "${GITHUB_OUTPUT:-}" ]; then
  printf 'node=%s\n' "$(node_list)" >>"$GITHUB_OUTPUT"
fi

echo ""
with_prefix() { local prefix="$1"; shift; for line in "$@"; do printf '%s%s\n' "$prefix" "$line"; done; }
notes=()
while IFS= read -r line; do notes+=("$line"); done < <(with_prefix "maintainer: " "${maintainer[@]+"${maintainer[@]}"}"; with_prefix "to read: " "${review[@]+"${review[@]}"}")
if [ ${#failed[@]} -gt 0 ]; then
  failures=()
  while IFS= read -r line; do failures+=("$line"); done < <(with_prefix "failed: " "${failed[@]}")
  printf '%s\n' "${failures[@]}"
  last="== FAILED: ${#failed[@]} of the checks above did not pass"
  echo "$last"
  summary "$READ_ALL" "${failures[@]}" "${notes[@]+"${notes[@]}"}" "The log of this job has each refusal in full." "$last"
  exit 1
fi
if [ ${#notes[@]} -gt 0 ]; then
  printf '%s\n' "${notes[@]}"
  last="== the program accepted each version it added; a reviewer reads the changes above before a merge"
  echo "$last"
  summary "$READ_ALL" "${notes[@]}" "${accepted[@]+"${accepted[@]}"}" "$last"
elif [ "$added_any" -eq 1 ]; then
  last="== only new versions; the program accepted each one"
  echo "$last"
  summary "$ONLY_NEW" "${accepted[@]}" "$last"
elif [ "$entries" -eq 0 ]; then
  last="== this change touches no entry"
  echo "$last"
  summary "$READ_ALL" "$last"
else
  last="== nothing the program reads changed; the program accepted the newest version of each entry"
  echo "$last"
  summary "$READ_ALL" "${accepted[@]+"${accepted[@]}"}" "$last"
fi
