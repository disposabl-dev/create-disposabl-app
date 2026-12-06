#!/usr/bin/env bash
# Start once, then reconnect to the same process if the output stream drops.
boat_durable_exec() {
  local id=$1 limit=$2 pid result attempt=0 status=0 deadline frame exit_code
  shift 2
  result=$(boat exec --detach --json "$id" -- timeout --signal=TERM --kill-after=30 "$limit" "$@") || {
    echo "Could not start detached command on $id; refusing to start it twice." >&2
    return 1
  }
  pid=$(jq -er '.pid // .processId | select(type == "number" or (type == "string" and test("^[0-9]+$")))' <<<"$result") || {
    echo "Detached command did not return a process ID: $result" >&2
    return 1
  }
  echo "Attaching to Boat process $pid on $id" >&2
  deadline=$((SECONDS + limit + 900))
  while (( SECONDS < deadline )); do
    frame=$(mktemp)
    status=0
    boat exec --attach "$pid" --json "$id" | tee "$frame" || status=$?
    exit_code=$(jq -rs '[.[] | select(.type == "exit") | .exitCode | select(type == "number")] | last // empty' "$frame")
    not_found=0
    if grep -q '"code":"not_found"' "$frame" 2>/dev/null; then not_found=1; fi
    rm -f -- "$frame"
    if [[ -n $exit_code ]]; then return "$exit_code"; fi
    if (( not_found == 1 )); then
      echo "Boat sandbox $id no longer exists; stopping attach retries." >&2
      return 1
    fi
    attempt=$((attempt + 1))
    echo "Boat process $pid stream ended without an exit record (status $status); reconnecting ($attempt)." >&2
    sleep 5
  done
  echo "Timed out waiting for Boat process $pid on $id." >&2
  boat exec --kill "$pid" "$id" >&2 || true
  return 1
}
