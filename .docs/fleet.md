# Shepherd fleet over Tailscale

Use the same checkout and command on the hub and on each worker. Tailscale supplies membership, stable device IDs and DNS names. Shepherd keeps the active connections in memory. There is no pairing code, device database or operator secret.

## Set up the tailnet once

Review your existing grants and make sure you have another way to administer the machines before tagging them. A [tagged device](https://tailscale.com/docs/features/tags) loses its user-based identity. This can change access to other services. Treat permission to assign the hub and operator tags as administrative access to every worker.

| Tailscale tag | Access |
| --- | --- |
| `tag:shepherd-hub` | Runs the UI and local conversations, coordinates workers. Assign to one machine. |
| `tag:shepherd-node` | Starts a headless runtime and connects out to the hub. |
| `tag:shepherd-operator` | Allows a device to use the remote UI, including host controls and all connected workers. Independent of execution role. |

For a phone hub and a WSL laptop, tag the phone as hub and the Windows machine as node. Add the operator tag to the Windows machine **only if** you want every local user and process there to have operator access. The hub itself can use the UI over loopback or its private Serve URL. A browser-only machine only needs the operator tag.

Merge these entries into the existing tailnet policy. Preserve other required rules and review broad grants, which are additive. Restrict tag assignment to trusted administrators.

```json
{
  "tagOwners": {
    "tag:shepherd-hub": ["autogroup:admin"],
    "tag:shepherd-node": ["autogroup:admin"],
    "tag:shepherd-operator": ["autogroup:admin"]
  },
  "grants": [
    {
      "src": ["tag:shepherd-node", "tag:shepherd-operator"],
      "dst": ["tag:shepherd-hub"],
      "ip": ["tcp:443"]
    }
  ]
}
```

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

Choose an execution device in the sidebar. Switching devices reloads the UI, so save unsent drafts first. Conversation listings, approvals, steering, event streams and teams are scoped to that device. Host operations and account resets are local only. There is no cross-device team scheduling or merged conversation list yet.

The node waits when there is no unique visible online hub. Check the tags, DNS, access rules and private Serve if it does not connect. A disconnected node disappears from the roster. A selected offline device never falls back to local execution. Work already accepted may continue, so check history before resending.

The network map refreshes every ten seconds. Lost access or a failed refresh drops worker links. Restart after changing the local role or renaming the local device. Both role tags on one device are invalid. A worker changing hubs must see exactly one eligible hub. Restrict which coordinators each node can reach through the tailnet policy.
