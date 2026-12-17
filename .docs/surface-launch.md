# Surface launch and lifecycle

## Selection

`bun run start` launches `server/main.ts`. Store the selection in
`envs/common.env`, or supply it through the process environment:

```env
SHEPHERD_SURFACES=discord
```

In standalone mode an unset value defaults to Discord. An explicitly
empty value, malformed name, duplicate, or unregistered surface is an error.
Registered surfaces are `discord` and `web`. Select either or both. Teams are
included in the web UI and use the same loopback HTTP/SSE listener;
see [web API](web-api.md) for configuration. The UI is built and deployed with
Shepherd. Arbitrary website hosting is not included.

`bun run check:config` validates configuration without creating a runtime,
logging in, starting Codex, or opening a listener. It checks credential presence
and value syntax, not whether remote credentials are accepted. Setup supplies the
default in the common example; existing configuration is preserved. Changing
selection takes effect at the next host restart, not live.

## Fleet launch

`bun run service:run` starts the supervised Fleet process. `bun run fleet`
starts the same role in the foreground. Setting `SHEPHERD_FLEET_ENABLED=true`
also enables Fleet for `bun run start`. All three read the local Tailscale
map before preparing surfaces. Check the role with `bun run fleet --check-config`.

- The hub defaults to web and adds web to any explicit selection. A copied
  `SHEPHERD_SURFACES=discord` therefore requires Discord credentials.
- A worker selects the web adapter for outbound Fleet transport only. It
  opens no web listener, disables signal webhook ingress and uses the
  [worker’s local execution policy](fleet.md#operation).

See [Fleet startup and recovery](fleet.md#service-startup-and-recovery)
for tmux supervision and manual startup after reboot.

## Configuration boundaries

Shared configuration comes from process variables and `envs/common.env`.
Common values are loaded into the process for Codex subprocesses. Each selected
adapter receives an isolated overlay from `envs/<name>.env`, with process/common
values taking precedence. Disabled adapter files are not read, validated, or
imported; adapter files cannot leak values into another adapter's configuration.
When the running host validates a deployment, its child commands reread the
current `envs/common.env`; values loaded by the old host are omitted from those
children so edits and removals are validated. Variables supplied explicitly by
the launcher or process remain overrides.

Runtime settings (including model, sandbox, signal listener and deployment
configuration) belong in common.env or the process environment. Adapter files
hold adapter settings only. Discord credentials are required only if Discord is
selected. See [web access rules](web-api.md#private-access-and-trust) for each mode.
There is no interactive menu during unattended startup.

## Runtime ownership

The host creates exactly one conversation/runtime owner, deployment lifecycle,
and signal runtime. Every adapter gets its own surface application context and
bound ingress/interaction capabilities. Conversation bindings are namespaced by
adapter and surface ID; navigation/listening state remains separate.

Existing exclusive thread binding is preserved: attempting to attach a thread
already active on another surface still fails. This change does not implement
shared-thread browsing or simultaneous cross-surface approvals/user-question forms. The web API
exposes these application operations through a private-network HTTP/event
contract under `/api`. Detach a thread before attaching it through another surface.

The host owns process signals, global restart/deploy, quiescing and final session
shutdown. Active turns and pending decisions, including structured user questions,
block normal restart/deployment. Question state is process-local, and shutdown
expires pending question records. An adapter exposes start, stop, and optional signal presentation; it
reports ready/degraded health through its context and receives a shutdown abort
signal. Adapter construction must not start network activity. Stop must release
partially started resources, tolerate repeated calls, and prevent pending startup
from reactivating the adapter after shutdown.

## Failure behavior

All selected configurations are validated before runtime creation. Adapters
start in selection order. If any selected adapter cannot start, or the shared
signal listener cannot bind, startup fails and cleans up all initialized
resources. The host does not silently ignore a failed selection.

After startup, an adapter disconnect reports degraded health and leaves the
other adapters and ongoing agent work running. Discord uses its SDK reconnect
behavior and reports recovery. An invalidated session reports that restart is
required. These are in-process isolation guarantees, not separate-process crash
isolation. There is no generic automatic adapter restart loop in this change.

Health transitions appear in host logs; the host also exposes a health snapshot
for integrations/tests. Web adds a `/api/health` availability
endpoint, not a full host-health snapshot. Existing Discord commands retain their defaults. `!providers` discovers registered agents;
`!newthread [provider]` and `!limits [provider]` optionally select one by its opaque ID.
Signal notices go only to the adapter named by their delivery target. Presentation
failure is logged without discarding the underlying signal execution.

Shutdown first quiesces ingress and aborts pending adapter startup, then stops
the signal listener, closes adapters, and stops conversations. Cleanup continues
if an adapter stop fails; repeated stop requests share the same shutdown promise.
The external supervisor restarts the whole host after deployment or global
restart. Tailscale remains independently supervised.

## Validation and rollout

Tests exercise two synthetic adapters with shared runtime identity and separate
surface state, invalid configuration, partial startup failure, signal routing,
degraded/recovered health, and shutdown during pending login. Additional tests exercise real loopback HTTP/SSE and web beside another surface
in one host. Compiled and source entrypoints are the same launcher.

Merge and deploy through the normal Shepherd flow. Standalone installations with
no selection configured continue using Discord. Fleet always includes web. Follow the [team migration guide](../deploy/README.md#teams-in-the-web-interface)
when retiring the separate preview. The UI shares the host lifecycle;
no separate shepherd-ui deployment is required.
