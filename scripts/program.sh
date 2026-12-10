#!/usr/bin/env bash
# Installs the listen-fire release programs.json names into a new folder, and
# prints the path of the program it installed.
#
#   scripts/program.sh <folder to install into>
#
# The folder must not exist yet: the check runs only a program installed in
# this run, never one a pull request committed or an earlier run left. The
# workflow gives a folder under $RUNNER_TEMP, outside every checkout.
# The installer comes from the release's tag. When programs.json gives
# "installer": "sha256:<64 hex digits>", the installer must have that checksum
# before it runs. The installer checks the archive's checksum before it
# installs anything.
set -euo pipefail

[ $# -eq 1 ] || { echo "usage: scripts/program.sh <folder to install into>" >&2; exit 2; }
prefix="$1"
root="$(cd "$(dirname "$0")/.." && pwd)"
if [ -e "$prefix" ] || [ -L "$prefix" ]; then
  echo "Expected a folder that does not exist yet, to install listen-fire into; found $prefix. The check runs only a program it installed itself." >&2
  exit 1
fi

release="$(node -p 'String(require(process.argv[1]).release)' "$root/programs.json")"
[[ "$release" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || {
  echo "Expected programs.json to name a listen-fire release to install, as listen-fire --version prints it; found \"$release\"." >&2
  exit 1
}
pinned="$(node -p 'String(require(process.argv[1]).installer ?? "")' "$root/programs.json")"
[ -z "$pinned" ] || [[ "$pinned" =~ ^sha256:[0-9a-f]{64}$ ]] || {
  echo "Expected \"installer\" in programs.json to be \"sha256:\" and 64 lower case hex digits; found \"$pinned\"." >&2
  exit 1
}

source="https://raw.githubusercontent.com/listen-fire/listen-fire/lf-v$release/scripts/dist/install.sh"
installer="$(mktemp "${TMPDIR:-/tmp}/lf-modules-list-install-XXXXXX")"
trap 'rm -f "$installer"' EXIT
curl -fsSL -o "$installer" "$source" || {
  echo "Expected the installer of listen-fire $release at $source; could not fetch it." >&2
  exit 1
}
if [ -n "$pinned" ]; then
  found="sha256:$(node -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex"))' "$installer")"
  [ "$found" = "$pinned" ] || {
    echo "Expected the installer of listen-fire $release to have the checksum programs.json gives, $pinned; found $found. Nothing was run." >&2
    exit 1
  }
fi
LF_VERSION="$release" LF_PREFIX="$prefix" sh "$installer" >&2 || {
  echo "Expected listen-fire $release to install into $prefix; the installer failed." >&2
  exit 1
}
# The whole output, then its first line: head would close the pipe early, which fails under pipefail.
said="$("$prefix/bin/listen-fire" --version)"
said="${said%%$'\n'*}"
[ "$said" = "listen-fire $release" ] || {
  echo "Expected $prefix/bin/listen-fire to be listen-fire $release; it says \"$said\"." >&2
  exit 1
}
echo "$prefix/bin/listen-fire"
