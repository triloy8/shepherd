# Sourced by manage.sh inside Ubuntu. Termux:Boot enters the chroot separately.
check_session() {
  command -v tmux >/dev/null
  if tmux has-session -t "=$session" 2>/dev/null; then
    local pid
    pid=$(supervisor_pid) || pid=
    if [[ -z "$pid" || "$(tmux display-message -p -t "=$session:" '#{pane_pid}')" != "$pid" ]]; then
      echo "tmux session '$session' is not the Shepherd service. Stop the old launcher before installing." >&2
      return 1
    fi
  fi
}

termux_service() {
  local command pid i
  case "$1" in
    install|boot)
      if ! tmux has-session -t "=$session" 2>/dev/null; then
        # The Tailscale tmux server may predate the interactive login environment.
        printf -v command 'exec env XDG_STATE_HOME=%q SHEPHERD_LOG_DIR=%q SHEPHERD_RESTART_DELAY_SECONDS=%q /bin/bash %q' \
          "${XDG_STATE_HOME:-$HOME/.local/state}" "$(dirname "$log")" "${SHEPHERD_RESTART_DELAY_SECONDS:-2}" "$launcher"
        tmux new-session -d -s "$session" -c "$project" "$command"
        for ((i=0; i<50; i++)); do
          if supervisor_pid >/dev/null; then break; fi
          sleep 0.1
        done
      fi
      check_session
      supervisor_pid >/dev/null || { echo "Supervisor failed to start. Check $log." >&2; return 1; }
      echo "Shepherd service is running in tmux session: $session"
      ;;
    status)
      check_session
      supervisor_pid >/dev/null || { echo "Shepherd service is stopped."; return 1; }
      echo "Shepherd service is running in tmux session: $session"
      ;;
    uninstall)
      check_session
      if pid=$(supervisor_pid); then
        kill -TERM "$pid"
        for ((i=0; i<100; i++)); do
          if ! supervisor_pid >/dev/null; then return 0; fi
          sleep 0.1
        done
        echo "Supervisor is still stopping. Retry uninstall after it exits." >&2
        return 1
      fi
      ;;
  esac
}
