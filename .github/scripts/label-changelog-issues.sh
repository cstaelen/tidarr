#!/usr/bin/env bash
#
# Move the workflow-state labels on the issues referenced by the top entry of
# CHANGELOG.md.
#
#   label-changelog-issues.sh --add "tidarr:prerelease" --remove "coming soon"
#   label-changelog-issues.sh --remove "tidarr:prerelease"
#
# Labels are a courtesy to reporters, so a per-issue failure warns and carries
# on rather than taking the pipeline down: the tag, the image and the release
# are what matter. Needs GH_REPO, and a GH_TOKEN carrying issues:write.
set -uo pipefail

add=()
remove=()
while [ "$#" -gt 0 ]; do
  case "$1" in
    --add)    [ -n "${2:-}" ] && add+=("$2");    shift 2 ;;
    --remove) [ -n "${2:-}" ] && remove+=("$2"); shift 2 ;;
    *) echo "Usage: $0 [--add LABEL]... [--remove LABEL]..." >&2; exit 1 ;;
  esac
done

: "${GH_REPO:?GH_REPO must be set}"

here="$(cd "$(dirname "$0")" && pwd)"

# 'set -e' is off for the per-issue calls below, so the one command that must
# not fail quietly is checked by hand: otherwise a broken changelog yields an
# empty list, labels nothing and still reports success.
if ! body="$("$here/changelog-entry.sh" body)"; then
  echo "::warning::could not read the changelog entry, no issue was relabelled"
  exit 0
fi

# \b matters: without it '#1c6f6d' yields '#1' and labels issue 1.
refs="$(printf '%s\n' "$body" | grep -oE '#[0-9]+\b' | tr -d '#' | sort -un)"
if [ -z "$refs" ]; then
  echo "No issue referenced in the changelog entry."
  exit 0
fi

# gh leaves path segments alone, and label names hold spaces and colons.
urlencode() { jq -rn --arg s "$1" '$s|@uri'; }

for n in $refs; do
  # Catches whatever only looks like a ref, a 6-digit hex colour included: a
  # number that is not an issue simply 404s.
  kind="$(gh api "repos/$GH_REPO/issues/$n" \
    --jq 'if .pull_request then "pr" else "issue" end' 2>/dev/null)" || kind="missing"

  case "$kind" in
    issue) ;;
    pr)      echo "  #$n is a pull request, skipped"; continue ;;
    missing) echo "  #$n not found, skipped";         continue ;;
    *)       echo "::warning::unexpected lookup for #$n, skipped"; continue ;;
  esac

  # A label that is not on the issue 404s, which is the no-op we want.
  for label in ${remove[@]+"${remove[@]}"}; do
    if gh api --method DELETE \
      "repos/$GH_REPO/issues/$n/labels/$(urlencode "$label")" >/dev/null 2>&1; then
      echo "  #$n -$label"
    fi
  done

  # Adding a label that is already there is a no-op too, so re-running the
  # pipeline notifies nobody.
  for label in ${add[@]+"${add[@]}"}; do
    if gh api --method POST "repos/$GH_REPO/issues/$n/labels" \
      -f "labels[]=$label" >/dev/null 2>&1; then
      echo "  #$n +$label"
    else
      echo "::warning::could not add $label to #$n"
    fi
  done
done
