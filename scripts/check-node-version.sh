#!/usr/bin/env bash
# The job "node version checked", for one Node version of one entry, exactly as
# .github/workflows/check.yml runs it.
#
#   scripts/check-node-version.sh [--registry <url>] [--no-signature-check] <checkout> <commit> <entry path> <version>
#
# <checkout> is main, with the scripts this job runs. <commit> is the pull
# request's head (fetched by scripts/fetch-pull-request.sh) or the commit of
# the push. It is data: scripts/read-change.mjs reads the entry from it through
# git, and scripts/check-entry.mjs checks the entry's forms again. Then
# scripts/check-node-version.mjs fetches the version from the npm registry,
# installs it the way listen-fire add does, with install scripts off, and
# compares every fact of the entry with what it measured or read. Nothing from
# the package or the pull request is run.
#
# The options are for test/node-version.test.mjs and its registry on
# 127.0.0.1; scripts/check-node-version.mjs refuses both in GitHub Actions.
# With GITHUB_STEP_SUMMARY set, the facts go to the summary, after the
# sentence "A maintainer reads every line below.": a reviewer reads them.
# In GitHub Actions, the whole log is one ::stop-commands:: block with a new
# random token, so no text from a package or a registry is read as a workflow
# command. The work happens in a new folder under $TMPDIR, removed at the end.
set -euo pipefail

block=""
end_block() { [ -z "$block" ] || printf '::%s::\n' "$block"; }
if [ "${GITHUB_ACTIONS:-}" = true ]; then
  exec 2>&1
  block="$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
  [ ${#block} -eq 32 ] || { echo "Expected 16 random bytes for the log's token; found none."; exit 1; }
  printf '::stop-commands::%s\n' "$block"
fi
trap end_block EXIT

READ_ALL="A maintainer reads every line below."
usage() {
  echo "usage: scripts/check-node-version.sh [--registry <url>] [--no-signature-check] <checkout> <commit> <entry path> <version>" >&2
  exit 2
}
options=()
while [ $# -gt 0 ]; do
  case "$1" in
    --registry) [ $# -ge 2 ] || usage; options+=(--registry "$2"); shift 2 ;;
    --no-signature-check) options+=(--no-signature-check); shift ;;
    *) break ;;
  esac
done
[ $# -eq 4 ] || usage
root="$(cd "$(dirname "$0")/.." && pwd)"
repo="$1"
commit="$2"
path="$3"
version="$4"

# summary <file>: the sentence, then the Markdown scripts/check-node-version.mjs wrote, every value inside a fenced block.
summary() {
  [ -n "${GITHUB_STEP_SUMMARY:-}" ] || return 0
  { printf '%s\n\n' "$READ_ALL"; cat "$1"; } >>"$GITHUB_STEP_SUMMARY"
}
# The message inside a fenced block longer than any run of backticks in it, so no text in it renders.
stop() {
  echo "$1" >&2
  echo "== FAILED: the check could not start" >&2
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n\n' "$READ_ALL" >>"$GITHUB_STEP_SUMMARY"
    node -e 'const text = process.argv[1]; const fence = "`".repeat(Math.max(3, 1 + Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length)))); process.stdout.write(`${fence}text\n${text}\n${fence}\n`)' "$1" >>"$GITHUB_STEP_SUMMARY"
  fi
  exit 1
}

[[ "$commit" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || stop "Expected the commit as 40 or 64 lower case hex digits; found \"$commit\"."
[[ "$version" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$ ]] || stop "Expected a version such as 0.1.0; found \"$version\"."
git -C "$repo" cat-file -e "$commit^{commit}" 2>/dev/null || stop "Expected the commit $commit in $repo; found none. scripts/fetch-pull-request.sh fetches a pull request's head."

scratch="$(mktemp -d "${TMPDIR:-/tmp}/lf-modules-list-node-XXXXXX")"
scratch="${scratch%/}"
finish() {
  case "$scratch" in
    */lf-modules-list-node-*) rm -rf "$scratch" ;;
  esac
  end_block
}
trap finish EXIT

node "$root/scripts/read-change.mjs" --repo "$repo" --before "" --after "$commit" --out "$scratch/change" --every-entry >"$scratch/plan.json" ||
  stop "Expected scripts/read-change.mjs to read the entries at $commit; it failed, as above."
held="$(node -e 'const plan = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")); const found = plan.entries.find((e) => e.path === process.argv[2] && e.after !== null); process.stdout.write(found ? found.after : "")' "$scratch/plan.json" "$path")"
[ -n "$held" ] || stop "Expected an entry at $path in $commit, as scripts/read-change.mjs reads one; found none."
node "$root/scripts/check-entry.mjs" "$held" "$path" </dev/null >/dev/null || stop "Expected the entry at $path to pass scripts/check-entry.mjs; it did not, as above."

printf '== %s %s\n' "$path" "$version"
if node "$root/scripts/check-node-version.mjs" "$held/$path" "$version" --summary "$scratch/summary" "${options[@]+"${options[@]}"}" </dev/null; then
  summary "$scratch/summary"
else
  [ -f "$scratch/summary" ] && summary "$scratch/summary"
  exit 1
fi
