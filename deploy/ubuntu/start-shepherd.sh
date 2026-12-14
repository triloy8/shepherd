#!/usr/bin/env bash
set -Eeuo pipefail

SCRIPT_PATH="$(readlink -f -- "${BASH_SOURCE[0]}")"
SCRIPT_DIR="$(dirname -- "${SCRIPT_PATH}")"
PROJECT_DIR="${SHEPHERD_PROJECT_DIR:-$(cd -- "${SCRIPT_DIR}/../.." && pwd)}"
SESSION_NAME="${SHEPHERD_TMUX_SESSION:-shepherd}"
RESTART_DELAY_SECONDS="${SHEPHERD_RESTART_DELAY_SECONDS:-2}"
STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/shepherd-service"
LOG_DIR="${SHEPHERD_LOG_DIR:-${PROJECT_DIR}/logs}"
LOG_FILE="${LOG_DIR}/shepherd.log"
ACTION="${1:-start}"

session_exists() {
  tmux has-session -t "=${SESSION_NAME}" 2>/dev/null
}

case "${ACTION}" in
  run)
    mode=configured
    if [[ -f "$STATE_DIR/termux-enabled" ]]; then mode=service; fi
    exec bash "$PROJECT_DIR/deploy/service/run.sh" "$mode"
    ;;
  start)
    # nio_starter.sh also calls start at boot. An explicit uninstall must survive a reboot.
    if [[ -f "$STATE_DIR/termux-disabled" ]]; then
      echo "Shepherd autostart is disabled. Run bun run service:install to enable it."
      exit 0
    fi
    if [[ -f "$STATE_DIR/termux-enabled" && -L "$STATE_DIR/checkout" ]]; then
      PROJECT_DIR="$(readlink -f "$STATE_DIR/checkout")"
      LOG_DIR="${SHEPHERD_LOG_DIR:-$PROJECT_DIR/logs}"
      LOG_FILE="$LOG_DIR/shepherd.log"
      if [[ -f "$STATE_DIR/path" ]]; then
        IFS= read -r saved_path < "$STATE_DIR/path"
        export PATH="$saved_path:$PATH"
      fi
    fi
    # Networking is optional and has an independent lifetime from the bot.
    if ! "${SCRIPT_DIR}/tailscale.sh" start; then
      echo "Tailscale startup failed; continuing Shepherd startup. Run ${SCRIPT_DIR}/tailscale.sh logs" >&2
    fi
    commands=(tmux bun flock)
    if [[ ! -f "$STATE_DIR/termux-enabled" ]]; then commands+=(codex gh); fi
    for command_name in "${commands[@]}"; do
      if ! command -v "${command_name}" >/dev/null 2>&1; then
        echo "missing required command: ${command_name}" >&2
        exit 1
      fi
    done

    if [[ ! -f "$STATE_DIR/termux-enabled" && ! -f "${PROJECT_DIR}/envs/common.env" ]]; then
      echo "missing ${PROJECT_DIR}/envs/common.env" >&2
      exit 1
    fi
    if [[ ! -d "${PROJECT_DIR}/node_modules" ]]; then
      echo "dependencies are missing; run 'bun install' in ${PROJECT_DIR}" >&2
      exit 1
    fi

    if session_exists; then
      echo "Shepherd is already running in tmux session: ${SESSION_NAME}"
      exit 0
    fi

    # Validate selected adapters before creating a restart loop; no clients start.
    if [[ ! -f "$STATE_DIR/termux-enabled" ]]; then
      (cd "${PROJECT_DIR}" && bun run check:config)
    fi

    mkdir -p "${LOG_DIR}"
    printf -v run_command \
      'exec env SHEPHERD_PROJECT_DIR=%q SHEPHERD_TMUX_SESSION=%q SHEPHERD_RESTART_DELAY_SECONDS=%q SHEPHERD_LOG_DIR=%q XDG_STATE_HOME=%q %q run' \
      "${PROJECT_DIR}" "${SESSION_NAME}" "${RESTART_DELAY_SECONDS}" "${LOG_DIR}" "${XDG_STATE_HOME:-$HOME/.local/state}" \
      "${SCRIPT_PATH}"
    tmux new-session -d -s "${SESSION_NAME}" -c "${PROJECT_DIR}" "${run_command}"

    echo "started Shepherd in tmux session: ${SESSION_NAME}"
    echo "log: ${LOG_FILE}"
    ;;
  stop)
    if session_exists; then
      tmux kill-session -t "=${SESSION_NAME}"
      echo "stopped Shepherd tmux session: ${SESSION_NAME}"
    else
      echo "Shepherd is not running"
    fi
    ;;
  status)
    if session_exists; then
      echo "Shepherd is running in tmux session: ${SESSION_NAME}"
    else
      echo "Shepherd is not running"
      exit 1
    fi
    ;;
  logs)
    tail -n "${SHEPHERD_LOG_LINES:-100}" "${LOG_FILE}"
    ;;
  *)
    echo "usage: $0 {start|stop|status|logs}" >&2
    exit 2
    ;;
esac
