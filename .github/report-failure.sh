#!/usr/bin/env bash
# Tells a person that a run failed: nobody is emailed about runs the bot started itself.
# Opens one issue, then adds to it at most once a day until someone closes it.
set -eu
title='Validator alerts: a run failed'
run="$GITHUB_SERVER_URL/$GITHUB_REPOSITORY/actions/runs/$GITHUB_RUN_ID"

# "number seconds-since-last-update" of the open issue, if there is one.
found=$(gh issue list --repo "$GITHUB_REPOSITORY" --state open --limit 100 --json number,title,updatedAt \
  --jq "map(select(.title == \"$title\")) | .[0] // empty | \"\(.number) \(now - (.updatedAt | fromdate) | floor)\"")

if [ -z "$found" ]; then
  gh issue create --repo "$GITHUB_REPOSITORY" --title "$title" ${ASSIGNEE:+--assignee "$ASSIGNEE"} \
    --body "A run of the alerts workflow failed: $run

Close this once it is fixed. While it is open, later failures are added at most once a day."
elif [ "${found#* }" -ge 86400 ]; then
  gh issue comment "${found% *}" --repo "$GITHUB_REPOSITORY" --body "Still failing: $run"
fi
