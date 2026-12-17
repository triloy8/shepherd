# Shepherd deployment on rooted Android

This guide sets up a [Fleet hub](../.docs/fleet.md) inside an Ubuntu 24.04
chroot. The shared tmux supervisor requires Tailscale. For a WSL or Linux
worker, follow the [Fleet guide](../.docs/fleet.md#prepare-each-checkout).
For standalone operation, follow [standalone startup](../README.md#build-and-start-standalone).

This setup follows LinuxDroidMaster's
[Ubuntu chroot tutorial](https://github.com/LinuxDroidMaster/Termux-Desktops/blob/main/Documentation/chroot/ubuntu_chroot.md)
and assumes:

- Ubuntu rootfs: `/data/local/tmp/chrootubuntu`
- Ubuntu user: `nio`
- Shepherd checkout: `/home/nio/shepherd`
- Termux home: `/data/data/com.termux/files/home`

Enter Ubuntu with your existing chroot launcher. Shepherd runs entirely inside Ubuntu.

- `deploy/service/manage.sh` manages the Fleet service in tmux as `nio`.
- `deploy/ubuntu/setup.sh` installs and refreshes Ubuntu dependencies.
- `deploy/ubuntu/tailscale.sh` optionally installs and supervises private host networking.

> [!CAUTION]
> Chroot mounts can remain active after leaving Ubuntu. Never delete or move
> `/data/local/tmp/chrootubuntu` while it is mounted.

## 1. Prepare the checkout and install tools

Enter Ubuntu as `nio`. For a new checkout:

```bash
cd /home/nio
git clone https://github.com/triloy8/shepherd.git
```

For a running service, use [Updating](#updating). A deployed checkout
normally has a detached HEAD, so plain `git pull` has no current branch.
For an existing stopped checkout, confirm the revision and check for local
changes before continuing.

Then run the idempotent setup:

```bash
cd /home/nio/shepherd
./deploy/ubuntu/setup.sh
```

The setup script installs Ubuntu packages, Bun, Codex CLI `0.177.1`,
project dependencies, and missing runtime environment files. Existing `.env`
files are preserved. It is safe to rerun after updates.

Start a new login shell if Bun was installed for the first time, then verify:

```bash
exec "$SHELL" -l
bun --version
codex --version
gh --version
tmux -V
```

OpenAI's [Codex CLI getting-started guide](https://help.openai.com/en/articles/11096431)
identifies `@openai/codex` as the official package.

## 2. Configure Shepherd inside Ubuntu

The setup script copies the common example if needed. Review it before
starting. For a web-only hub, edit these values in `envs/common.env`.

```env
SHEPHERD_SURFACES=web
SHEPHERD_POLICY=workspace
```

Choose the [execution policy](../README.md#setup) for your agents. The example
file ships with `bypass`. To include Discord, set `SHEPHERD_SURFACES=discord,web`
and configure `DISCORD_BOT_TOKEN` in `envs/discord.env` or the process environment.
Fleet adds web even when only Discord is selected. Teams share the web listener.

Authenticate as `nio`:

```bash
codex login
gh auth login
codex login status
gh auth status
```

If needed, use `codex login --device-auth` on the phone.

Install the generic skills as `nio` at `/home/nio/.agents/skills` and preserve
or configure `github/local.env` using the
[shared skills guide](../.docs/shared-skills-location.md). The host processes
inherit `HOME=/home/nio`, so the standard installation needs no
`SHEPHERD_SKILLS_DIR` override or launcher change. Install skills once; they are
not automatically updated when Shepherd starts or deploys.

Claude and Antigravity conversations need one more step: neither reads
`~/.agents/skills` directly. Make `~/.claude/skills` (preserving Claude Code's
existing sync state) and `~/.gemini/config/skills` symbolic links to the whole
shared skills directory, as described in
[Claude Code discovery](../.docs/shared-skills-location.md#claude-code-discovery)
and [Antigravity discovery](../.docs/shared-skills-location.md#antigravity-discovery).
Without those links, Claude and Antigravity conversations have no `github` or
`playwright-cli` skill.

Run `bun run check` and `bun run test` to verify the checkout. Complete
[private networking](#private-networking-with-tailscale) before validating
the Fleet role. Skip the team migration section on a fresh install.

## Teams in the web interface

Teams use the existing web listener, origin, UI build, and supervisor. Select
`web` (or `discord,web`) in `SHEPHERD_SURFACES`. No separate surface or port is
needed. Every ordinary conversation starts with zero workers; delegation creates
a saved team. The Swarm button opens the roster and read-only worker history.

### Retire an existing Orbit installation

1. Finish active work before the handoff and save the current configuration.
2. Stop any separate preview supervisor. Only one host may write team records.
3. Remove `swarm` from `SHEPHERD_SURFACES`; the retired surface is not accepted.
   Keep `web` and any other supported surfaces you already use.
4. Preserve `~/.shepherd/swarm-groups`, provider session directories, and worker
   checkouts. If the old adapter env file set `SHEPHERD_SWARM_STATE_DIR`, move that
   value into `envs/web.env`. The same records and dispatch receipts are read
   directly; no conversion or compatibility adapter is needed.
5. Retire `envs/swarm.env` and the old dedicated proxy handler. Open the existing
   web URL. Do not reset unrelated proxy handlers.
6. Run `bun run check:config`, build and test, then deploy/restart through the
   normal supervisor. Verify `/api/health`, open a saved manager in web, and
   inspect its team. Its next turn restores worker watches.

Code deployment does not edit local configuration or private proxy routes.
Configuration validation does not prove provider execution or automatic manager
continuation; those require a real assignment. Browser disconnects leave work
running. Team events reconnect with a fresh snapshot. After a process restart,
conversation handles, watches and pending questions are volatile; saved membership,
assignment receipts and provider history survive. Resume the parent conversation
and its next turn renews watches. Do not automatically resend uncertain assignments.
Deployment validation runs its child commands with the current checkout's
`envs/common.env`; values loaded by the already-running host are excluded so
editing or removing a setting is checked before restart. Values supplied by the
launcher or process remain explicit overrides. Surface env files remain scoped
to their selected adapters.

### Rollback

Preserve team storage, provider state and worker checkouts when rolling back.
A revision predating teams can still run `web`, but cannot manage saved teams.
Do not run two hosts against the same records. Rolling back does not undo worker
changes or stop provider-launched commands; see the
[command cancellation gap](../.docs/errors.md#codex-turn-interruption-can-leave-a-running-command-alive).

## Private networking with Tailscale

Fleet needs a signed-in Tailscale daemon. The repository-managed daemon is
optional. If it is already configured, check its status and Serve mapping
before changing anything.

Install Tailscale during provisioning with:

```bash
./deploy/ubuntu/setup.sh --with-tailscale
```

On an already provisioned host, install only Tailscale without sudo:

```bash
./deploy/ubuntu/tailscale.sh install
./deploy/ubuntu/tailscale.sh login
```

The installer downloads the official Tailscale `1.104.2` static archive for
ARM64 or AMD64, verifies its published SHA-256 checksum, and enables startup
only after successful installation. Downloads happen only during explicit
installation, never at boot. Existing version directories are reused; an
installation does not restart a running daemon. The checksum is fetched over
HTTPS from the same official release source.

Open the login link using your personal Tailscale account. Sign in to that
same tailnet in the client’s Tailscale app. Login is explicit and bounded
to 60 seconds; if it times out, complete authorization and check status, or
rerun login. Login sets hostname `shepherd-host`, disables DNS management and
route acceptance. Boot does not run login or change saved network preferences.

The daemon runs as the Ubuntu user in userspace networking mode, without root,
TUN configuration, or system routing changes. It supports private Serve for inbound access. Outbound applications
do not automatically use Tailscale. Installation leaves Serve unconfigured.

Check the mapping and [Fleet access requirements](../.docs/fleet.md#set-up-the-tailnet-once).
If the hub has no existing HTTPS handler, point private Serve at the web port
(default 8788). Keep an existing correct mapping and never enable Funnel.

```bash
./deploy/ubuntu/tailscale.sh cli serve status
# Only for initial setup with the default web port
./deploy/ubuntu/tailscale.sh cli serve --bg http://127.0.0.1:8788
```

State and device identity live in `~/.local/state/tailscale` (mode 700), outside
the checkout. Binaries live in `~/.local/lib/tailscale`. Preserve the state
folder across updates and rollbacks; never commit it. Its `enabled` marker opts
this host into starting the daemon when you run `bun run service:run`. Setup
without `--with-tailscale` preserves that choice.

The independent `shepherd-tailscale` tmux supervisor retries daemon exits every
five seconds. Stopping or redeploying Shepherd leaves Tailscale running.
Allow Termux to run in the background. If Android terminates the environment,
reopen Ubuntu and run the service again.

```bash
./deploy/ubuntu/tailscale.sh status
./deploy/ubuntu/tailscale.sh logs
./deploy/ubuntu/tailscale.sh stop     # temporary; next host start enables it again
./deploy/ubuntu/tailscale.sh start
./deploy/ubuntu/tailscale.sh disable  # stop and opt out; preserve device identity
./deploy/ubuntu/tailscale.sh cli ping 'CLIENT_HOSTNAME'  # replace with a hostname from status
```

To re-enable, rerun `install`, then `start`; existing authentication is retained.
To inspect detailed health, use `cli status --json`. A running tmux session is
not proof of tailnet connectivity. Logs are in `~/.local/state/tailscale/daemon.log`;
log rotation is not currently configured.

### Adopt the manually installed host

For an existing manual installation using the paths above, run
`install`, then `stop` and `start` once to replace the temporary tmux session
with the repository supervisor. This briefly interrupts private networking but
does not log out or restart Shepherd. A daemon started outside this tmux session
is left alone; stop it using its original launcher before handing supervision
to this script. Do not run two daemons against the same state directory.

Shepherd updates leave this independent service running.

## 3. Start Shepherd inside Ubuntu

Run the [shared Fleet commands](../.docs/fleet.md#service-startup-and-recovery) as `nio`.

```bash
cd /home/nio/shepherd
bun run service:run
bun run service:status
bun run service:logs
```

Repeat `bun run service:run` after rebooting and entering Ubuntu. Keep your
interactive launcher unchanged. To stop the service, run `bun run service:stop`.
For an existing restart loop, follow the [one-time migration](../.docs/fleet.md#moving-from-manual-tmux-to-the-service).

## Updating

When the pinned Codex version changes, rerun `./deploy/ubuntu/setup.sh` from the
updated checkout as `nio`, then check `codex --version`. The current default is
`0.177.1`; `CODEX_VERSION` can override it explicitly. The Discord `!deploy`
command updates Shepherd's checkout and dependencies, not the globally installed
Codex executable. Restart the host after updating its CLI so it starts a fresh
Codex app server. For Compose, rebuild and recreate the container with
`docker compose up -d --build` from the updated checkout.

After merging a PR, open **Host controls** and select the target device.
Leave the branch blank for `main`, choose **Deploy host**, and confirm the
device. Wait for reconnection and compare the running and checkout commits.
Repeat for each device. A merge alone does not update a running service.
Discord’s `!deploy` only targets the local host.

A restart, and a deploy once its validation passes, waits for running work to
finish: active turns, Claude background tasks, and pending approvals or structured
user questions. Meanwhile new turns are paused and refused with a "restarting once
running work finishes" message; reading, steering, interrupting and answering
approvals keep working, and the restart happens as soon as the work is done. To
restart sooner, interrupt the turn or answer or skip its questions. If the work has
not finished after 30 minutes, Shepherd gives up, accepts new turns again and keeps
running; the validated deploy is on disk until the next restart. A deploy may be
started while work runs, since validation does not touch running conversations.
Question records are not persisted across a host restart. See the
[question guide](../.docs/user-questions.md).

Deployment requires a clean checkout. It fetches the requested origin
branch, selects its exact commit in detached HEAD mode and installs dependencies
with `bun install --frozen-lockfile`. Supervised targets must include the
shared service scripts.

- Workers run `bun run check:server`. Hubs run `bun run check` when the UI
  entry is missing, the current commit is redeployed, or UI, shared code,
  package or lockfile inputs change. Otherwise they run `bun run check:server`.
- Supervised services validate with `bun run check:config --fleet --supervised`.
  This reads Tailscale status without starting the listener.
- All targets run `bun test --timeout 30000`. If validation fails after switching
  commits, Shepherd attempts to restore the previous checkout, dependencies
  and corresponding build. The running process retains its loaded assets.

A named branch deploys that branch on the selected device. Deploy `main`
again to return to stable. Use **Host controls** or `!deploy status` to
inspect checkout status.

Each deployment subprocess has a 30-minute timeout by default. Set
`SHEPHERD_DEPLOY_COMMAND_TIMEOUT_MS` in `envs/common.env` to a positive number
of milliseconds if this deployment needs a different limit.

### Manual recovery

Use only when the dashboard is unavailable or migrating a stopped checkout.
Finish active work first. Keep an independent shell open in the device’s
Ubuntu or Linux environment. Leave Tailscale running. Check `git status --short`
and resolve any local changes before continuing. Record `git rev-parse HEAD`
in case you need to return to the previous revision.

If the shared supervisor is running, stop it with `bun run service:stop`.
For a manual launcher, follow [the handoff instructions](../.docs/fleet.md#moving-from-manual-tmux-to-the-service).
From the stopped checkout, run the following for the hub. On a headless worker
substitute `bun run check:server` for `bun run check`. Stop on any failure.

```bash
git fetch origin refs/heads/main:refs/remotes/origin/main &&
git switch --detach origin/main &&
bun install --frozen-lockfile &&
bun run check &&
bun run fleet --check-config &&
bun run test &&
bun run service:run &&
bun run service:status
```

Check the dashboard roster and verify the running commit in **Host controls**. If startup fails,
inspect `bun run service:logs` and the local Tailscale status.

## Optional Docker files

`Dockerfile`, `compose.yaml`, and `.dockerignore` are retained for a future
deployment on a compatible Linux kernel. They are not used on this phone.

Docker Compose mounts the host's shared skills at `~/.agents/skills`; set
`SHEPHERD_SKILLS_DIR` in the Compose interpolation environment to use another
host path. It no longer expects vendored `.agents/skills` in the checkout.

Compose mounts `./envs` read-only at `/app/envs` so the common launcher chooses
which adapter files to read. It does not inject Discord configuration into the
shared environment. The image name is `shepherd:local`; source and compiled
launchers both use `server/main.ts` (binary output: `release/shepherd`). The old
`start:discord`, `dev:discord`, and `release/shepherd-discord` entrypoints are
retired. Use the shared service commands for supervised Fleet installs.


## Browser UI artifacts

`bun run check` builds the UI with Vite before validating the server, while
`bun run check:server` skips the UI. See [Updating](#updating) for build selection. The running browser listeners keep
their previous assets in memory until restart. `index.html`, its fonts, and assets are built together. `bun run build:bin` embeds UI assets;
Docker copies the same build output into the runtime image. For a manual source
startup after installation, run `bun run build` first. See the
[web UI guide](../.docs/web-ui.md) for private access and frontend development.
