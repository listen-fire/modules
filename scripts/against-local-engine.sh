#!/usr/bin/env bash
# Proves this folder's check against an engine checkout on this machine, with
# no network. It starts the engine's fake registry and publishes the engine's
# weather test module to it. In a copy of this folder made a git repository
# ("main"), and a clone of it that stands for a pull request's head ("pr"), it
# changes list/@acme/weather.json one pull request or one push at a time, each
# line pasted from what `listen-fire modules publish` printed. As the workflow
# does, it fetches the pull request's head into main with
# scripts/fetch-pull-request.sh, and runs scripts/check-pull-request.sh on main
# and that commit. Then it asserts what the check says, and what its summary's
# first line is. Its registry runs on this machine, so it passes
# --allow-this-machine, which the workflow never does.
#
#   scripts/against-local-engine.sh <engine checkout> <listen-fire program>
#
# The program must be built from the engine checkout (cargo build there, then
# a copy of target/debug/listen-fire). The engine checkout is only read: its
# fake registry runs from apps/cli, and its built test module
# test-modules/weather/dist/weather.wasm is copied. The work happens in a new
# folder under $TMPDIR, removed when every step passes and kept, named, when
# one fails.
set -euo pipefail

[ $# -eq 2 ] || { echo "usage: scripts/against-local-engine.sh <engine checkout> <listen-fire program>" >&2; exit 2; }
engine="$(cd "$1" && pwd)"
lf="$2"
[ -x "$lf" ] || { echo "Expected a listen-fire program; found $lf, which is not a program." >&2; exit 2; }
lf="$(cd "$(dirname "$lf")" && pwd)/$(basename "$lf")"
here="$(cd "$(dirname "$0")/.." && pwd)"
weather="$engine/test-modules/weather"
[ -f "$weather/dist/weather.wasm" ] || { echo "Expected the engine's weather test module built at $weather/dist/weather.wasm; found no such file. Build it in the engine checkout first." >&2; exit 2; }
engine_before="$(git -C "$engine" status --short)"

scratch="$(mktemp -d "${TMPDIR:-/tmp}/lf-modules-list-proof-XXXXXX")"
scratch="${scratch%/}"
registry_pid=""
serve_pid=""
finish() {
  status=$?
  [ -n "$registry_pid" ] && kill "$registry_pid" 2>/dev/null || true
  [ -n "$serve_pid" ] && kill "$serve_pid" 2>/dev/null || true
  if [ "$status" -eq 0 ]; then
    case "$scratch" in
      */lf-modules-list-proof-*) rm -rf "$scratch" ;;
    esac
  else
    echo "" >&2
    echo "FAILED. The work is kept in $scratch" >&2
  fi
}
trap finish EXIT

steps=0
step() { steps=$((steps + 1)); printf '\n== %s. %s\n' "$steps" "$*"; }
repo="$scratch/main"
pr="$scratch/pr"
NAME="@acme/weather"
ENTRY="list/@acme/weather.json"
HOST="api.weather.example"
MORE="stats.weather.example"
ONLY_NEW="Only new versions, and listen-fire accepted each one."
READ_ALL="A maintainer reads every line below."
# The fake registry's push password reaches only `modules publish`, never the check.
password="$(node -p 'require("node:crypto").randomBytes(16).toString("hex")')"
export LF_CACHE_DIR="$scratch/cache"
unset LF_MODULES_LIST LF_PROGRAM GITHUB_ACTIONS GITHUB_STEP_SUMMARY GITHUB_OUTPUT GITHUB_ENV GITHUB_PATH GITHUB_STATE

in_git() { local folder="$1"; shift; git -C "$folder" -c user.name=proof -c user.email=proof@example.invalid -c commit.gpgsign=false -c core.hooksPath=/dev/null "$@"; }
in_repo() { in_git "$repo" "$@"; }
in_pr() { in_git "$pr" "$@"; }
# commit_in <folder> <message>: commits every change there and prints the commit.
commit_in() { in_git "$1" add -A && in_git "$1" commit -q -m "$2" && in_git "$1" rev-parse HEAD; }
# pr_from <commit>: the pull request's branch starts at that commit of main.
pr_from() {
  in_pr fetch -q origin
  in_pr reset -q --hard "$1"
  in_pr clean -qfdx
}
pr_start() { pr_from "$(in_repo rev-parse HEAD)"; }
# merge_pr: main takes the pull request's head, as a merge of it would.
merge_pr() {
  in_repo fetch -q "$pr" HEAD
  in_repo merge -q --ff-only FETCH_HEAD
  in_repo rev-parse HEAD
}
# write_entry <folder> <address> <hosts, comma separated> <"version": "checksum" lines, joined by commas>
write_entry() {
  node -e '
    const [file, name, address, hosts, versions] = process.argv.slice(1);
    const entry = { name, address, hosts: hosts === "" ? [] : hosts.split(","), source: "https://github.com/acme/weather", versions: JSON.parse(`{${versions}}`) };
    require("node:fs").mkdirSync(require("node:path").dirname(file), { recursive: true });
    require("node:fs").writeFileSync(file, `${JSON.stringify(entry, null, 2)}\n`);
  ' "$1/$ENTRY" "$NAME" "$2" "$3" "$4"
}
# The pull request's number: origin, here the pr clone, holds its head at refs/pull/<number>/head, as GitHub does.
PR_NUMBER=7
# fetch_pr: fetches the pull request's head into main, as the workflow's step does, and prints the commit.
fetch_pr() {
  in_pr update-ref "refs/pull/$PR_NUMBER/head" HEAD
  local head
  head="$(in_pr rev-parse HEAD)"
  (cd "$repo" && scripts/fetch-pull-request.sh . "$PR_NUMBER" "$head") >"$scratch/fetch.log" 2>&1 || { cat "$scratch/fetch.log" >&2; echo "Expected fetch-pull-request.sh to fetch the pull request's head; it failed, as above." >&2; return 1; }
  echo "$head"
}
# What run_check passes before its arguments, and the environment it adds; a step may change either for itself.
ALLOW=(--allow-this-machine)
CHECK_ENV=()
# run_check <log> <arguments of check-pull-request.sh>…: runs main's script from main, as the workflow does.
# --pull-request in place of the arguments fetches the pull request's head and checks it against main.
run_check() {
  local log="$1"
  shift
  if [ "$1" = --pull-request ]; then
    local head
    head="$(fetch_pr)" || exit 1
    set -- . "$head"
  fi
  local status=0
  rm -f "$scratch/$log.summary"
  (cd "$repo" && env LF_PROGRAM="$lf" GITHUB_STEP_SUMMARY="$scratch/$log.summary" ${CHECK_ENV[@]+"${CHECK_ENV[@]}"} scripts/check-pull-request.sh ${ALLOW[@]+"${ALLOW[@]}"} "$@") >"$scratch/$log" 2>&1 || status=$?
  return "$status"
}
expect_pass() {
  local log="$1"
  shift
  run_check "$log" "$@" || { cat "$scratch/$log" >&2; echo "Expected the check to pass; it failed, as above." >&2; exit 1; }
}
expect_fail() {
  local log="$1"
  shift
  if run_check "$log" "$@"; then cat "$scratch/$log" >&2; echo "Expected the check to fail; it passed, as above." >&2; exit 1; fi
}
# says <log> <text>: the log holds the text; prints the first line that holds it.
says() {
  local found
  found="$(grep -F -m 1 -- "$2" "$scratch/$1")" || { cat "$scratch/$1" >&2; echo "Expected the output above to say \"$2\"; it does not." >&2; exit 1; }
  echo "${found:0:400}"
}
says_not() {
  if grep -q -F -- "$2" "$scratch/$1"; then cat "$scratch/$1" >&2; echo "Expected the output above not to say \"$2\"; it does." >&2; exit 1; fi
}
last_line_is() {
  local found
  found="$(tail -n 1 "$scratch/$1")"
  [ "$found" = "$2" ] || { cat "$scratch/$1" >&2; echo "Expected the last line \"$2\"; found \"$found\"." >&2; exit 1; }
}
# summary_starts <log> <sentence>: the first line of the summary the check wrote for that log.
summary_starts() {
  local found
  found="$(head -n 1 "$scratch/$1.summary" 2>/dev/null || true)"
  [ "$found" = "$2" ] || { cat "$scratch/$1.summary" >&2 || true; echo "Expected the summary to start \"$2\"; it starts \"$found\"." >&2; exit 1; }
  echo "summary: $found"
}
show() { tail -n "$2" "$scratch/$1"; }
# serve_list: serves main's list/ for the projects below, as GitHub serves the list's main branch.
serve_list() {
  node "$repo/scripts/serve-list.mjs" "$repo" >"$scratch/serve.log" 2>&1 &
  serve_pid=$!
  for _ in $(seq 1 50); do grep -q '^listening ' "$scratch/serve.log" && break; sleep 0.2; done
  LF_MODULES_LIST="$(sed -n 's/^listening //p' "$scratch/serve.log")"
  [ -n "$LF_MODULES_LIST" ] || { cat "$scratch/serve.log" >&2; echo "Expected serve-list.mjs to listen; it did not." >&2; exit 1; }
  export LF_MODULES_LIST
}
# lock_field <project> <field>: the field of @acme/weather's entry in the project's lf.lock.
lock_field() { node -p 'String(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).modules[process.argv[2]]?.[process.argv[3]])' "$1/lf.lock" "$NAME" "$2"; }
# in_project <folder> <listen-fire arguments>…: runs the program in a project, with an empty folder of bundled modules.
in_project() {
  local folder="$1"
  shift
  mkdir -p "$scratch/no-bundled-modules"
  (cd "$folder" && LF_MODULES_DIR="$scratch/no-bundled-modules" "$lf" "$@")
}


step "start the engine's fake registry"
(cd "$engine/apps/cli" && LF_FAKE_REGISTRY_PUSH_PASSWORD="$password" exec node --require tsx/cjs src/__test__/fake_registry_serve.ts >"$scratch/registry.log" 2>&1) &
registry_pid=$!
registry=""
for _ in $(seq 1 150); do
  registry="$(sed -n 's/^listening //p' "$scratch/registry.log")"
  [ -n "$registry" ] && break
  kill -0 "$registry_pid" 2>/dev/null || { cat "$scratch/registry.log" >&2; echo "Expected the fake registry to listen; it ended first." >&2; exit 1; }
  sleep 0.2
done
[ -n "$registry" ] || { cat "$scratch/registry.log" >&2; echo "Expected the fake registry to listen within 30 seconds; it did not." >&2; exit 1; }
echo "listening $registry"
ADDRESS="$registry/acme/weather"
push_token="LF_REGISTRY_TOKEN_127_0_0_1___${registry##*:}"

# publish <version> <hosts, comma separated> <address> [other build]: publishes a copy of the weather module
# with that version and those hosts, and prints the line publish gives to paste into "versions".
publish() {
  local folder="$scratch/weather-$1-${3//\//-}"
  mkdir -p "$folder/dist"
  cp "$weather/dist/weather.wasm" "$folder/dist/weather.wasm"
  node -e '
    const fs = require("node:fs");
    const [from, to, version, hosts] = process.argv.slice(1);
    const pkg = JSON.parse(fs.readFileSync(from, "utf8"));
    pkg.version = version;
    pkg.lf.reaches = hosts.split(",");
    fs.writeFileSync(to, `${JSON.stringify(pkg, null, 2)}\n`);
  ' "$weather/package.json" "$folder/package.json" "$1" "$2"
  # Another build of the same version: the same component with one empty custom section added
  # (id 0, 6 bytes: a 5 letter name, no data), so it still loads and its checksum differs.
  [ "${4:-}" != "other build" ] || printf '\000\006\005other' >>"$folder/dist/weather.wasm"
  (cd "$scratch" && env "$push_token=$password" "$lf" modules publish "$folder" --to "$3") >"$scratch/publish.log" 2>&1 || {
    cat "$scratch/publish.log" >&2
    echo "Expected listen-fire modules publish to publish $NAME $1 to $3; it failed, as above." >&2
    exit 1
  }
  local line
  line="$(grep -E "^\"$1\": \"sha256:[0-9a-f]{64}\"$" "$scratch/publish.log")" || {
    cat "$scratch/publish.log" >&2
    echo "Expected publish to print the line to add to \"versions\" for $1; found none, as above." >&2
    exit 1
  }
  echo "$line"
}
checksum_of() { echo "$1" | sed -E 's/.*"(sha256:[0-9a-f]+)"$/\1/'; }

step "publish $NAME 0.1.0, reaching $HOST, and 0.2.0 and 0.3.0, reaching $MORE too"
v1="$(publish 0.1.0 "$HOST" "$ADDRESS")"
v2="$(publish 0.2.0 "$HOST,$MORE" "$ADDRESS")"
v3="$(publish 0.3.0 "$HOST,$MORE" "$ADDRESS")"
printf '%s\n%s\n%s\n' "$v1" "$v2" "$v3"
sum1="$(checksum_of "$v1")"
sum3="$(checksum_of "$v3")"

step "copy this folder to main, commit the empty list there, and clone it as the pull request's checkout"
mkdir "$repo"
(cd "$here" && tar -c --exclude node_modules --exclude .git .) | tar -x -C "$repo"
in_repo init -q -b main
empty="$(commit_in "$repo" "the empty list")"
echo "main at $empty"
git clone -q "$repo" "$pr"
# Main's origin is the pull request's repository here, so fetch-pull-request.sh fetches from it as from GitHub.
in_repo remote add origin "$pr"
# Main's list/, served for the projects below as GitHub serves the list's main branch.
serve_list
echo "LF_MODULES_LIST=$LF_MODULES_LIST"

step "check-entry.mjs alone fails an entry at the wrong path, with a bad checksum, an unknown field, written another way, or a link"
bad() {
  # bad <file under list/> <what it must say> <entry text>
  mkdir -p "$(dirname "$repo/$1")"
  printf '%s' "$3" >"$repo/$1"
  if (cd "$repo" && node scripts/check-entry.mjs . "$1" --allow-this-machine) >"$scratch/bad.log" 2>&1; then
    cat "$scratch/bad.log" >&2
    echo "Expected check-entry.mjs to fail $1; it passed." >&2
    exit 1
  fi
  says bad.log "$2"
  rm "$repo/$1"
}
good() {
  # good <versions object text>: an entry as the list writes it, with those versions.
  node -e '
    const [name, address, versions] = process.argv.slice(1);
    process.stdout.write(`${JSON.stringify({ name, address, hosts: ["api.weather.example"], source: "https://github.com/acme/weather", versions: JSON.parse(versions) }, null, 2)}\n`);
  ' "$NAME" "$ADDRESS" "$1"
}
bad "list/@acme/wether.json" "Expected the entry for @acme/weather at list/@acme/weather.json" "$(good "{$v1}")"
bad "$ENTRY" "Expected the checksum of \"0.1.0\" to be \"sha256:\" and 64 lower case hex digits" "$(good "{\"0.1.0\": \"sha256:$(echo "${sum1#sha256:}" | tr a-f A-F)\"}")"
bad "$ENTRY" "found \"reviewed\" too" "$(good "{$v1}" | node -e 'const e = JSON.parse(require("node:fs").readFileSync(0, "utf8")); e.reviewed = true; process.stdout.write(JSON.stringify(e, null, 2) + "\n")')"
# Bash 3.2 splits "{a, b}" inside "$(…)", so the versions go through a variable.
oldest_first="{$v1, $v2}"
bad "$ENTRY" "Write it as:" "$(good "$oldest_first")"
bad "$ENTRY" "Expected \"versions\" to list at least one version" "$(good "{}")"
mkdir -p "$repo/list/@acme"
ln -s ../../README.md "$repo/list/@acme/link.json"
(cd "$repo" && node scripts/check-entry.mjs . list/@acme/link.json --allow-this-machine) >"$scratch/bad.log" 2>&1 && { echo "Expected check-entry.mjs to fail a link; it passed." >&2; exit 1; }
says bad.log "Expected a plain file"
rm "$repo/list/@acme/link.json"

step "a version written twice in \"versions\", with two checksums: check-entry.mjs fails it and prints the one way to write it"
twice="$(good "{$v1}" | node -e '
  const text = require("node:fs").readFileSync(0, "utf8");
  const line = text.split("\n").find((l) => l.includes("\"0.1.0\""));
  process.stdout.write(text.replace(line, `${line.replace(/"sha256:[0-9a-f]+"/, `"${process.argv[1]}"`)},\n${line}`));
' "$sum3")"
printf '%s' "$twice" | grep -F '"0.1.0"'
bad "$ENTRY" "Write it as:" "$twice"
grep -c '"0.1.0"' "$scratch/bad.log" | grep -qx 1 || { cat "$scratch/bad.log" >&2; echo "Expected the text to write to hold 0.1.0 once." >&2; exit 1; }

step "check-entry.mjs refuses a host outside ASCII and a source outside printable ASCII, and the line a reviewer reads shows its values escaped"
# entry_with <host> <source>: an entry as the list writes it, with that one host and that source.
entry_with() {
  node -e '
    const [name, address, host, source, versions] = process.argv.slice(1);
    process.stdout.write(`${JSON.stringify({ name, address, hosts: [host], source, versions: JSON.parse(versions) }, null, 2)}\n`);
  ' "$NAME" "$ADDRESS" "$1" "$2" "{$v1}"
}
# The first letter is CYRILLIC SMALL LETTER A, which looks like "a".
bad "$ENTRY" 'Write a name outside ASCII in punycode ("xn--…"). Found "\u0430pi.weather.example".' "$(entry_with $'\xd0\xb0pi.weather.example' https://github.com/acme/weather)"
bad "$ENTRY" 'Write a name outside ASCII in punycode ("xn--…"). Found "*.weather.example".' "$(entry_with '*.weather.example' https://github.com/acme/weather)"
bad "$ENTRY" 'Expected "source" to be an https:// link to the module'"'"'s source, in printable ASCII with no spaces; found "https://github.com/acme/w\u00e9ather".' "$(entry_with "$HOST" $'https://github.com/acme/w\xc3\xa9ather')"
mkdir -p "$repo/list/@acme"
entry_with "$HOST" 'https://github.com/acme/"weather"' >"$repo/$ENTRY"
(cd "$repo" && node scripts/check-entry.mjs . "$ENTRY" --allow-this-machine) >"$scratch/escaped.log" 2>&1 || { cat "$scratch/escaped.log" >&2; echo "Expected check-entry.mjs to pass a source that holds quotes." >&2; exit 1; }
rm "$repo/$ENTRY"
node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).review[0])' "$scratch/escaped.log" >"$scratch/review.log"
says review.log 'A reviewer reads its source at "https://github.com/acme/\"weather\"", and checks its hosts: "api.weather.example".'

step "serve-list.mjs serves an entry, and nothing through a link to a file or to a folder, or outside list/"
mkdir -p "$repo/elsewhere"
printf '{}\n' >"$repo/elsewhere/inside.json"
printf '{}\n' >"$repo/list/@acme/served.json"
ln -s ../../README.md "$repo/list/@acme/link.json"
ln -s ../../elsewhere "$repo/list/@acme/folder"
node "$repo/scripts/serve-list.mjs" "$repo" >"$scratch/probe.log" 2>&1 &
probe_pid=$!
for _ in $(seq 1 50); do grep -q '^listening ' "$scratch/probe.log" && break; sleep 0.2; done
port="$(sed -n 's#^listening http://127.0.0.1:\([0-9]*\)/list$#\1#p' "$scratch/probe.log")"
node -e '
  const http = require("node:http");
  const port = Number(process.argv[1]);
  const status = (path) => new Promise((done, fail) => http.get({ host: "127.0.0.1", port, path }, (r) => { r.resume(); done(r.statusCode); }).on("error", fail));
  (async () => {
    const cases = [["/list/@acme/served.json", 200], ["/list/%40acme/served.json", 200], ["/list/@acme/link.json", 404], ["/list/@acme/folder/inside.json", 404], ["/list/../README.md", 404], ["/list/%2e%2e/README.md", 404], ["/list/@acme/..%2f..%2fREADME.md", 404], ["/README.md", 404], ["/list/@acme/missing.json", 404]];
    for (const [path, wanted] of cases) {
      const found = await status(path);
      if (found !== wanted) { console.error(`Expected ${path} to answer ${wanted}; it answered ${found}.`); process.exit(1); }
      console.log(`${path} ${found}`);
    }
  })();
' "$port"
kill "$probe_pid"
rm -r "$repo/list/@acme/link.json" "$repo/list/@acme/folder" "$repo/list/@acme/served.json" "$repo/elsewhere"

step "a pull request adds the entry with 0.1.0, the line publish printed: the check passes, and its summary says a maintainer reads it"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST" "$v1"
cat "$pr/$ENTRY"
commit_in "$pr" "list @acme/weather 0.1.0" >/dev/null
expect_pass new.log --pull-request
says new.log "-- the program accepted $NAME@0.1.0"
says new.log "@acme/weather is new to the list. A reviewer reads its source at \"https://github.com/acme/weather\", and checks its hosts: \"$HOST\"."
last_line_is new.log "== the program accepted each version it added; a reviewer reads the changes above before a merge"
summary_starts new.log "$READ_ALL"
# After the first sentence and a blank line, every line is indented as code, so no text from an entry renders as Markdown.
node -e '
  const lines = require("node:fs").readFileSync(process.argv[1], "utf8").split("\n").slice(0, -1);
  const body = lines.slice(2);
  if (lines[1] !== "" || body.length === 0 || !body.every((line) => line.startsWith("    "))) { console.error(lines.join("\n")); console.error("Expected a blank line, then every line indented by four spaces."); process.exit(1); }
  console.log(`${body.length} summary lines, each indented as code`);
' "$scratch/new.log.summary"
listed1="$(merge_pr)"

step "once it is merged, a project adds $NAME@0 by name and gets 0.1.0"
mkdir "$scratch/hosts"
in_project "$scratch/hosts" init proj >/dev/null
in_project "$scratch/hosts/proj" add "$NAME@0" --yes >"$scratch/hosts-add.log" 2>&1 || { cat "$scratch/hosts-add.log" >&2; echo "Expected add of $NAME@0 by name to work; it failed." >&2; exit 1; }
says hosts-add.log "$NAME is in the modules list, published at $ADDRESS."
[ "$(lock_field "$scratch/hosts/proj" version)/$(lock_field "$scratch/hosts/proj" listed)" = "0.1.0/true" ] || { cat "$scratch/hosts/proj/lf.lock" >&2; echo "Expected lf.lock to pin 0.1.0 with listed true." >&2; exit 1; }

step "a pull request adds 0.2.0, which reaches $MORE, without the host: the program refuses it"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST" "$v2, $v1"
commit_in "$pr" "0.2.0 without its host" >/dev/null
expect_fail host.log --pull-request
says host.log "MODULE_HOST_NOT_LISTED"
says host.log "$MORE"
summary_starts host.log "$READ_ALL"

step "a pull request adds 0.2.0 and the host: the check passes and says a reviewer reads the new host"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v2, $v1"
commit_in "$pr" "list 0.2.0 and $MORE" >/dev/null
expect_pass host-added.log --pull-request
says host-added.log "-- the program accepted $NAME@0.2.0"
says host-added.log "-- the program accepted $NAME@0.1.0"
says host-added.log "@acme/weather's hosts change"
summary_starts host-added.log "$READ_ALL"
merge_pr >/dev/null

step "once it is merged, update in that project refuses 0.2.0 for its new host, and add $NAME@0.2.0 shows the host and takes it"
if in_project "$scratch/hosts/proj" update >"$scratch/hosts-update.log" 2>&1; then cat "$scratch/hosts-update.log" >&2; echo "Expected update to refuse 0.2.0, which reaches a new host; it took it." >&2; exit 1; fi
says hosts-update.log "UPDATE_NEW_HOSTS"
says hosts-update.log "listen-fire add $NAME@0.2.0"
in_project "$scratch/hosts/proj" add "$NAME@0.2.0" --yes >"$scratch/hosts-add-2.log" 2>&1 || { cat "$scratch/hosts-add-2.log" >&2; echo "Expected add of $NAME@0.2.0 to work; it failed." >&2; exit 1; }
says hosts-add-2.log "$MORE"
[ "$(lock_field "$scratch/hosts/proj" version)" = "0.2.0" ] || { cat "$scratch/hosts/proj/lf.lock" >&2; echo "Expected lf.lock to pin 0.2.0." >&2; exit 1; }

step "a pull request adds 0.3.0 alone: one added line, and the summary says only new versions"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v3, $v2, $v1"
changed="$(in_pr diff --numstat)"
[ "$changed" = "$(printf '1\t0\t%s' "$ENTRY")" ] || { in_pr diff >&2; echo "Expected the release to add one line and remove none; git counts \"$changed\"." >&2; exit 1; }
in_pr diff | grep '^[+-][^+-]'
commit_in "$pr" "list 0.3.0" >/dev/null
expect_pass release.log --pull-request
says release.log "-- the program accepted $NAME@0.3.0"
last_line_is release.log "== only new versions; the program accepted each one"
summary_starts release.log "$ONLY_NEW"
release_pr="$(in_pr rev-parse HEAD)"

step "a pull request adds 0.3.0 with another release's checksum: the program refuses it"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "\"0.3.0\": \"$sum1\", $v2, $v1"
commit_in "$pr" "0.3.0 with a wrong checksum" >/dev/null
expect_fail wrong-sum.log --pull-request
says wrong-sum.log "MODULE_CHECKSUM_NOT_LISTED"
says wrong-sum.log "$sum1"
pr_from "$release_pr"
listed3="$(merge_pr)"

step "a pull request changes the checksum of 0.1.0, which is listed: the check fails and names both checksums"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v3, $v2, \"0.1.0\": \"$sum3\""
commit_in "$pr" "change a checksum" >/dev/null
expect_fail changed.log --pull-request
says changed.log "listed at the base commit with $sum1, and this change gives it $sum3"

step "a pull request removes 0.1.0, which is listed: the check fails"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v3, $v2"
commit_in "$pr" "remove 0.1.0" >/dev/null
expect_fail removed-version.log --pull-request
says removed-version.log "$NAME 0.1.0 is listed at the base commit with $sum1, and this change removes it."

step "a pull request deletes the entry: the check fails"
pr_start
rm "$pr/$ENTRY"
commit_in "$pr" "delete the entry" >/dev/null
expect_fail removed-entry.log --pull-request
says removed-entry.log "this change removes it"

step "a pull request moves the entry to another name: the old path fails as removed, and the new one fails its path"
pr_start
in_pr mv "$ENTRY" list/@acme/weather2.json
commit_in "$pr" "move the entry" >/dev/null
expect_fail moved.log --pull-request
says moved.log "list/@acme/weather.json: removed"
says moved.log "Expected the entry for @acme/weather at list/@acme/weather.json"

step "a pull request moves the address to a mirror that serves the same releases: every listed version is added from it, and a reviewer reads the change"
MIRROR="$registry/acme/weather-mirror"
m1="$(publish 0.1.0 "$HOST" "$MIRROR")"
m2="$(publish 0.2.0 "$HOST,$MORE" "$MIRROR")"
m3="$(publish 0.3.0 "$HOST,$MORE" "$MIRROR")"
[ "$m1 $m2 $m3" = "$v1 $v2 $v3" ] || { echo "Expected the same releases at the mirror to have the same checksums; found $m1 $m2 $m3 for $v1 $v2 $v3." >&2; exit 1; }
pr_start
write_entry "$pr" "$MIRROR" "$HOST,$MORE" "$v3, $v2, $v1"
commit_in "$pr" "move to the mirror" >/dev/null
expect_pass address.log --pull-request
for version in 0.1.0 0.2.0 0.3.0; do says address.log "-- the program accepted $NAME@$version"; done
says address.log "@acme/weather's address changes"
summary_starts address.log "$READ_ALL"

step "a pull request moves the address to a registry that serves another build of 0.1.0: the program refuses it by its checksum"
REBUILT="$registry/acme/weather-rebuilt"
r1="$(publish 0.1.0 "$HOST" "$REBUILT" "other build")"
publish 0.2.0 "$HOST,$MORE" "$REBUILT" >/dev/null
publish 0.3.0 "$HOST,$MORE" "$REBUILT" >/dev/null
[ "$r1" != "$v1" ] || { echo "Expected another build of 0.1.0 to have another checksum; both are $v1." >&2; exit 1; }
pr_start
write_entry "$pr" "$REBUILT" "$HOST,$MORE" "$v3, $v2, $v1"
commit_in "$pr" "move to a registry with another build" >/dev/null
expect_fail rebuilt.log --pull-request
says rebuilt.log "-- the program accepted $NAME@0.3.0"
says rebuilt.log "MODULE_CHECKSUM_NOT_LISTED"
says rebuilt.log "failed: $ENTRY: listen-fire add $NAME@0.1.0 --yes was refused"

step "a pull request edits a script and adds a version: it gets no entry check, and the check names the script"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "\"0.3.0\": \"$sum1\", $v2, $v1"
printf '\nexit 0\n' >>"$pr/scripts/check-entry.mjs"
commit_in "$pr" "a script and an entry" >/dev/null
expect_fail script.log --pull-request
says script.log "This pull request changes 1 files outside list/:"
says script.log '"scripts/check-entry.mjs"'
says script.log "A maintainer reads every file of it."
says_not script.log "listen-fire add"
last_line_is script.log "== FAILED: this pull request changes files outside list/"
summary_starts script.log "$READ_ALL"

step "a pull request commits a program under .programs/: it gets no entry check, and the check names the file"
pr_start
mkdir -p "$pr/.programs/9.9.9/bin"
printf '#!/bin/sh\necho "listen-fire 9.9.9"\n' >"$pr/.programs/9.9.9/bin/listen-fire"
chmod +x "$pr/.programs/9.9.9/bin/listen-fire"
commit_in "$pr" "a program" >/dev/null
expect_fail programs.log --pull-request
says programs.log '".programs/9.9.9/bin/listen-fire"'
says_not programs.log "listen-fire add"

step "a pull request changes only the readme: Markdown gets no exception"
pr_start
printf '\nA line.\n' >>"$pr/README.md"
commit_in "$pr" "readme" >/dev/null
expect_fail readme.log --pull-request
says readme.log '"README.md"'

step "a pull request holds a link to a file outside list/, a link at a device, a folder where a file goes, and names with a newline, a leading dash, a right to left mark or a control character: each is refused, by name, escaped"
pr_start
mkdir -p "$pr/list/@acme/folder.json" "$pr/list/@acme"
ln -s ../../README.md "$pr/list/@acme/link.json"
ln -s /dev/zero "$pr/list/@acme/device.json"
printf '{}\n' >"$pr/list/@acme/folder.json/inner.json"
printf '{}\n' >"$pr/list/@acme/$(printf 'new\nline.json')"
printf '{}\n' >"$pr/list/@acme/-rf.json"
printf '{}\n' >"$pr/list/-x.json"
printf '{}\n' >"$pr/list/@acme/$(printf '\342\200\256nosj.json')"
printf '{}\n' >"$pr/list/@acme/$(printf 'c1\302\205.json')"
commit_in "$pr" "hostile names" >/dev/null
in_pr ls-tree -r --full-tree HEAD -- list
expect_fail names.log --pull-request
says names.log '"list/@acme/link.json": expected a plain file; found git mode 120000'
says names.log '"list/@acme/device.json": expected a plain file; found git mode 120000'
says names.log '"list/@acme/folder.json/inner.json": expected only entries under list/'
says names.log '"list/@acme/new\nline.json": expected only entries under list/'
says names.log '"list/@acme/-rf.json": expected only entries under list/'
says names.log '"list/-x.json": expected only entries under list/'
says names.log '"list/@acme/\u202enosj.json": expected only entries under list/'
says names.log '"list/@acme/c1\u0085.json": expected only entries under list/'
says_not names.log "listen-fire add"
says_not names.log "# The listen-fire modules list"
summary_starts names.log "$READ_ALL"

step "a pull request touches 11 paths under list/: the check refuses it before it reads any"
pr_start
for n in 1 2 3 4 5 6 7 8 9 10 11; do printf '{}\n' >"$pr/list/@acme/many-$n.json"; done
commit_in "$pr" "eleven entries" >/dev/null
expect_fail many.log --pull-request
says many.log "This change touches 11 paths under list/. Expected at most 10, so the check read none of them."
says_not many.log "== list/"

step "a pull request makes the entry larger than 64 KiB: it is refused by its size, unread"
pr_start
head -c 65537 /dev/zero | tr '\0' ' ' >"$pr/$ENTRY"
commit_in "$pr" "a large entry" >/dev/null
expect_fail large.log --pull-request
says large.log "\"$ENTRY\": expected at most 65536 bytes, which is all listen-fire reads of an entry; found 65537."

step "the base checkout has no commit, or only the last one: the check fails before it reads the pull request"
pr_start
mkdir "$scratch/no-commit"
git -C "$scratch/no-commit" init -q
expect_fail no-base.log "$scratch/no-commit" "$(in_pr rev-parse HEAD)"
says no-base.log "Expected the base branch checked out at $scratch/no-commit; found no commit there."
summary_starts no-base.log "$READ_ALL"
git clone -q --depth 1 "file://$repo" "$scratch/shallow"
expect_fail shallow.log "$scratch/shallow" "$(in_pr rev-parse HEAD)"
says shallow.log "found a shallow clone"

step "without LF_PROGRAM, the check runs no program and fails"
if (cd "$repo" && env -u LF_PROGRAM scripts/check-pull-request.sh --allow-this-machine . "$(in_pr rev-parse HEAD)") >"$scratch/no-program.log" 2>&1; then cat "$scratch/no-program.log" >&2; echo "Expected the check to fail without LF_PROGRAM." >&2; exit 1; fi
says no-program.log "Expected LF_PROGRAM to name the listen-fire program to run"

step "a pull request adds a submodule entry (a gitlink) under list/, or one outside it: the first is refused by its git mode, the second as a file outside list/"
pr_start
in_pr update-index --add --cacheinfo "160000,$(in_pr rev-parse HEAD),list/@acme/sub.json"
in_pr commit -q -m "a gitlink under list/"
expect_fail gitlink-in.log --pull-request
says gitlink-in.log '"list/@acme/sub.json": expected a plain file; found git mode 160000'
says_not gitlink-in.log "listen-fire add"
pr_start
in_pr update-index --add --cacheinfo "160000,$(in_pr rev-parse HEAD),vendor/sub"
in_pr commit -q -m "a gitlink outside list/"
expect_fail gitlink-out.log --pull-request
says gitlink-out.log "This pull request changes 1 files outside list/:"
says gitlink-out.log '"vendor/sub"'

step "a pull request makes the entry a program (git mode 100755) and changes nothing else: it is refused by its mode"
pr_start
in_pr update-index --chmod=+x "$ENTRY"
in_pr commit -q -m "the entry as a program"
in_pr diff --summary HEAD~1 HEAD
expect_fail mode.log --pull-request
says mode.log "\"$ENTRY\": expected a plain file; found git mode 100755"
says_not mode.log "listen-fire add"

step "a pull request writes into list/.gitkeep: it is refused, as list/.gitkeep stays empty"
pr_start
printf '{}\n' >"$pr/list/.gitkeep"
commit_in "$pr" "a gitkeep with text" >/dev/null
expect_fail gitkeep.log --pull-request
says gitkeep.log '"list/.gitkeep": expected list/.gitkeep to stay an empty file.'

step "a pull request's tree names the entry twice, first with a changed checksum, then as main has it: it is refused, and no entry is read"
pr_start
hostile="$(write_entry "$scratch/twice" "$ADDRESS" "$HOST,$MORE" "$v3, $v2, \"0.1.0\": \"$sum3\"" && in_pr hash-object -w "$scratch/twice/$ENTRY")"
as_main="$(in_pr rev-parse "HEAD:$ENTRY")"
# Git writes no such tree itself, so the folder @acme is written byte by byte, holding weather.json twice.
acme="$(node -e '
  const [first, second] = process.argv.slice(1);
  const item = (object) => Buffer.concat([Buffer.from("100644 weather.json\0"), Buffer.from(object, "hex")]);
  process.stdout.write(Buffer.concat([item(first), item(second)]));
' "$hostile" "$as_main" | in_pr hash-object -t tree --literally -w --stdin)"
list_tree="$( { in_pr ls-tree HEAD:list | grep -v $'\t@acme$'; printf '040000 tree %s\t@acme\n' "$acme"; } | in_pr mktree)"
root_tree="$( { in_pr ls-tree HEAD | grep -v $'\tlist$'; printf '040000 tree %s\tlist\n' "$list_tree"; } | in_pr mktree)"
twice="$(in_pr commit-tree "$root_tree" -p HEAD -m "one path twice")"
in_pr update-ref HEAD "$twice"
in_pr ls-tree -r HEAD -- list/@acme
expect_fail twice.log --pull-request
says twice.log "\"$ENTRY\": expected each path once in commit $twice; its tree names this one twice."
says_not twice.log "listen-fire add"
summary_starts twice.log "$READ_ALL"

step "an entry's address on this machine is refused without --allow-this-machine; an IP address, and a name whose last label is localhost, localdomain, local, internal, lan, home, test, example or invalid, always; and in GitHub Actions that argument is refused"
pr_start
write_entry "$pr" "$ADDRESS" "$MORE,$HOST" "$v3, $v2, $v1"
commit_in "$pr" "hosts in another order" >/dev/null
ALLOW=()
expect_fail this-machine.log --pull-request
ALLOW=(--allow-this-machine)
says this-machine.log "Expected \"address\" to name its registry by a public domain name, such as \"ghcr.io/acme/weather\"; found \"$ADDRESS\"."
says_not this-machine.log "listen-fire add"
address_is() {
  # address_is <address> <arguments of check-entry.mjs>…: check-entry.mjs refuses an entry at that address.
  local address="$1"
  shift
  mkdir -p "$scratch/addresses/list/@acme"
  node -e '
    const [file, address] = process.argv.slice(1);
    require("node:fs").writeFileSync(file, `${JSON.stringify({ name: "@acme/weather", address, hosts: [], source: "https://github.com/acme/weather", versions: { "0.1.0": `sha256:${"0".repeat(64)}` } }, null, 2)}\n`);
  ' "$scratch/addresses/$ENTRY" "$address"
  if node "$repo/scripts/check-entry.mjs" "$scratch/addresses" "$ENTRY" "$@" >"$scratch/address.log" 2>&1; then cat "$scratch/address.log" >&2; echo "Expected check-entry.mjs to refuse the address $address; it passed." >&2; exit 1; fi
  says address.log "to name its registry by a public domain name"
}
for address in localhost:5000/acme/weather registry.localhost/acme/weather "127.0.0.1:5000/acme/weather" "[::1]:5000/acme/weather"; do address_is "$address"; done
for address in 1.2.3.4/acme/weather 10.0.0.1:5000/acme/weather 0x7f.1/acme/weather; do address_is "$address" --allow-this-machine; done
# A name a resolver may answer with this machine or its network. A name in .localhost is this machine, refused above without
# --allow-this-machine; the others are refused even where --allow-this-machine lets this machine through.
for label in localdomain local internal lan home test example invalid; do address_is "registry.$label:5000/acme/weather" --allow-this-machine; done
node -e '
  const [file] = process.argv.slice(1);
  const fs = require("node:fs");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/"address": "[^"]*"/, "\"address\": \"ghcr.io/acme/weather\""));
' "$scratch/addresses/$ENTRY"
node "$repo/scripts/check-entry.mjs" "$scratch/addresses" "$ENTRY" >"$scratch/address.log" 2>&1 || { cat "$scratch/address.log" >&2; echo "Expected ghcr.io/acme/weather to pass." >&2; exit 1; }
echo "ghcr.io/acme/weather passes"
CHECK_ENV=(GITHUB_ACTIONS=true)
expect_fail actions-allow.log --pull-request
CHECK_ENV=()
says actions-allow.log "Expected no --allow-this-machine in GitHub Actions; found it."
says_not actions-allow.log "listen-fire add"

step "in GitHub Actions the log is one ::stop-commands:: block with a new token, and an entry's JSON error is escaped; the program runs without the files GitHub gives a step"
pr_start
printf 'x\n::warning::hostile\n' >"$pr/$ENTRY"
commit_in "$pr" "not JSON" >/dev/null
ALLOW=()
CHECK_ENV=(GITHUB_ACTIONS=true)
expect_fail actions.log --pull-request
first_token="$(head -n 1 "$scratch/actions.log")"
expect_fail actions-again.log --pull-request
ALLOW=(--allow-this-machine)
CHECK_ENV=()
token="$(sed -n '1s/^::stop-commands::\([0-9a-f]\{32\}\)$/\1/p' "$scratch/actions.log")"
[ -n "$token" ] || { cat "$scratch/actions.log" >&2; echo "Expected the log to start with ::stop-commands:: and 32 hex digits." >&2; exit 1; }
last_line_is actions.log "::$token::"
[ "$(head -n 1 "$scratch/actions-again.log")" != "$first_token" ] || { echo "Expected a new token for each run." >&2; exit 1; }
says actions.log 'x\n::warnin'
if sed '1d;$d' "$scratch/actions.log" | grep -q '^::'; then cat "$scratch/actions.log" >&2; echo "Expected no line of the log but the first and the last to start with ::." >&2; exit 1; fi
echo "the log is one block with token $token, and no line starts a workflow command"
# A stand-in program that notes which of the files GitHub gives a step it can see, then runs listen-fire.
mkdir -p "$scratch/seen"
printf '#!/bin/sh\necho ran >>"$SEEN"\nenv | grep "^GITHUB_" >>"$SEEN" || true\nexec "$REAL_PROGRAM" "$@"\n' >"$scratch/seen/listen-fire"
chmod +x "$scratch/seen/listen-fire"
pr_start
write_entry "$pr" "$ADDRESS" "$MORE,$HOST" "$v3, $v2, $v1"
commit_in "$pr" "hosts in another order" >/dev/null
CHECK_ENV=(LF_PROGRAM="$scratch/seen/listen-fire" REAL_PROGRAM="$lf" SEEN="$scratch/seen/env" GITHUB_OUTPUT="$scratch/seen/output" GITHUB_ENV="$scratch/seen/env-file" GITHUB_PATH="$scratch/seen/path" GITHUB_STATE="$scratch/seen/state")
expect_pass seen.log --pull-request
CHECK_ENV=()
grep -q '^ran$' "$scratch/seen/env" || { echo "Expected the stand-in program to run." >&2; exit 1; }
if grep -E '^GITHUB_(STEP_SUMMARY|OUTPUT|ENV|PATH|STATE)=' "$scratch/seen/env"; then echo "Expected the program to see none of the files GitHub gives a step; it saw the lines above." >&2; exit 1; fi
echo "the program ran $(grep -c '^ran$' "$scratch/seen/env") times and saw none of GITHUB_STEP_SUMMARY, GITHUB_OUTPUT, GITHUB_ENV, GITHUB_PATH, GITHUB_STATE"

step "fetch-pull-request.sh fetches the head as objects only, by the pull request's ref, refuses a ref that a newer push moved, and refuses a number or a head commit that is not one before any git command"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v3, $v2, $v1"
printf '{}\n' >"$pr/list/@acme/fetched-only.json"
commit_in "$pr" "a file that must not reach main's folder" >/dev/null
fetched="$(fetch_pr)"
cat "$scratch/fetch.log"
[ ! -e "$repo/list/@acme/fetched-only.json" ] && [ -z "$(in_repo status --porcelain)" ] || { in_repo status --porcelain >&2; echo "Expected main's folder unchanged by the fetch." >&2; exit 1; }
[ "$(in_repo rev-parse refs/pull-request/head)" = "$fetched" ] || { echo "Expected main to hold the head at refs/pull-request/head." >&2; exit 1; }
in_pr commit -q --allow-empty -m "a newer push"
in_pr update-ref "refs/pull/$PR_NUMBER/head" HEAD
if (cd "$repo" && scripts/fetch-pull-request.sh . "$PR_NUMBER" "$fetched") >"$scratch/moved.log" 2>&1; then cat "$scratch/moved.log" >&2; echo "Expected the fetch to refuse a ref that moved." >&2; exit 1; fi
says moved.log "Expected pull request $PR_NUMBER's head at $fetched; origin has $(in_pr rev-parse HEAD). A newer push moved it"
if (cd "$repo" && scripts/fetch-pull-request.sh . "7; touch x" "$fetched") >"$scratch/bad-number.log" 2>&1; then echo "Expected the fetch to refuse a number that is not one." >&2; exit 1; fi
says bad-number.log "Expected a pull request's number; found"
# A stand-in git that leaves a mark: a head commit that is not one is refused before any git command runs.
mkdir -p "$scratch/marking-git"
printf '#!/bin/sh\necho "$@" >>"$GIT_MARK"\nexit 1\n' >"$scratch/marking-git/git"
chmod +x "$scratch/marking-git/git"
for head in "${fetched:0:39}" "$(echo "$fetched" | tr a-f A-F)" "${fetched}0" "--upload-pack=touch x" "$fetched; touch x"; do
  if (cd "$repo" && PATH="$scratch/marking-git:$PATH" GIT_MARK="$scratch/git.mark" scripts/fetch-pull-request.sh . "$PR_NUMBER" "$head") >"$scratch/bad-head.log" 2>&1; then echo "Expected the fetch to refuse the head commit $head." >&2; exit 1; fi
  says bad-head.log "Expected the pull request's head commit as 40 or 64 lower case hex digits; found"
  [ ! -e "$scratch/git.mark" ] || { cat "$scratch/git.mark" >&2; echo "Expected no git command for the head commit $head; git ran as above." >&2; exit 1; }
done

step "a person adds $NAME by its address: the program reads no list and says so"
mkdir "$scratch/by-address"
in_project "$scratch/by-address" init proj >/dev/null
in_project "$scratch/by-address/proj" add "$ADDRESS@0.1.0" --yes >"$scratch/by-address.log" 2>&1 || { cat "$scratch/by-address.log" >&2; echo "Expected add by address to work; it failed." >&2; exit 1; }
says by-address.log "You gave its address, so it is not from the modules list."

step "a project adds $NAME@0.3 by name, 0.3.1 is released with a pull request of one line, and update takes it"
v31="$(publish 0.3.1 "$HOST,$MORE" "$ADDRESS")"
sum31="$(checksum_of "$v31")"
mkdir "$scratch/by-name"
in_project "$scratch/by-name" init proj >/dev/null
in_project "$scratch/by-name/proj" add "$NAME@0.3" --yes >"$scratch/by-name.log" 2>&1 || { cat "$scratch/by-name.log" >&2; echo "Expected add of $NAME@0.3 by name to work; it failed." >&2; exit 1; }
[ "$(lock_field "$scratch/by-name/proj" version)/$(lock_field "$scratch/by-name/proj" listed)" = "0.3.0/true" ] || { cat "$scratch/by-name/proj/lf.lock" >&2; echo "Expected lf.lock to pin 0.3.0 with listed true." >&2; exit 1; }
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v31, $v3, $v2, $v1"
changed="$(in_pr diff --numstat)"
[ "$changed" = "$(printf '1\t0\t%s' "$ENTRY")" ] || { in_pr diff >&2; echo "Expected the release to add one line and remove none; git counts \"$changed\"." >&2; exit 1; }
commit_in "$pr" "list 0.3.1" >/dev/null
expect_pass release-031.log --pull-request
last_line_is release-031.log "== only new versions; the program accepted each one"
summary_starts release-031.log "$ONLY_NEW"
listed4="$(merge_pr)"
in_project "$scratch/by-name/proj" update >"$scratch/update.log" 2>&1 || { cat "$scratch/update.log" >&2; echo "Expected update to take 0.3.1; it failed." >&2; exit 1; }
cat "$scratch/update.log"
[ "$(lock_field "$scratch/by-name/proj" version)/$(lock_field "$scratch/by-name/proj" digest)" = "0.3.1/$sum31" ] || { cat "$scratch/by-name/proj/lf.lock" >&2; echo "Expected lf.lock to pin 0.3.1 at $sum31 after update." >&2; exit 1; }

step "with the list unreachable, check and install --frozen still work in a project that has the module"
dead="http://127.0.0.1:9/list"
LF_MODULES_LIST="$dead" in_project "$scratch/by-name/proj" check >"$scratch/dead-check.log" 2>&1 || { cat "$scratch/dead-check.log" >&2; echo "Expected check to work with the list unreachable; it failed." >&2; exit 1; }
tail -n 1 "$scratch/dead-check.log"
mkdir "$scratch/clean"
(cd "$scratch/by-name" && tar -c --exclude lf-modules proj) | tar -x -C "$scratch/clean"
LF_MODULES_LIST="$dead" in_project "$scratch/clean/proj" install --frozen >"$scratch/dead-install.log" 2>&1 || { cat "$scratch/dead-install.log" >&2; echo "Expected install --frozen to work with the list unreachable; it failed." >&2; exit 1; }
tail -n 1 "$scratch/dead-install.log"

step "the first push to main, with nothing before it: every entry is checked as new"
expect_pass first-push.log --push . 0000000000000000000000000000000000000000
for version in 0.1.0 0.2.0 0.3.0 0.3.1; do says first-push.log "-- the program accepted $NAME@$version"; done
says first-push.log "@acme/weather is new to the list"

step "a maintainer's push to main changes the checksum of 0.1.0: the check reports it and passes; a push that puts it back does the same"
write_entry "$repo" "$ADDRESS" "$HOST,$MORE" "$v31, $v3, $v2, \"0.1.0\": \"$sum3\""
wrong="$(commit_in "$repo" "a checksum changed by hand")"
expect_pass push-changed.log --push . "$listed4"
says push-changed.log "$NAME 0.1.0 is listed at the base commit with $sum1, and this change gives it $sum3. A maintainer did this."
summary_starts push-changed.log "$READ_ALL"
write_entry "$repo" "$ADDRESS" "$HOST,$MORE" "$v31, $v3, $v2, $v1"
commit_in "$repo" "the checksum put back" >/dev/null
expect_pass push-back.log --push . "$wrong"
says push-back.log "and this change gives it $sum1. A maintainer did this."

step "a push whose earlier commit is missing from main's history fails, and says to find out how the push happened"
expect_fail missing-before.log --push . 0123456789abcdef0123456789abcdef01234567
says missing-before.log "Expected the commit before the push, 0123456789abcdef0123456789abcdef01234567, in main's history; found none."
summary_starts missing-before.log "$READ_ALL"

step "a maintainer removes 0.1.0 by a push; a pull request that adds it again with its old checksum fails and names that commit; the maintainer restores it by a push"
before_removal="$(in_repo rev-parse HEAD)"
write_entry "$repo" "$ADDRESS" "$HOST,$MORE" "$v31, $v3, $v2"
removal="$(commit_in "$repo" "remove @acme/weather 0.1.0")"
expect_pass push-removed.log --push . "$before_removal"
says push-removed.log "$NAME 0.1.0 is listed at the base commit with $sum1, and this change removes it. A maintainer did this."
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v31, $v3, $v2, $v1"
commit_in "$pr" "add 0.1.0 again" >/dev/null
expect_fail readded.log --pull-request
says readded.log "$NAME 0.1.0 was listed before with $sum1, commit $removal removed it, and this change adds it again. Expected a removed version to stay removed."
says_not readded.log "listen-fire add"
summary_starts readded.log "$READ_ALL"
write_entry "$repo" "$ADDRESS" "$HOST,$MORE" "$v31, $v3, $v2, $v1"
commit_in "$repo" "restore @acme/weather 0.1.0" >/dev/null
expect_pass push-restored.log --push . "$removal"
says push-restored.log "commit $removal removed it, and this change adds it again. A maintainer did this."

step "a maintainer's push changes the readme: every entry's newest version is added again"
before_readme="$(in_repo rev-parse HEAD)"
printf '\nA maintainer'"'"'s line.\n' >>"$repo/README.md"
readme="$(commit_in "$repo" "readme")"
expect_pass push-readme.log --push . "$before_readme"
says push-readme.log "This push changes 1 files outside list/, so the check adds the newest version of every entry."
says push-readme.log "-- listen-fire add $NAME --yes"
last_line_is push-readme.log "== nothing the program reads changed; the program accepted the newest version of each entry"

step "the history walk reads only the entries a change touches: that readme push walked none, and a push that touched the entry walked its history"
node "$repo/scripts/read-change.mjs" --repo "$repo" --before "$before_readme" --after "$readme" --out "$scratch/walk-readme" --every-entry >"$scratch/walk-readme.json"
node "$repo/scripts/read-change.mjs" --repo "$repo" --before "$listed4" --after "$wrong" --out "$scratch/walk-touched" >"$scratch/walk-touched.json"
node -e '
  const fs = require("node:fs");
  const [untouched, touched] = process.argv.slice(1).map((file) => JSON.parse(fs.readFileSync(file, "utf8")).entries);
  if (untouched.length !== 1 || untouched[0].history !== null) { console.error(JSON.stringify(untouched)); console.error("Expected the entry the readme push did not touch to have no history read."); process.exit(1); }
  if (touched.length !== 1 || touched[0].history === null) { console.error(JSON.stringify(touched)); console.error("Expected the entry the push touched to have its history read."); process.exit(1); }
  console.log("untouched: no history read; touched: history read");
' "$scratch/walk-readme.json" "$scratch/walk-touched.json"

step "a pull request based on the commit before that push adds a version: main's readme differs, so it fails and says to bring the branch up to date"
pr_from "$before_readme"
publish 0.4.0 "$HOST,$MORE" "$ADDRESS" >"$scratch/v4.line"
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$(cat "$scratch/v4.line"), $v31, $v3, $v2, $v1"
commit_in "$pr" "list 0.4.0 from an old commit" >/dev/null
expect_fail old-base.log --pull-request
says old-base.log '"README.md"'
says old-base.log "If your branch is behind main, bring it up to date with main first"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$(cat "$scratch/v4.line"), $v31, $v3, $v2, $v1"
commit_in "$pr" "list 0.4.0" >/dev/null
expect_pass new-base.log --pull-request
summary_starts new-base.log "$ONLY_NEW"
merge_pr >/dev/null

step "the registry's file for 0.4.0, the newest, is replaced after it was listed: the next push's check fails, as add refuses it"
v4="$(cat "$scratch/v4.line")"
sum4="$(checksum_of "$v4")"
other="$(publish 0.4.0 "$HOST,$MORE" "$registry/acme/weather-other" "other build")"
[ "$other" != "$v4" ] || { echo "Expected another build of 0.4.0 to have another checksum; both are $v4." >&2; exit 1; }
cat >"$scratch/replace.mjs" <<'EOF'
// Puts the release a tag names in one repository of the fake registry under the same tag in another,
// as an author who pushes over a released version would. The push password is in PUSH_PASSWORD.
const [registry, from, to, tag] = process.argv.slice(2);
const MANIFEST = 'application/vnd.oci.image.manifest.v1+json';
const base = `http://${registry}`;
const token = async (scope, password) => {
  const headers = password === undefined ? {} : { authorization: `Basic ${Buffer.from(`listen-fire:${password}`).toString('base64')}` };
  const answer = await fetch(`${base}/token?scope=${encodeURIComponent(scope)}`, { headers });
  if (!answer.ok) throw new Error(`the token for ${scope} was refused: ${answer.status}`);
  return (await answer.json()).token;
};
const ok = async (answer, what) => {
  if (!answer.ok) throw new Error(`${what}: ${answer.status} ${await answer.text()}`);
  return answer;
};
const pull = await token(`repository:${from}:pull`);
const read = { authorization: `Bearer ${pull}` };
const manifest = Buffer.from(await (await ok(await fetch(`${base}/v2/${from}/manifests/${tag}`, { headers: { ...read, accept: MANIFEST } }), 'reading the manifest')).arrayBuffer());
const parsed = JSON.parse(manifest.toString('utf8'));
const push = await token(`repository:${to}:pull,push`, process.env.PUSH_PASSWORD);
const write = { authorization: `Bearer ${push}` };
for (const { digest } of [parsed.config, ...parsed.layers]) {
  const bytes = Buffer.from(await (await ok(await fetch(`${base}/v2/${from}/blobs/${digest}`, { headers: read }), `reading ${digest}`)).arrayBuffer());
  const started = await ok(await fetch(`${base}/v2/${to}/blobs/uploads/`, { method: 'POST', headers: write }), 'starting an upload');
  const location = new URL(started.headers.get('location'), base);
  location.searchParams.set('digest', digest);
  await ok(await fetch(location, { method: 'PUT', headers: write, body: bytes }), `uploading ${digest}`);
}
await ok(await fetch(`${base}/v2/${to}/manifests/${tag}`, { method: 'PUT', headers: { ...write, 'content-type': MANIFEST }, body: manifest }), 'putting the manifest');
console.log(`${to}:${tag} now serves ${from}:${tag}`);
EOF
PUSH_PASSWORD="$password" node "$scratch/replace.mjs" "$registry" acme/weather-other acme/weather 0.4.0
before_replaced="$(in_repo rev-parse HEAD)"
printf '\nAnother line.\n' >>"$repo/README.md"
commit_in "$repo" "readme again" >/dev/null
expect_fail replaced.log --push . "$before_replaced"
says replaced.log "MODULE_CHECKSUM_NOT_LISTED"
says replaced.log "$sum4"
says replaced.log "failed: $ENTRY: listen-fire add $NAME --yes was refused"
summary_starts replaced.log "$READ_ALL"

step "a pull request of two commits lists 0.5.0, then takes it out and lists 0.5.1: merged commit by commit, the history would refuse 0.5.0 for good; squashed into one commit, nothing is refused"
v50="$(publish 0.5.0 "$HOST,$MORE" "$ADDRESS")"
v51="$(publish 0.5.1 "$HOST,$MORE" "$ADDRESS")"
sum50="$(checksum_of "$v50")"
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v50, $v4, $v31, $v3, $v2, $v1"
commit_in "$pr" "list 0.5.0" >/dev/null
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v51, $v4, $v31, $v3, $v2, $v1"
took_out="$(commit_in "$pr" "take 0.5.0 out, list 0.5.1")"
expect_pass two-commits.log --pull-request
summary_starts two-commits.log "$ONLY_NEW"
# What a rebase merge would do, in a copy of main: both commits land, and a later pull request adding 0.5.0 is refused.
git clone -q "$repo" "$scratch/rebased"
in_git "$scratch/rebased" fetch -q "$pr" HEAD
in_git "$scratch/rebased" merge -q --ff-only FETCH_HEAD
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v51, $v50, $v4, $v31, $v3, $v2, $v1"
later="$(commit_in "$pr" "list 0.5.0 again")"
in_git "$scratch/rebased" fetch -q "$pr" HEAD
if (cd "$scratch/rebased" && LF_PROGRAM="$lf" scripts/check-pull-request.sh --allow-this-machine . "$later") >"$scratch/rebased.log" 2>&1; then cat "$scratch/rebased.log" >&2; echo "Expected the copy merged commit by commit to refuse 0.5.0." >&2; exit 1; fi
says rebased.log "$NAME 0.5.0 was listed before with $sum50, commit $took_out removed it"
# What this repository does: one commit.
in_pr reset -q --hard "$took_out"
before_squash="$(in_repo rev-parse HEAD)"
in_repo fetch -q "$pr" HEAD
in_repo merge -q --squash FETCH_HEAD
squashed="$(in_git "$repo" commit -q -m "list 0.5.1 (squashed)" && in_repo rev-parse HEAD)"
[ "$(in_repo rev-list --count "$before_squash..$squashed")" = 1 ] || { in_repo log --oneline -4 >&2; echo "Expected the two commits to land on main as one." >&2; exit 1; }
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v51, $v50, $v4, $v31, $v3, $v2, $v1"
commit_in "$pr" "list 0.5.0" >/dev/null
expect_pass after-squash.log --pull-request
says after-squash.log "-- the program accepted $NAME@0.5.0"
summary_starts after-squash.log "$ONLY_NEW"

step "a maintainer removes 0.3.1 on a branch and merges it with a merge commit: a pull request adding 0.3.1 again fails, naming the merge commit"
in_repo switch -q -c removal
write_entry "$repo" "$ADDRESS" "$HOST,$MORE" "$v51, $v4, $v3, $v2, $v1"
commit_in "$repo" "remove @acme/weather 0.3.1 on a branch" >/dev/null
in_repo switch -q main
in_repo merge -q --no-ff -m "merge the removal of 0.3.1" removal
in_repo branch -q -D removal
merged="$(in_repo rev-parse HEAD)"
in_repo log --oneline --graph -3
pr_start
write_entry "$pr" "$ADDRESS" "$HOST,$MORE" "$v51, $v4, $v31, $v3, $v2, $v1"
commit_in "$pr" "add 0.3.1 again" >/dev/null
expect_fail through-merge.log --pull-request
says through-merge.log "$NAME 0.3.1 was listed before with $sum31, commit $merged removed it, and this change adds it again."

step "a maintainer deletes the entry by a push; a pull request that adds it again fails and names that commit"
before_delete="$(in_repo rev-parse HEAD)"
rm "$repo/$ENTRY"
deletion="$(commit_in "$repo" "remove @acme/weather")"
expect_pass push-deleted.log --push . "$before_delete"
says push-deleted.log "$ENTRY was removed by a maintainer."
pr_start
in_git "$repo" show "$before_delete:$ENTRY" >"$scratch/entry-again.json"
mkdir -p "$pr/list/@acme"
cp "$scratch/entry-again.json" "$pr/$ENTRY"
commit_in "$pr" "add the entry again" >/dev/null
expect_fail entry-again.log --pull-request
says entry-again.log "$NAME was in the list before, commit $deletion removed it, and this change adds it again. Expected a removed entry to stay removed."
says_not entry-again.log "listen-fire add"

step "check.yml runs on pull_request_target and push only, reads only, holds no secret, calls only scripts that exist, puts no expression in a run: block, and checks out, merges or applies no pull request"
# check_workflow <folder>: what the folder's .github/workflows/check.yml, and the scripts its steps call, may do.
check_workflow() {
  ruby -ryaml -e '
    Encoding.default_external = Encoding::UTF_8
    repo = ARGV[0]
    text = File.read(File.join(repo, ".github/workflows/check.yml"))
    flow = YAML.safe_load(text)
    fail_with = ->(why) { warn "check.yml: #{why}"; exit 1 }
    # YAML 1.1 reads the key `on` as true.
    triggers = flow.key?(true) ? flow[true] : flow["on"]
    fail_with.("expected the triggers pull_request_target and push, and no other; found #{triggers.keys.inspect}") unless triggers.is_a?(Hash) && triggers.keys.sort == %w[pull_request_target push]
    fail_with.("expected permissions contents: read; found #{flow["permissions"].inspect}") unless flow["permissions"] == { "contents" => "read" }
    fail_with.("expected no secrets.") if text.include?("secrets.")
    fail_with.("expected no environment") if text =~ /^\s*environment:/
    steps = flow["jobs"].values.flat_map { |job| fail_with.("expected no permissions on a job") if job.key?("permissions"); job["steps"] }
    # git, its options (-C <folder>, -c <setting>, --flag), then one of the commands that bring changes into a checkout; or gh pr checkout.
    takes_change = /\bgit(?:\s+-[Cc]\s+\S+|\s+--?[\w-]+(?:=\S+)?)*\s+(?:merge|pull|apply|am|cherry-pick)(?![\w-])|\bgh\s+pr\s+checkout\b/
    scripts = []
    steps.each do |step|
      if step["uses"].to_s.start_with?("actions/checkout")
        with = step["with"] || {}
        fail_with.("expected every checkout to be of main; one names #{with.slice("ref", "repository").inspect}") if with.key?("ref") || with.key?("repository")
      end
      run = step["run"].to_s
      scripts.concat(run.scan(%r{scripts/[A-Za-z0-9._-]+}))
      # An expression in shell text puts text from the event, such as the title of a pull request, into the command; env: is the way in.
      fail_with.("expected no ${{ in a run: block; found #{run.inspect}") if run.include?("${{")
      fail_with.("expected no step to check out a tree; found #{run.inspect}") if run =~ /\bgit\b.*\b(checkout|switch|worktree|restore|read-tree|reset|clone|archive|stash|checkout-index)\b/
      fail_with.("expected no step to take the changes of a pull request into the checkout; found #{run.inspect}") if run =~ takes_change
    end
    fail_with.("expected the workflow to call scripts") if scripts.empty?
    scripts.uniq.each do |script|
      path = File.join(repo, script)
      fail_with.("expected #{script} to exist and to be a program; it is not") unless File.file?(path) && File.executable?(path)
      body = File.read(path)
      fail_with.("expected #{script} to check out no tree; it runs one of git checkout, switch, worktree, restore, read-tree, reset, clone, archive or stash") if body =~ /\bgit\b[^\n]*\s(checkout|switch|worktree|restore|read-tree|reset|clone|archive|stash|checkout-index)\b/
      fail_with.("expected #{script} to take no change into the checkout; it runs one of git merge, pull, apply, am or cherry-pick, or gh pr checkout") if body =~ takes_change
    end
    puts "triggers #{triggers.keys.sort.join(", ")}; permissions contents: read; no secret; scripts #{scripts.uniq.join(", ")}; no expression in a run: block; no checkout, merge or apply of the pull request"
  ' "$1"
}
check_workflow "$repo"
# Each of these steps, added to a copy of the workflow, is refused by name.
mkdir -p "$scratch/flows"
refused_step() {
  # refused_step <what it must say> <a step, as one YAML line>
  local copy
  copy="$(mktemp -d "$scratch/flows/flow-XXXXXX")"
  mkdir -p "$copy/.github/workflows"
  cp "$repo/.github/workflows/check.yml" "$copy/.github/workflows/check.yml"
  printf '%s\n' "$2" >>"$copy/.github/workflows/check.yml"
  ln -s "$repo/scripts" "$copy/scripts"
  if check_workflow "$copy" >"$scratch/flow.log" 2>&1; then echo "Expected check.yml with the step \"$2\" to be refused; it passed." >&2; exit 1; fi
  says flow.log "$1"
}
refused_step 'expected no ${{ in a run: block' '      - run: echo "${{ github.event.pull_request.title }}"'
for command in "git merge FETCH_HEAD" "git pull origin refs/pull/7/head" "git apply change.patch" "gh pr checkout 7"; do
  refused_step "expected no step to take the changes of a pull request into the checkout" "      - run: $command"
done
refused_step "expected no step to check out a tree" "      - run: git checkout refs/pull-request/head"

step "program.sh installs only into a new folder, the release programs.json names, and refuses an installer whose checksum is not the one pinned"
release="$("$lf" --version)"
release="${release%%$'\n'*}"
release="${release#listen-fire }"
installs="$scratch/installs"
mkdir -p "$installs/bin" "$installs/copy/scripts"
cp "$repo/scripts/program.sh" "$installs/copy/scripts/"
# A stand-in for curl that hands over a local installer, and an installer that links this program in and leaves a mark.
cat >"$installs/bin/curl" <<'EOF'
#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done
cp "$FAKE_INSTALLER" "$out"
EOF
chmod +x "$installs/bin/curl"
printf '#!/bin/sh\nmkdir -p "$LF_PREFIX/bin"\nln -s "$REAL_PROGRAM" "$LF_PREFIX/bin/listen-fire"\ntouch "$MARK"\n' >"$installs/install.sh"
installer_sum="sha256:$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex"))' "$installs/install.sh")"
install_with() {
  # install_with <log> <programs.json text> <folder>
  printf '%s\n' "$2" >"$installs/copy/programs.json"
  rm -f "$installs/mark"
  PATH="$installs/bin:$PATH" FAKE_INSTALLER="$installs/install.sh" REAL_PROGRAM="$lf" MARK="$installs/mark" "$installs/copy/scripts/program.sh" "$3" >"$scratch/$1" 2>&1
}
if install_with placeholder.log '{"release": "<release>"}' "$installs/a"; then echo "Expected program.sh to refuse a text that names no release." >&2; exit 1; fi
says placeholder.log "Expected programs.json to name a listen-fire release to install"
install_with pinned.log "{\"release\": \"$release\", \"installer\": \"$installer_sum\"}" "$installs/b" || { cat "$scratch/pinned.log" >&2; echo "Expected program.sh to install with the pinned installer." >&2; exit 1; }
last_line_is pinned.log "$installs/b/bin/listen-fire"
if install_with again.log "{\"release\": \"$release\"}" "$installs/b"; then echo "Expected program.sh to refuse a folder that exists." >&2; exit 1; fi
says again.log "Expected a folder that does not exist yet"
if install_with other-pin.log "{\"release\": \"$release\", \"installer\": \"sha256:$(printf '0%.0s' $(seq 1 64))\"}" "$installs/c"; then echo "Expected program.sh to refuse an installer with another checksum." >&2; exit 1; fi
says other-pin.log "Nothing was run."
[ ! -e "$installs/mark" ] && [ ! -e "$installs/c" ] || { echo "Expected the installer with another checksum never to run." >&2; exit 1; }

step "the engine checkout is unchanged, and no folder the check made is left"
engine_after="$(git -C "$engine" status --short)"
[ "$engine_after" = "$engine_before" ] || { echo "Expected the engine checkout unchanged; git status was \"$engine_before\" and is \"$engine_after\"." >&2; exit 1; }
left="$(find "${TMPDIR:-/tmp}" -maxdepth 1 \( -name 'lf-modules-list-check-*' -o -name 'lf-modules-list-install-*' \) 2>/dev/null)"
[ -z "$left" ] || { echo "Expected the check to remove its folders; found $left." >&2; exit 1; }
echo "git status of $engine: ${engine_after:-(clean)}"

printf '\n%s steps ran.\n== every step passed\n' "$steps"
