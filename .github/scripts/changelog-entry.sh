#!/usr/bin/env bash
#
# Read the topmost entry of CHANGELOG.md, which is the single source of truth
# for the version being prepared.
#
#   changelog-entry.sh version  ->  1.3.0
#   changelog-entry.sh body     ->  that entry, heading included
#
set -euo pipefail

mode="${1:-version}"
file="${2:-CHANGELOG.md}"

if [ ! -f "$file" ]; then
  echo "changelog-entry: no such file: $file" >&2
  exit 1
fi

heading="$(awk '/^## / { print; exit }' "$file")"
# Anchored on the heading marker so the FIRST version-shaped token wins. An
# unanchored '.*' prefix is greedy and would return the rightmost one, turning
# the Keep a Changelog form '## [1.3.0] - 2026.12.01' into the tag 2026.12.01.
version="$(printf '%s' "$heading" |
  sed -nE 's/^#+[^0-9]*v?([0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.]+)?).*/\1/p')"

if [ -z "$version" ]; then
  echo "changelog-entry: no '## ... X.Y.Z' heading found in $file" >&2
  exit 1
fi

case "$mode" in
  version)
    printf '%s\n' "$version"
    ;;
  body)
    # Everything between the first '## ' heading and the next one.
    # Version headings are h2 while sections are h3, so '^## ' is unambiguous.
    body="$(awk '
      /^## / { if (seen) exit; seen = 1 }
      seen   { print }
    ' "$file")"
    # $( ) already dropped trailing blank lines; sed drops the leading ones.
    printf '%s\n' "$body" | sed '/./,$!d'
    ;;
  *)
    echo "Usage: $0 [version|body] [changelog]" >&2
    exit 1
    ;;
esac
