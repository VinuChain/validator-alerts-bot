#!/usr/bin/env bash
# Runs a command, trying again after a pause when it fails: GitHub has brief errors.
for wait in ${RETRY_WAITS:-5 15 30 60}; do
  timeout -k 10 60 "$@" && exit 0
  sleep "$wait"
done
timeout -k 10 60 "$@"
