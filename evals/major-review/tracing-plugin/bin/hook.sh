#!/usr/bin/env bash
# Forward one Claude Code hook event to the Arize harness and record that it
# fired. The record (time, session, event, harness exit code) is the eval's
# per-event proof; the harness's own log does not write one line per event.
event="$1"
payload="$(cat)"
harness="${ARIZE_HARNESS_BIN:-${HOME}/.arize/harness/venv/bin/arize-harness}"

printf '%s' "${payload}" | "${harness}" hook claude "${event}"
rc=$?

if [[ -n "${MAJOR_REVIEW_HOOK_LOG:-}" ]]; then
  session="$(jq -r '.session_id // ""' <<< "${payload}" 2> /dev/null)"
  printf '%s\t%s\t%s\t%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "${session}" "${event}" "${rc}" >> "${MAJOR_REVIEW_HOOK_LOG}"
fi
exit "${rc}"
