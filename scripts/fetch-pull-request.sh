#!/usr/bin/env bash
# Fetches a pull request's head commit into the base branch's checkout, as git
# objects only, for scripts/check-pull-request.sh to read through git.
#
#   scripts/fetch-pull-request.sh <base checkout> <pull request number> <pull request's head commit>
#
# GitHub keeps every pull request's head in the base repository, at
# refs/pull/<number>/head, so the fetch is from origin, the base repository,
# never from the fork. It is by that ref, and the commit fetched must be the
# head commit the event names: a newer push moves the ref, and the run for
# that push checks it. Nothing is checked out, so no file of the pull request
# is written to disk, no link in it is made, and no .gitattributes, LFS filter
# or submodule of it is applied. No tag is fetched, and no hook runs.
set -euo pipefail

READ_ALL="A maintainer reads every line below."
[ $# -eq 3 ] || { echo "usage: scripts/fetch-pull-request.sh <base checkout> <pull request number> <pull request's head commit>" >&2; exit 2; }
repo="$1"
number="$2"
head="$3"
FETCHED=refs/pull-request/head

stop() {
  echo "$1" >&2
  echo "== FAILED: the check could not start" >&2
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
    printf '%s\n\n    %s\n    %s\n' "$READ_ALL" "$1" "The check could not start, so it checked no entry." >>"$GITHUB_STEP_SUMMARY"
  fi
  exit 1
}

[[ "$number" =~ ^[1-9][0-9]{0,9}$ ]] || stop "Expected a pull request's number; found \"$number\"."
[[ "$head" =~ ^([0-9a-f]{40}|[0-9a-f]{64})$ ]] || stop "Expected the pull request's head commit as 40 or 64 lower case hex digits; found \"$head\"."
in_repo() { git -C "$repo" -c core.hooksPath=/dev/null "$@"; }

in_repo fetch --quiet --no-tags --no-recurse-submodules origin "+refs/pull/$number/head:$FETCHED" ||
  stop "Expected origin to hold pull request $number at refs/pull/$number/head; it could not be fetched, as above."
fetched="$(in_repo rev-parse --verify --quiet "$FETCHED^{commit}")" || stop "Expected a commit at refs/pull/$number/head; found none."
[ "$fetched" = "$head" ] ||
  stop "Expected pull request $number's head at $head; origin has $fetched. A newer push moved it, and the run for that push checks it."
echo "Fetched pull request $number at $head, as data. Nothing of it was checked out."
