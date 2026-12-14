# Shared paths for the tmux supervisor and service commands.
project="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
state="${XDG_STATE_HOME:-$HOME/.local/state}/shepherd-service"
log="${SHEPHERD_LOG_DIR:-$project/logs}/shepherd.log"
session="${SHEPHERD_TMUX_SESSION:-shepherd}"

supervisor_pid() {
  local pid
  [[ -r "$state/supervisor.pid" ]] || return 1
  read -r pid < "$state/supervisor.pid" || return 1
  [[ "$pid" =~ ^[1-9][0-9]*$ && "/proc/$pid/fd/9" -ef "$state/service.lock" ]] || return 1
  echo "$pid"
}
