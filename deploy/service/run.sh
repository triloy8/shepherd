#!/usr/bin/env bash
# One foreground supervisor for tmux, Windows Task Scheduler and systemd.
set -euo pipefail
umask 077
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$project"
args=(--fleet --supervised)
case "${1:-service}" in
  service) ;;
  configured) args=(--supervised) ;; # Respect the pre-existing Ubuntu launcher's Fleet setting.
  legacy-worker) args=(--managed-worker) ;;
  *) exit 2 ;;
esac
mkdir -p "$state" "$(dirname "$log")"
exec 9>"$state/service.lock"
flock -n 9 || { echo "A Shepherd service supervisor is already running." >&2; exit 1; }
# An older worker can live across a checkout change until its supervisor is stopped.
if [[ -f "$legacy/worker.lock" ]]; then
  exec 8>>"$legacy/worker.lock"
  flock -n 8 || { echo "The old worker supervisor is already running." >&2; exit 1; }
fi
printf '%s\n' "$$" > "$state/supervisor.pid"
trap 'unlink "$state/supervisor.pid" || true' EXIT
if [[ -f "$state/path" ]]; then
  IFS= read -r saved_path < "$state/path"
  export PATH="$saved_path:$PATH"
elif [[ -f "$legacy/path" && "${1:-}" == legacy-worker ]]; then
  IFS= read -r saved_path < "$legacy/path"
  export PATH="$saved_path:$PATH"
fi
child=
stop() {
  trap - TERM INT HUP
  if [[ -n "$child" ]]; then
    kill -TERM "$child" 2>/dev/null || true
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
    bun run server/main.ts "${args[@]}" 8>&- 9>&- >> "$log" 2>&1 &
    child=$!
    result=0
    wait "$child" || result=$?
    child=
    if (( SECONDS - started >= 60 || result == 0 )); then delay=$minimum; fi
    printf '%s Shepherd exited (%s). Retrying in %ss.\n' "$(date -Is)" "$result" "$delay" >> "$log"
    sleep "$delay" 8>&- 9>&- &
    child=$!
    wait "$child"
    child=
    if (( delay < 60 )); then delay=$((delay < 30 ? delay * 2 : 60)); fi
  done
}
supervise
