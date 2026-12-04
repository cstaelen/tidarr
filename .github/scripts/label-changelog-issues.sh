#!/usr/bin/env bash
#
# Drive the issues referenced by the top entry of CHANGELOG.md through the
# release cycle: label them when the fix reaches the pre-release, close them
# when the version ships.
#
#   label-changelog-issues.sh --add "tidarr:prerelease" \
#                             --remove "coming soon" \
#                             --comment-on-add "$TEXT"
#   label-changelog-issues.sh --remove "tidarr:prerelease" \
#                             --close --comment-on-close "$TEXT"
#
# Issue housekeeping is a courtesy to reporters, so a per-issue failure warns
# and carries on rather than taking the pipeline down: the tag, the image and
# the release are what matter. Needs GH_REPO, and a GH_TOKEN with issues:write.
set -uo pipefail

add=()
remove=()
comment=""
comment_close=""
close=0
while [ "$#" -gt 0 ]; do
  case "$1" in
    --add)              [ -n "${2:-}" ] && add+=("$2");    shift 2 ;;
    --remove)           [ -n "${2:-}" ] && remove+=("$2"); shift 2 ;;
    --comment-on-add)   comment="${2:-}";                  shift 2 ;;
    --comment-on-close) comment_close="${2:-}";            shift 2 ;;
    --close)            close=1;                           shift   ;;
    *)
      echo "Usage: $0 [--add LABEL]... [--remove LABEL]... [--comment-on-add TEXT]" \
           "[--close] [--comment-on-close TEXT]" >&2
      exit 1 ;;
  esac
done

: "${GH_REPO:?GH_REPO must be set}"

here="$(cd "$(dirname "$0")" && pwd)"

# 'set -e' is off for the per-issue calls below, so the one command that must
# not fail quietly is checked by hand: otherwise a broken changelog yields an
# empty list, touches nothing and still reports success.
if ! body="$("$here/changelog-entry.sh" body)"; then
  echo "::warning::could not read the changelog entry, no issue was touched"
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

post_comment() {
  if jq -n --arg body "$2" '{body: $body}' |
    gh api --method POST "repos/$GH_REPO/issues/$1/comments" \
      --input - >/dev/null 2>&1; then
    echo "  #$1 commented"
  else
    echo "::warning::could not comment on #$1"
  fi
}

for n in $refs; do
  # One read serves four purposes: it tells an issue from a pull request, it
  # catches whatever only looks like a ref (a 6-digit hex colour just 404s),
  # and it records which labels were there and whether the issue was open
  # BEFORE this run touched anything.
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
    post_comment "$n" "$comment"
  fi

  # Last, so the label is already off the issue when the close event lands.
  # An issue closed by hand earlier is left alone: it is not reopened to be
  # closed again, and its reporter is not notified a second time. Same reason
  # as the comment above, the state read at the top of the loop is what
  # decides, since a second PATCH would answer 200 all the same.
  if [ "$close" = 1 ]; then
    if ! printf '%s' "$issue" | jq -e '.state == "open"' >/dev/null; then
      echo "  #$n already closed"
    elif gh api --method PATCH "repos/$GH_REPO/issues/$n" \
      -f state=closed -f state_reason=completed >/dev/null 2>&1; then
      echo "  #$n closed"
      [ -n "$comment_close" ] && post_comment "$n" "$comment_close"
    else
      echo "::warning::could not close #$n"
    fi
  fi
done
