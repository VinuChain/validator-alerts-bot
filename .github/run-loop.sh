#!/usr/bin/env bash
# Checks the chain every INTERVAL_SECONDS for up to LOOP_SECONDS, then reports that it
# finished so that the workflow can start the next run. Run from the repository root.
# STATE_FILE must be in the worktree of the "state" branch.
set -u
repo=$(pwd)
state_dir=$(dirname "$STATE_FILE")
interval=${INTERVAL_SECONDS:-600}
length=${LOOP_SECONDS:-19800} # 5.5 hours; GitHub ends a job after 6
limit=${STEP_SECONDS:-300}   # a step that hangs would otherwise hold the loop for hours

bot() { timeout -k 10 "$limit" node bot.mjs --once "$@"; }
save() { (cd "$state_dir" && timeout -k 10 "$limit" bash "$repo/.github/save-state.sh"); }

# Messages are saved before they are posted. If the save is refused, nothing goes
# out, so nothing can repeat.
check_once() {
  local failed=0
  bot --queue || failed=1
  # Also after a failed check, so that messages left over from earlier still go out.
  save || return 1
  # A dropped or late alert keeps this run marked as failed, even if later checks pass.
  if ! bot --send; then
    failed=1
    unsent=1
    # Said at once, so that it is known even if this run never reaches its end.
    echo "unsent=true" >> "${GITHUB_OUTPUT:-/dev/null}"
    echo "::error::The send step failed or a message was dropped; see the log above."
  fi
  save || failed=1 # what did arrive must be remembered
  return "$failed"
}

# True once someone else has pushed to the state branch: every later save here would
# be refused, so it is time for a run that loads their copy.
state_moved() {
  local head
  head=$(timeout -k 10 60 git -C "$state_dir" ls-remote origin refs/heads/state | cut -f1)
  [ -n "$head" ] && ! git -C "$state_dir" merge-base --is-ancestor "$head" HEAD 2>/dev/null
}

# True once main is no longer the commit this run started from.
main_moved() {
  [ -n "${GITHUB_SHA:-}" ] || return 1
  local head
  head=$(timeout -k 10 60 git -C "$state_dir" ls-remote origin refs/heads/main | cut -f1)
  [ -n "$head" ] && [ "$head" != "$GITHUB_SHA" ]
}

failures=0
unsent=0
started=$SECONDS
while true; do
  if check_once; then
    failures=0
  else
    failures=$((failures + 1))
    echo "::warning::A check failed; see the log above."
    if state_moved; then
      echo "::notice::Someone else changed the state branch; handing over to a run that loads it."
      failures=0 # nothing is wrong with this run
      echo "state_moved=true" >> "${GITHUB_OUTPUT:-/dev/null}"
      break
    fi
  fi
  # A fresh machine may do better than this one.
  [ "$failures" -ge 6 ] && break
  [ $((SECONDS - started + interval)) -gt "$length" ] && break
  sleep "$interval"
  main_moved && break # the next run uses the new code
done

echo "finished=true" >> "${GITHUB_OUTPUT:-/dev/null}"
# The run shows as failed if it ends on a failed check or an alert did not go out.
[ "$failures" -eq 0 ] && [ "$unsent" -eq 0 ]
