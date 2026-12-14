#!/usr/bin/env bash
# Keep WSL alive with a foreground process. Clean exits include dashboard restarts.
set -eu
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
state="${XDG_STATE_HOME:-$HOME/.local/state}/shepherd-worker"
mkdir -p "$state"
exec 9>"$state/worker.lock"
flock -n 9 || { echo "A Shepherd worker supervisor is already running." >&2; exit 1; }
printf '%s\n' "$$" > "$state/supervisor.pid"
trap 'unlink "$state/supervisor.pid" || true' EXIT
if [[ -f "$state/path" ]]; then
  IFS= read -r worker_path < "$state/path"
  export PATH="$worker_path:$PATH"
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
  local delay=2 started result
  while true; do
    if [[ -f "$state/worker.log" ]] && (( $(stat -c %s "$state/worker.log") > 5242880 )); then
      mv -f "$state/worker.log" "$state/worker.log.1"
    fi
    started=$SECONDS
    printf '%s Starting Shepherd worker\n' "$(date -Is)" >> "$state/worker.log"
    bun run server/main.ts --managed-worker 9>&- >> "$state/worker.log" 2>&1 &
    child=$!
    result=0
    wait "$child" || result=$?
    child=
    if (( SECONDS - started >= 60 || result == 0 )); then delay=2; fi
    printf '%s Worker exited (%s). Retrying in %ss.\n' "$(date -Is)" "$result" "$delay" >> "$state/worker.log"
    sleep "$delay" 9>&- &
    child=$!
    wait "$child"
    child=
    delay=$((delay < 30 ? delay * 2 : 60))
  done
}
supervise
