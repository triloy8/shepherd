# Shepherd fleet over Tailscale

Use the same checkout and command on the hub and on each worker. Tailscale supplies membership, stable device IDs and DNS names. Shepherd keeps the active connections in memory. There is no pairing code, device database or operator secret.

## Set up the tailnet once

Sign in to Tailscale on each machine with the same personal account. Shepherd checks the numeric Tailscale user ID on both ends against the local network map. It ignores devices with a different owner, missing identity, shared access or a service identity. The first label of each machine’s MagicDNS name determines its role.

| MagicDNS name | Running `bun run fleet` |
| --- | --- |
| `shepherd-host` | Serves the dashboard, runs local conversations and coordinates workers. |
| `shepherd-laptop`, `shepherd-desktop` or another `shepherd-<name>` | Starts a headless worker that connects to the hub. |
| Any other name | Fleet startup stops with a naming hint. Browser access still works. |

**Every online device owned by the same Tailscale user that can reach the hub can operate the dashboard**, including host controls and work on connected nodes. This includes processes and other local users on those devices. Only use this setup with trusted machines. Review the tailnet access policy and restrict TCP 443 to the hub as needed. A matching hostname alone never grants access. For dashboard-only clients, active Tailscale traffic from a device still in the network map also counts as presence when the online flag lags. Hubs and workers must still be online.

Use the [Tailscale CLI](https://tailscale.com/docs/reference/tailscale-cli) to set the machine name if needed. Changing it updates the MagicDNS address, which can affect existing links. Keep the hub named exactly `shepherd-host` and give each worker a unique name. For a WSL laptop run this in Windows PowerShell.

```powershell
tailscale set --hostname=shepherd-laptop
```

Check the actual MagicDNS names in the Tailscale console. A duplicate name may receive a numeric suffix. On the hub, use `tailscale set --hostname=shepherd-host` only if its existing name needs to change.

Enable MagicDNS and HTTPS on the tailnet. Use [private Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) on the hub's standard HTTPS port directly to the loopback web listener. Do not use Funnel, an untrusted proxy or port forwarding. Shepherd trusts local processes on the hub. It expects Serve to overwrite the forwarded client address and uses that address to look up the peer in the local network map. Keep the listener private and use current Tailscale versions.

## Run from the repository

Install Bun, Git and the providers you want on each machine. Authenticate the provider CLIs locally. From the repository root on both devices run

```bash
bun install
bun run fleet --check-config
```

On the hub, build the UI after pulling changes. Configure private Serve once if it is not already pointing at the listener.

```bash
bun run build:ui
tailscale serve --bg http://127.0.0.1:8788
```

On the managed Ubuntu host use `bash deploy/ubuntu/tailscale.sh cli serve --bg http://127.0.0.1:8788` instead. Keep the existing mapping if it is already set. The hub automatically allows its own HTTPS MagicDNS origin, uses the configured local web port, and adds web to any other configured surfaces. Discord conversations remain local.

Launch both roles with

```bash
bun run fleet
```

For existing supervisors, set `SHEPHERD_FLEET_ENABLED=true` in envs/common.env to use the same behavior with `bun run start`. Plain start without that setting retains standalone behavior. Do not run two hubs against the same port.

On WSL, use the Windows Tailscale installation. Verify `tailscale.exe status --json` works from Linux. The runtime checks the standard Windows installation path, then PATH. Elsewhere it uses the repository's managed socket if present or the system CLI. Set `SHEPHERD_TAILSCALE_BIN` to an executable path if needed. No Tailscale API key is required.

## Operation

A node uses the normal local provider sessions with the read-only policy by default. Set `SHEPHERD_POLICY=workspace` explicitly to allow workspace edits. Broader presets on a node are limited to read-only. Read-only still permits file reads. The node serves no UI or incoming web listener. Each authorized operator can access local conversation history and submit work without per-turn confirmation in the node terminal.

The sidebar lists active or archived conversations from the host and all connected workers together. Each device supplies its own history and pagination cursor. The browser sorts the loaded conversations by recency and labels each with its device and provider. Use **Load more conversations** to fetch older pages.

Choose the execution device in **New conversation**. Its available agents and project paths apply. Opening an existing conversation automatically routes messages, approvals, steering, images and teams to its owner. Switching conversations keeps unsent drafts in memory, separate for each device and thread. Reloading the page clears drafts. Host operations and account resets are local only. Discord remains local and teams run on a single device.

The node waits when there is no unique visible online hub. Check the machine names, ownership, DNS, access rules and private Serve if it does not connect. A disconnected node disappears from the roster. A selected offline device never falls back to local execution. Work already accepted may continue, so check history before resending.

The network map refreshes every ten seconds. Lost access or a failed refresh drops worker links. Restart after changing the local Tailscale account, device identity or MagicDNS name. A worker must see exactly one eligible hub.
