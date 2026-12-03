#!/usr/bin/env bash
#
# Move the workflow-state labels on the issues referenced by the top entry of
# CHANGELOG.md, and optionally ask their reporters to try the build.
#
#   label-changelog-issues.sh --add "tidarr:prerelease" \
#                             --remove "coming soon" \
#                             --comment-on-add "$TEXT"
#   label-changelog-issues.sh --remove "tidarr:prerelease"
#
# Labels are a courtesy to reporters, so a per-issue failure warns and carries
# on rather than taking the pipeline down: the tag, the image and the release
# are what matter. Needs GH_REPO, and a GH_TOKEN carrying issues:write.
set -uo pipefail

add=()
remove=()
comment=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --add)             [ -n "${2:-}" ] && add+=("$2");    shift 2 ;;
    --remove)          [ -n "${2:-}" ] && remove+=("$2"); shift 2 ;;
    --comment-on-add)  comment="${2:-}";                  shift 2 ;;
    *) echo "Usage: $0 [--add LABEL]... [--remove LABEL]... [--comment-on-add TEXT]" >&2; exit 1 ;;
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
  # One read serves three purposes: it tells an issue from a pull request, it
  # catches whatever only looks like a ref (a 6-digit hex colour just 404s),
  # and it records which labels were there BEFORE this run touched anything.
  issue="$(gh api "repos/$GH_REPO/issues/$n" 2>/dev/null)" || issue=""

  if [ -z "$issue" ]; then
    echo "  #$n not found, skipped"
    continue
  fi
  if printf '%s' "$issue" | jq -e 'has("pull_request")' >/dev/null; then
    echo "  #$n is a pull request, skipped"
    continue
  fi

  # A label that is not on the issue 404s, which is the no-op we want.
  for label in ${remove[@]+"${remove[@]}"}; do
    if gh api --method DELETE \
      "repos/$GH_REPO/issues/$n/labels/$(urlencode "$label")" >/dev/null 2>&1; then
      echo "  #$n -$label"
    fi
  done

  # Adding a label already present is a no-op, so the add is skipped outright
  # rather than resent: whether it was there is also what decides the comment
  # below, and the API would answer 200 either way.
  added=0
  for label in ${add[@]+"${add[@]}"}; do
    if printf '%s' "$issue" | jq -e --arg l "$label" \
      '[.labels[].name] | index($l)' >/dev/null; then
      echo "  #$n already has $label"
      continue
    fi
    if gh api --method POST "repos/$GH_REPO/issues/$n/labels" \
      -f "labels[]=$label" >/dev/null 2>&1; then
      echo "  #$n +$label"
      added=1
    else
      echo "::warning::could not add $label to #$n"
    fi
  done

  # Only on a label that was genuinely new. A comment is not idempotent the
  # way a label is: posting one per run would notify every reporter again on
  # every merge to main for as long as the version stays a pre-release.
  if [ -n "$comment" ] && [ "$added" = 1 ]; then
    if jq -n --arg body "$comment" '{body: $body}' |
      gh api --method POST "repos/$GH_REPO/issues/$n/comments" \
        --input - >/dev/null 2>&1; then
      echo "  #$n commented"
    else
      echo "::warning::could not comment on #$n"
    fi
  fi
done
