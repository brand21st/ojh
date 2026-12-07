#!/usr/bin/env bash
# Runs a CI command and, if it fails, posts the last lines of its output as a GitHub
# error annotation (annotations are readable through the public API; raw logs are not).
set -o pipefail
log="$(mktemp)"
"$@" 2>&1 | tee "$log"
status=${PIPESTATUS[0]}
if [ "$status" -ne 0 ]; then
  tail_text="$(tail -n 60 "$log" | tail -c 3500)"
  tail_text="${tail_text//'%'/'%25'}"
  tail_text="${tail_text//$'\r'/}"
  tail_text="${tail_text//$'\n'/'%0A'}"
  echo "::error title=$1 failed (exit $status)::${tail_text}"
fi
rm -f "$log"
exit "$status"
