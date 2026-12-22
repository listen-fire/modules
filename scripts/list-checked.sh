#!/usr/bin/env bash
# The job "list checked", the one job a branch rule requires, exactly as
# .github/workflows/check.yml runs it.
#
#   ENTRIES=<result> NODE=<result> scripts/list-checked.sh <base checkout> <pull request's head commit>
#   ENTRIES=<result> NODE=<result> scripts/list-checked.sh --push <checkout> <commit before the push>
#
# ENTRIES and NODE are the results GitHub gives the jobs "entries checked" and
# "node version checked": success, failure, cancelled or skipped, or empty.
# It does not take from another job which Node versions the change sends: it
# works that list out again itself, from the same git objects, with
# scripts/check-pull-request.sh --node-versions. Then it passes only when
#   - "entries checked" passed, and
#   - the change sends no Node version and the Node job passed or was skipped,
#     or the change sends at least one and the Node job passed.
# So a Node job that was skipped, cancelled or never started fails it whenever
# the change holds a Node version, whatever the first job's output said.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/lf-modules-list-checked-XXXXXX")"
scratch="${scratch%/}"
finish() {
  case "$scratch" in
    */lf-modules-list-checked-*) rm -rf "$scratch" ;;
  esac
}
trap finish EXIT

entries="${ENTRIES:-}"
node_job="${NODE:-}"
echo "entries checked: ${entries:-(no result)}; node version checked: ${node_job:-(no result)}"

if ! env -u GITHUB_STEP_SUMMARY -u GITHUB_OUTPUT "$root/scripts/check-pull-request.sh" --node-versions "$scratch/node.json" "$@" >"$scratch/node.log" 2>&1; then
  cat "$scratch/node.log"
  echo "== FAILED: the check could not work out which Node versions this change sends, as above"
  exit 1
fi
count="$(node -e 'process.stdout.write(String(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).length))' "$scratch/node.json")"
echo "this change sends $count Node versions to be proved"

[ "$entries" = success ] || { echo "== FAILED: \"entries checked\" did not pass"; exit 1; }
if [ "$count" -gt 0 ]; then
  [ "$node_job" = success ] || { echo "== FAILED: the change sends $count Node versions, and \"node version checked\" is ${node_job:-absent}, not success"; exit 1; }
else
  [ "$node_job" = success ] || [ "$node_job" = skipped ] || { echo "== FAILED: \"node version checked\" is ${node_job:-absent}"; exit 1; }
fi
echo "== every job of the check passed"
