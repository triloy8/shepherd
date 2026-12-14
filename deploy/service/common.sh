# Shared by the OS launchers, supervisor and service commands.
project="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
state="${XDG_STATE_HOME:-$HOME/.local/state}/shepherd-service"
legacy="${XDG_STATE_HOME:-$HOME/.local/state}/shepherd-worker"
log="${SHEPHERD_LOG_DIR:-$project/logs}/shepherd.log"
session="${SHEPHERD_TMUX_SESSION:-shepherd}"

service_platform() {
  if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then echo wsl
  elif [[ -e /dev/binder || -n "${TERMUX_VERSION:-}" ]] || grep -qs 'com.termux/files/' /proc/self/mountinfo; then echo termux
  elif [[ "$(uname -s)" == Linux ]]; then echo systemd
  else echo "Unsupported service platform." >&2; return 1
  fi
}

supervisor_pid() {
  local pid
  [[ -r "$state/supervisor.pid" ]] || return 1
  read -r pid < "$state/supervisor.pid" || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ && "/proc/$pid/fd/9" -ef "$state/service.lock" ]] || return 1
  echo "$pid"
}
