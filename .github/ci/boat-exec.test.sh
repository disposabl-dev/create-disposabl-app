#!/usr/bin/env bash
set -euo pipefail
source .github/ci/boat-exec.sh
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT
sleep() { :; }
boat() {
  if [[ $2 == --detach ]]; then
    echo start >> "$test_dir/starts"
    printf '{"pid":123,"commandId":"cmd_test"}\n'
  elif [[ $2 == --attach ]]; then
    echo attach >> "$test_dir/attaches"
    if [[ ${TEST_CASE} == reconnect && $(wc -l < "$test_dir/attaches") -eq 1 ]]; then
      printf '{"type":"error","error":"box_direct_failed"}\n'
      return 1
    fi
    printf '{"type":"exit","exitCode":%s}\n' "${TEST_EXIT}"
    return "$TEST_EXIT"
  fi
}
TEST_CASE=reconnect TEST_EXIT=0 boat_durable_exec bx_test 10 true
[[ $(wc -l < "$test_dir/starts") -eq 1 && $(wc -l < "$test_dir/attaches") -eq 2 ]]
: > "$test_dir/starts"
: > "$test_dir/attaches"
status=0
TEST_CASE=fail TEST_EXIT=7 boat_durable_exec bx_test 10 false || status=$?
[[ $status -eq 7 && $(wc -l < "$test_dir/attaches") -eq 1 ]]
echo 'Reconnect and real failure checks passed.'
