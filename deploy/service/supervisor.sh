#!/usr/bin/env bash
# Foreground supervisor for the detached Shepherd pane.
set -euo pipefail
umask 077
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$project"
mkdir -p "$state" "$(dirname "$log")"
exec 9>"$state/service.lock"
flock -n 9 || { echo "A Shepherd service supervisor is already running." >&2; exit 1; }
printf '%s\n' "$$" > "$state/supervisor.pid"
trap 'unlink "$state/supervisor.pid" || true' EXIT
child=
stop() {
  trap - TERM INT HUP
  if [[ -n "$child" ]]; then
    kill -TERM "$child" 2>/dev/null || true
    # Bound an explicit service stop even if the child cannot run its timers.
    # Stay below manage.sh's ten-second timeout. Never target a process group.
    for ((i=0; i<35; i++)); do
      kill -0 "$child" 2>/dev/null || break
      sleep 0.2 9>&-
    done
    if kill -0 "$child" 2>/dev/null && grep -qx "PPid:[[:space:]]*$$" "/proc/$child/status"; then
      printf '%s Shepherd child %s ignored TERM. Sending KILL.\n' "$(date -Is)" "$child" >> "$log"
      kill -KILL "$child" 2>/dev/null || true
    fi
    wait "$child" || true
  fi
  exit 0
}
trap stop TERM INT HUP
supervise() {
  local minimum="${SHEPHERD_RESTART_DELAY_SECONDS:-2}" started result delay
  [[ "$minimum" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid restart delay." >&2; exit 2; }
  delay=$minimum
  while true; do
    if [[ -f "$log" ]] && (( $(stat -c %s "$log") > 5242880 )); then
      mv -f "$log" "$log.1"
    fi
    started=$SECONDS
    printf '%s Starting Shepherd\n' "$(date -Is)" >> "$log"
    bun run server/main.ts --fleet --supervised 9>&- >> "$log" 2>&1 &
    child=$!
    result=0
    wait "$child" || result=$?
    child=
    if (( SECONDS - started >= 60 || result == 0 )); then delay=$minimum; fi
    printf '%s Shepherd exited (%s). Retrying in %ss.\n' "$(date -Is)" "$result" "$delay" >> "$log"
    sleep "$delay" 9>&- &
    child=$!
    wait "$child"
    child=
    if (( delay < 60 )); then delay=$((delay < 30 ? delay * 2 : 60)); fi
  done
}
supervise
