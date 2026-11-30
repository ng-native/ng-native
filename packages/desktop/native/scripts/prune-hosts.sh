#!/usr/bin/env bash
# Removes the host build directories whose sources are gone:
#
#   prune-hosts.sh <cache root>
#
# host-dir.sh names a directory for each install of the native sources, and build.sh one for each
# app that links native code and install, so every upgrade, patch, worktree or project leaves one
# behind, a full build each. In each React Native version's cache, rn-*, so an upgrade's earlier
# one too, a host/build-* or host/app-* goes once the native source folder its CMake caches were
# configured from no longer exists, and an app-* once the app its `app` file names does as well.
# One with nothing recorded yet, being configured for the first time, stays.
set -euo pipefail
root="${1:?usage: prune-hosts.sh <cache root>}"
# Whether none of the folders named, one a line, is there; a list of none says nothing.
missing() {
  [ -n "$1" ] || return 1
  while IFS= read -r source; do
    [ -d "$source" ] && return 1
  done <<< "$1"
  return 0
}
for dir in "$root"/rn-*/host/build-* "$root"/rn-*/host/app-*; do
  [ -d "$dir" ] || continue
  gone=0
  missing "$(sed -n 's/^CMAKE_HOME_DIRECTORY:INTERNAL=//p' "$dir"/*/CMakeCache.txt 2>/dev/null || true)" && gone=1
  case "${dir##*/}" in
    app-*) missing "$(cat "$dir/app" 2>/dev/null || true)" && gone=1 ;;
  esac
  if [ "$gone" = 1 ]; then
    echo "build.sh: removing ${dir##*/}, whose sources are gone" >&2
    rm -rf "$dir"
  fi
done
