#!/usr/bin/env bash
# Tells a person that a run failed: nobody is emailed about runs the bot started itself.
# Opens one issue. Until someone closes it, later failures are noted at most once a day,
# except a lost or late alert (UNSENT=true), which is always noted.
set -eu
title='Validator alerts: a run failed'
run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"

# "number seconds-since-last-update" of the open issue, if there is one. Only an issue
# this workflow opened counts: anyone can open one with the same title.
found=$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --limit 100 --json number,title,updatedAt,author \
  --jq "map(select(.title == \"$title\" and .author.login == \"app/github-actions\")) | .[0] // empty | \"\(.number) \(now - (.updatedAt | fromdate) | floor)\"")

comment() { gh issue comment "${found% *}" --repo "$GITHUB_REPOSITORY" --body "$1: $run"; }
lost='An alert was dropped or did not reach Telegram'

if [ -z "$found" ]; then
  what='A run of the alerts workflow failed'
  [ "${UNSENT:-}" != true ] || what="$lost"
  url=$(gh issue create --repo "$GITHUB_REPOSITORY" --title "$title" --body "$what: $run

Close this once it is fixed. While it is open, later failures are noted at most once a day,
and a lost or late alert every time.")
  # Assigned afterwards, so that a wrong or departed assignee cannot cost the report.
  if [ -n "${ASSIGNEE:-}" ]; then
    gh issue edit "$url" --add-assignee "$ASSIGNEE" || echo "::warning::could not assign $url"
  fi
elif [ "${UNSENT:-}" = true ]; then
  comment "$lost"
elif [ "${found#* }" -ge 86400 ]; then
  comment 'Still failing'
fi
