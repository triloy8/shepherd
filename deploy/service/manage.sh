#!/usr/bin/env bash
# Install and inspect one service per Linux user. Never run this as a system service.
set -euo pipefail
umask 077
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$project"
action="${1:-}"
platform=$(service_platform)
ubuntu="$project/deploy/ubuntu"
launcher="$project/deploy/service/run.sh"
case "$action" in
  logs) exec tail -n "${SHEPHERD_LOG_LINES:-100}" "$log" ;;
  install|uninstall|status) ;;
  *) echo "Usage: manage.sh {install|uninstall|status|logs}" >&2; exit 2 ;;
esac

existing_session=false
if [[ "$action" != status ]]; then
  if [[ -L "$state/checkout" && ! "$state/checkout" -ef "$project" ]]; then
    echo "Another checkout is registered. Uninstall there before switching checkouts." >&2
    exit 1
  fi
  if [[ "$platform" == termux ]] && tmux has-session -t "=$session" 2>/dev/null; then
    existing_session=true
    pane=$(tmux display-message -p -t "=$session:" '#{pane_current_path}')
    if [[ ! "$pane" -ef "$project" ]]; then
      echo "The existing tmux session belongs to another checkout. Leaving it running." >&2
      exit 1
    fi
  fi
fi

if [[ "$action" == install ]]; then
  command -v flock >/dev/null
  if [[ "$platform" == termux ]]; then
    command -v tmux >/dev/null
    "$ubuntu/tailscale.sh" start
  fi
  # The boot path can see a delayed network. Only interactive installation preflights it.
  result=$(bun run server/main.ts --fleet --supervised --check-config)
  echo "$result"
  if [[ "$result" == *"Fleet hub "* && ! -s ui/dist/index.html ]]; then
    echo "Building the hub dashboard."
    bun run build:ui
  fi
  mkdir -p "$state"
  ln -sfn "$project" "$state/checkout"
  # Non-interactive logins often omit Bun and version-managed provider CLIs.
  printf '%s\n' "$PATH" > "$state/path"
fi

case "$platform" in
  termux)
    case "$action" in
      install)
        if [[ -f "$state/termux-disabled" ]]; then unlink "$state/termux-disabled"; fi
        touch "$state/termux-enabled"
        "$ubuntu/start-shepherd.sh" start
        if [[ "$existing_session" == true ]] && ! supervisor_pid >/dev/null; then
          echo "A running launcher is left in place. The shared supervisor takes effect on the next full service start."
        fi
        echo "Automatic boot uses the existing native Termux:Boot and nio_starter.sh hooks."
        ;;
      uninstall)
        mkdir -p "$state"
        touch "$state/termux-disabled"
        if [[ -f "$state/termux-enabled" ]]; then unlink "$state/termux-enabled"; fi
        "$ubuntu/start-shepherd.sh" stop
        ;;
      status)
        if [[ -f "$state/termux-disabled" ]]; then echo "Termux startup disabled."; fi
        "$ubuntu/start-shepherd.sh" status
        ;;
    esac
    ;;
  wsl)
    powershell.exe -NoProfile -NonInteractive -File "$(wslpath -w "$project/deploy/service/task.ps1")" \
      -Action "$action" -Distro "$WSL_DISTRO_NAME" -LinuxUser "$(id -un)" -Launcher "$launcher"
    # Stopping wsl.exe can leave its Linux process running. Only signal our lock holder.
    if [[ "$action" == uninstall ]] && pid=$(supervisor_pid); then kill -TERM "$pid"; fi
    ;;
  systemd)
    unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    unit=shepherd.service
    # Keep one unit when upgrading an existing worker installation.
    if [[ -f "$unit_dir/shepherd-worker.service" ]]; then unit=shepherd-worker.service; fi
    if [[ "$action" != status && -f "$unit_dir/$unit" ]] && ! grep -Eq '^ExecStart=/bin/bash %S/shepherd-(worker|service)/checkout/deploy/(worker|service)/run[.]sh$' "$unit_dir/$unit"; then
      echo "Refusing to modify an unrelated unit: $unit" >&2
      exit 1
    fi
    case "$action" in
      install)
        mkdir -p "$unit_dir"
        cat > "$unit_dir/$unit" <<'UNIT'
[Unit]
Description=Shepherd fleet service
After=network.target

[Service]
Type=simple
ExecStart=/bin/bash %S/shepherd-service/checkout/deploy/service/run.sh
Restart=always
RestartSec=10
TimeoutStopSec=30

[Install]
WantedBy=default.target
UNIT
        systemctl --user daemon-reload
        systemctl --user enable --now "$unit"
        ;;
      uninstall)
        if [[ -f "$unit_dir/$unit" ]]; then
          systemctl --user disable --now "$unit"
          unlink "$unit_dir/$unit"
          systemctl --user daemon-reload
        fi
        ;;
      status) systemctl --user --no-pager status "$unit" ;;
    esac
    ;;
esac
case "$action" in
  status)
    if pid=$(supervisor_pid); then echo "Supervisor PID: $pid"; fi
    ;;
  uninstall)
    for file in "$state/checkout" "$state/path"; do
      if [[ -L "$file" || -f "$file" ]]; then unlink "$file"; fi
    done
    ;;
  install) echo "Service log: $log" ;;
esac
