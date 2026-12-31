#!/usr/bin/env bash
# Commits state.json on the "state" branch. Run from the worktree that holds it.
set -e
[ -f state.json ] || exit 0
git add state.json
git diff --cached --quiet || git -c user.name='github-actions[bot]' \
  -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
  commit --quiet -m "state: $(date -u +%FT%TZ)"
for wait in ${SAVE_WAITS:-5 15 30 60}; do
  git push --quiet origin HEAD:refs/heads/state && exit 0
  # With someone else's commit there, trying again can never succeed.
  head=$(git ls-remote origin refs/heads/state | cut -f1)
  if [ -n "$head" ] && ! git merge-base --is-ancestor "$head" HEAD 2>/dev/null; then exit 1; fi
  sleep "$wait"
done
git push --quiet origin HEAD:refs/heads/state
