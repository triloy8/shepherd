#!/usr/bin/env bash
# One detached Fleet supervisor per user, started explicitly after each reboot.
set -euo pipefail
umask 077
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$project"
action="${1:-}"
case "$action" in
  logs) exec tail -n "${SHEPHERD_LOG_LINES:-100}" "$log" ;;
  run|stop|status) ;;
  *) echo "Usage: manage.sh {run|stop|status|logs}" >&2; exit 2 ;;
esac
command -v tmux >/dev/null || { echo "Shepherd requires tmux." >&2; exit 1; }

# Check both the lock holder and its checkout before reporting or signalling it.
pid=$(supervisor_pid || true)
if [[ -n "$pid" && ! "/proc/$pid/cwd" -ef "$project" ]]; then
  echo "Another checkout is running Shepherd (PID $pid). Use its service commands." >&2
  exit 1
fi
owns_pane() {
  tmux list-panes -s -t "=$session" -F '#{pane_pid}' 2>/dev/null | grep -Fxq "$1"
}
if tmux has-session -t "=$session" 2>/dev/null; then
  if [[ -z "$pid" ]] || ! owns_pane "$pid"; then
    echo "tmux session '$session' is unmanaged. Stop the old launcher first." >&2
    exit 1
  fi
elif [[ -n "$pid" ]]; then
  echo "Supervisor $pid is running outside tmux session '$session'. Check your session name." >&2
  exit 1
fi

if [[ "$action" == stop ]]; then
  if [[ -n "$pid" ]]; then
    kill -TERM "$pid"
    for ((i=0; i<100; i++)); do
      if ! supervisor_pid >/dev/null && ! owns_pane "$pid"; then break; fi
      sleep 0.1
    done
    if supervisor_pid >/dev/null; then echo "Supervisor is still stopping." >&2; exit 1; fi
  fi
  echo "Shepherd service is stopped."
  exit 0
fi

if [[ -z "$pid" ]]; then
  if [[ "$action" == status ]]; then echo "Shepherd service is stopped." >&2; exit 1; fi
  command -v flock >/dev/null || { echo "Shepherd requires flock." >&2; exit 1; }
  # Only start the optional, separately managed userspace daemon when enabled.
  if [[ -f "$HOME/.local/state/tailscale/enabled" ]]; then
    network="$project/deploy/ubuntu/tailscale.sh"
    "$network" start
    for ((i=0; i<30; i++)); do
      if "$network" cli status --json >/dev/null 2>&1; then break; fi
      sleep 1
    done
  fi
  result=$(bun run server/main.ts --fleet --supervised --check-config)
  echo "$result"
  if [[ "$result" == *"Fleet hub "* && ! -s ui/dist/index.html ]]; then
    bun run build:ui
  fi

  # A pre-existing tmux server may have an older PATH or WSL interop socket.
  pane=$(tmux new-session -P -F '#{pane_pid}' -d -s "$session" -c "$project" \
    -e "PATH=$PATH" -e "XDG_STATE_HOME=${XDG_STATE_HOME:-$HOME/.local/state}" \
    -e "SHEPHERD_LOG_DIR=$(dirname "$log")" -e "WSL_INTEROP=${WSL_INTEROP:-}" \
    -e "SHEPHERD_RESTART_DELAY_SECONDS=${SHEPHERD_RESTART_DELAY_SECONDS:-2}" \
    /bin/bash "$project/deploy/service/supervisor.sh")
  for ((i=0; i<50; i++)); do
    if [[ "$(supervisor_pid)" == "$pane" ]]; then pid=$pane; break; fi
    sleep 0.1
  done
  [[ -n "$pid" ]] || { echo "Supervisor failed to start. Check $log." >&2; exit 1; }
fi
echo "Shepherd supervisor is running in tmux session '$session' (PID $pid)."
echo "Service log: $log"
