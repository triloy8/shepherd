#!/usr/bin/env bash
# Install as the current user, never as a system-wide or privileged service.
set -euo pipefail
umask 077
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
action="${1:-install}"
case "$action" in install|uninstall) ;; *) echo 'Usage: install.sh [install|uninstall]' >&2; exit 2 ;; esac
state="${XDG_STATE_HOME:-$HOME/.local/state}/shepherd-worker"
if [[ "$action" == install ]]; then
  command -v flock >/dev/null
  bun run server/main.ts --managed-worker --check-config
  mkdir -p "$state"
  # Non-interactive logins often omit Bun and version-managed provider CLIs.
  printf '%s\n' "$PATH" > "$state/path"
fi
if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
  powershell.exe -NoProfile -NonInteractive -File "$(wslpath -w "$PWD/deploy/worker/task.ps1")" \
    -Action "$action" -Distro "$WSL_DISTRO_NAME" -LinuxUser "$(id -un)" -Launcher "$PWD/deploy/worker/run.sh"
  # Stopping wsl.exe can leave its Linux process running. Only signal our lock holder.
  if [[ "$action" == uninstall && -r "$state/supervisor.pid" ]]; then
    read -r pid < "$state/supervisor.pid"
    if [[ "$pid" =~ ^[1-9][0-9]*$ && "/proc/$pid/fd/9" -ef "$state/worker.lock" ]]; then
      kill -TERM "$pid"
    fi
  fi
else
  unit="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/shepherd-worker.service"
  if [[ "$action" == uninstall ]]; then
    systemctl --user disable --now shepherd-worker.service
    unlink "$unit"
    systemctl --user daemon-reload
    exit 0
  fi
  mkdir -p "$(dirname "$unit")"
  # Use a fixed symlink so systemd does not interpret repository path characters.
  ln -sfn "$PWD" "$state/checkout"
  cat > "$unit" <<'UNIT'
[Unit]
Description=Shepherd fleet worker
After=network.target

[Service]
Type=simple
ExecStart=/bin/bash %S/shepherd-worker/checkout/deploy/worker/run.sh
Restart=always
RestartSec=10
TimeoutStopSec=30

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload
  systemctl --user enable --now shepherd-worker.service
fi
if [[ "$action" == install ]]; then echo "Worker log: $state/worker.log"; fi
