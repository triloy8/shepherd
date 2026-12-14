#!/usr/bin/env bash
# Compatibility entry point for previously registered systemd units and WSL tasks.
exec bash "$(dirname "${BASH_SOURCE[0]}")/../service/run.sh" legacy-worker
