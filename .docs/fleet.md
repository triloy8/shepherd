# Shepherd fleet over Tailscale

Use the same checkout and command on the hub and on each worker. Tailscale supplies membership, stable device IDs and DNS names. Shepherd keeps the active connections in memory. There is no pairing code, device database or operator secret.

## Set up the tailnet once

Sign in to Tailscale on each machine with the same personal account. Shepherd checks the numeric Tailscale user ID on both ends against the local network map. It ignores devices with a different owner, missing identity, shared access or a service identity. The first label of each machine’s MagicDNS name determines its role.

| MagicDNS name | Running `bun run fleet` |
| --- | --- |
| `shepherd-host` | Serves the dashboard, runs local conversations and coordinates workers. |
| `shepherd-laptop`, `shepherd-desktop` or another `shepherd-<name>` | Starts a headless worker that connects to the hub. |
| Any other name | Fleet startup stops with a naming hint. Browser access still works. |

**Every online device owned by the same Tailscale user that can reach the hub can operate the dashboard**, including host controls and work on connected nodes. This includes processes and other local users on those devices. Only use this setup with trusted machines. Review the tailnet access policy and restrict TCP 443 to the hub as needed. A matching hostname alone never grants access. For dashboard-only clients, active Tailscale traffic from a device still in the network map also counts as presence when the online flag lags. Remote hubs and workers must still appear online.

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

A worker uses its own provider sessions and local `SHEPHERD_POLICY`. Unset or blank selects `read_only`. Explicit settings use the [standard presets](../README.md#setup), including `workspace` for workspace edits and `provider_default` for the agent’s own defaults. Invalid settings fail startup. The hub cannot override the policy in a conversation request.

**Before upgrading workers**, check the launcher environment and `envs/common.env`. The example sets `SHEPHERD_POLICY=bypass`. Workers previously downgraded that setting to read-only. They now honor it, allowing every authorized Fleet operator to request unrestricted writes and network access without approval where supported. Set `SHEPHERD_POLICY=read_only` to retain read-only behavior. Operators can still read files and conversation history. The worker serves no UI or incoming web listener.

The sidebar lists active or archived conversations from the host and all connected workers together. Each device supplies its own history and pagination cursor. The browser sorts the loaded conversations by recency and labels each with its device and provider. Use **Load more conversations** to fetch older pages.

Choose the execution device in **New conversation**. Its available agents and project paths apply. Opening an existing conversation automatically routes messages, approvals, steering, images and teams to its owner. Switching conversations keeps unsent drafts in memory, separate for each device and thread. Reloading the page clears drafts. Host controls target one selected device. Account resets remain local to the hub. Discord remains local and teams run on a single device.

The node waits when there is no unique visible online hub. Check the machine names, ownership, DNS, access rules and private Serve if it does not connect. A disconnected node disappears from the roster. A selected offline device never falls back to local execution. Work already accepted may continue, so check history before resending.

## Discovery and access failures

Shepherd reads Tailscale status every ten seconds. In Tailscale 1.104.2, [Self.Online](https://github.com/tailscale/tailscale/blob/v1.104.2/ipn/ipnlocal/local.go#L1553-L1558) reports whether the [control-plane long poll is open](https://github.com/tailscale/tailscale/blob/v1.104.2/health/health.go#L770-L778). A running local daemon can still have a valid network map and serve traffic during a poll interruption. Shepherd requires a mapped, unexpired local identity and checks its user, device ID, role and MagicDNS origin against startup. A change to Self.Online or Self.Active alone leaves streams and worker links intact.

- **403 Forbidden** indicates a rejected request or identity. Check the private Serve origin, ownership, device expiry, roles and login. A removed or ineligible peer loses access on the next refresh. Restart Shepherd after an intentional local account, device or name change.
- **503 Fleet discovery temporarily unavailable** means the hub cannot verify membership. Shepherd discards the view immediately, ends remote event streams and disconnects workers. Direct loopback access remains available. Check `bun run service:logs` and Tailscale status on the hub if this persists. Discovery warnings omit raw command output and appear at most once per minute, with a recovery message after a reported failure.

Once a valid view returns, workers reconnect and the dashboard retries reads and event streams. A browser opening the dashboard during an outage retries the initial page every ten seconds. Shepherd never automatically resubmits messages or host actions. Check the conversation or host status before retrying an interrupted submission.

## Service startup and recovery

Use a dedicated checkout with Bun, Bash, tmux and flock. Run as the provider user in Linux, WSL2 or the phone’s Ubuntu chroot. Connect Tailscale first. If you enabled the optional userspace Tailscale daemon, Shepherd starts it in its own session.

```bash
bun install --frozen-lockfile
bun run service:run
bun run service:status
bun run service:logs
```

`service:run` checks Fleet configuration, builds a missing hub dashboard and starts a detached `shepherd` tmux session. Each launch selects the role from MagicDNS. Repeating the command reports the existing supervisor. It refuses to take over an unrelated session or a service in another checkout. Run `bun run service:stop` to stop the supervisor and its child. Tailscale, other sessions, conversation history and logs stay in place.

After reboot, WSL shutdown or Android terminating the chroot, reopen your Linux shell and repeat `bun run service:run`. No login scripts or scheduled tasks are needed. While tmux runs, the supervisor restarts Shepherd after a deploy or crash. Repeated failures back off from two seconds to one minute. The log rotates at startup above 5 MiB and retains one previous file.

Status reports the supervisor. Use logs and the Fleet roster to verify connectivity. Disconnected workers retry discovery. No commands are queued while offline. An interrupted agent turn may need to be resumed manually.

### Moving from manual tmux to the service

Save these instructions outside Shepherd and finish active turns before stopping the hub. If you previously registered an automatic launcher, disable it using the original version before switching. For manual launches, verify a clean checkout and fetch the branch on each device first.

```bash
cd ~/shepherd && git status --short && git fetch origin feature/fleet
```

1. On WSL, press Ctrl+C in the pane running `bun run fleet`. Use a separate WSL shell if the old pane belongs to a session named `shepherd`. Close that session once its work is finished so the name is free.

   ```bash
   cd ~/shepherd && git switch --detach FETCH_HEAD &&
   bun install --frozen-lockfile &&
   bun run service:run && bun run service:status
   ```

2. On the phone, enter Ubuntu normally as `nio`. Keep your Android launcher and mounts unchanged. From outside the old `shepherd` session, stop only the old restart loop and refresh the dashboard.

   ```bash
   cd ~/shepherd && tmux kill-session -t '=shepherd' &&
   git switch --detach FETCH_HEAD && bun install --frozen-lockfile &&
   bun run build:ui && bun run service:run && bun run service:status
   ```

   Leave `shepherd-tailscale` running. Check `bun run service:logs` and confirm the worker reconnects in Fleet.

## Host controls across devices

Open **Host controls** and choose the device, independently of the open conversation. Verify its running commit and checkout, then choose **Restart host** or **Deploy host** and confirm the named target. A managed worker runs the action locally, waits for active work and pending approvals, and reconnects. Only the selected process restarts. The dashboard checks the new process identity without resending the operation. Review the running commit after reconnection.

Manual workers expose status only. Older versions require a one-time update on the worker. Deploying a branch requires a clean checkout, working Git credentials and a target that includes the shared service launcher. Use `feature/fleet` until the feature reaches `main`. Workers validate their headless configuration, server build and tests locally.

**Running the supervisor gives authorized dashboard operators permission to restart the worker and deploy code from its Git origin.** Build scripts and tests run as the worker account, independently of the conversation execution policy. Only run it for a trusted hub, operators and repository.
