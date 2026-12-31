#!/usr/bin/env bash
# Checks the chain every INTERVAL_SECONDS for up to LOOP_SECONDS, then reports that it
# finished so that the workflow can start the next run. Run from the repository root.
# STATE_FILE must be in the worktree of the "state" branch.
set -u
repo=$(pwd)
state_dir=$(dirname "$STATE_FILE")
interval=${INTERVAL_SECONDS:-600}
length=${LOOP_SECONDS:-19800} # 5.5 hours; GitHub ends a job after 6

save() { (cd "$state_dir" && bash "$repo/.github/save-state.sh"); }

# Messages are saved before they are posted. If the save is refused, nothing goes
# out, so nothing can repeat.
check_once() {
  local failed=0
  node bot.mjs --once --queue || failed=1
  # Also after a failed check, so that messages left over from earlier still go out.
  save || return 1
  node bot.mjs --once --send || failed=1
  save || failed=1 # what did arrive must be remembered
  return "$failed"
}

# True once main is no longer the commit this run started from.
main_moved() {
  [ -n "${GITHUB_SHA:-}" ] || return 1
  local head
  head=$(git -C "$state_dir" ls-remote origin refs/heads/main | cut -f1)
  [ -n "$head" ] && [ "$head" != "$GITHUB_SHA" ]
}

failures=0
started=$SECONDS
while true; do
  if check_once; then failures=0; else failures=$((failures + 1)); fi
  # A fresh machine may do better than this one.
  [ "$failures" -ge 6 ] && break
  [ $((SECONDS - started + interval)) -gt "$length" ] && break
  sleep "$interval"
  main_moved && break # the next run uses the new code
done

echo "finished=true" >> "${GITHUB_OUTPUT:-/dev/null}"
[ "$failures" -eq 0 ] # a run that ends on a failure shows as failed
