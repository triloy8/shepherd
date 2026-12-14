#!/usr/bin/env bash
# Install and inspect one service per Linux user. Never run this as a system service.
set -euo pipefail
umask 077
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
cd "$project"
action="${1:-}"
platform=$(service_platform)
launcher="$project/deploy/service/run.sh"
case "$action" in
  logs) exec tail -n "${SHEPHERD_LOG_LINES:-100}" "$log" ;;
  boot)
    [[ "$platform" == termux ]] || { echo "Boot hook requires the Termux Ubuntu chroot." >&2; exit 2; }
    [[ -L "$state/checkout" ]] || { echo "Shepherd service is not installed."; exit 0; }
    ;;
  install|uninstall|status) ;;
  *) echo "Usage: manage.sh {install|uninstall|status|logs}" >&2; exit 2 ;;
esac
if [[ -L "$state/checkout" && ! "$state/checkout" -ef "$project" ]]; then
  echo "Run service commands from the registered checkout: $(readlink "$state/checkout")" >&2
  exit 1
fi

if [[ "$platform" == termux ]]; then
  source "$project/deploy/service/termux.sh"
  if [[ "$action" == install || "$action" == boot ]]; then
    check_session
    # Tailscale is independent. A delayed connection is retried by the supervisor at boot.
    "$project/deploy/ubuntu/tailscale.sh" start || echo "Tailscale startup failed. Check its logs." >&2
  fi
fi

if [[ "$action" == install ]]; then
  command -v flock >/dev/null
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
  termux) termux_service "$action" ;;
  wsl)
    powershell.exe -NoProfile -NonInteractive -File "$(wslpath -w "$project/deploy/service/task.ps1")" \
      -Action "$action" -Distro "$WSL_DISTRO_NAME" -LinuxUser "$(id -un)" -Launcher "$launcher"
    # Stopping wsl.exe can leave its Linux process running. Only signal our lock holder.
    if [[ "$action" == uninstall ]] && pid=$(supervisor_pid); then kill -TERM "$pid"; fi
    ;;
  systemd)
    unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    unit=shepherd.service
    if [[ "$action" != status && -f "$unit_dir/$unit" ]] && ! grep -Fxq 'ExecStart=/bin/bash %S/shepherd-service/checkout/deploy/service/run.sh' "$unit_dir/$unit"; then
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
