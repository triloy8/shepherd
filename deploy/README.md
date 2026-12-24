# Shepherd Linux & Chroot Fleet Deployment

Shepherd runs natively on Linux (including rooted Android Ubuntu chroots) and is supervised by `tmux` over a private Tailscale mesh.

## How It Works

Everything in `deploy/` is built around a simple two-part flow over your private Tailscale network (no SSH, no extra passwords):

- **`shepherd-host` (your hub)** runs a lightweight Bun provisioning server (`bun run deploy:hub`) whenever you want to onboard or sync a device.
- **Any new Linux or chrooted Linux device** joins your Tailscale network with an **untagged** personal auth key, fetches `bootstrap.sh` from your hub, and automatically installs dependencies, pulls predefined envs and skills/symlinks, and starts the `tmux` supervisor.

### Security Model

- **No SSH is ever enabled** (`--ssh` is never passed).
- **Nothing is exposed to the public internet:**
  - On standard Linux, `deploy/hub/server.ts` binds **only** to `shepherd-host`'s Tailscale IP (`100.x.y.z:8789`).
  - On **chrooted Linux** (userspace Tailscale where `100.x.y.z` is not a kernel interface), it automatically falls back to `127.0.0.1:8789` and prints the private `./deploy/tailscale.sh cli serve --bg --https=8789 http://127.0.0.1:8789` command.
- **Tailscale identity is the authentication:** Every request checks the caller's IP (or Tailscale Serve's `x-forwarded-for` header on loopback) against your local Tailscale network map. Only devices owned by **your personal Tailscale user ID** receive `200`; everything else receives `403 Forbidden`.
- **Strict allowlist:** The hub only ever serves `envs/common.env`, `~/.agents/skills/github/local.env`, `~/.codex/auth.json`, and `~/.config/gh/hosts.yml` (never SSH keys or `~/.local/state/tailscale`). Set `SHEPHERD_PROVISION_SYNC_AUTH=false` to skip syncing auth files altogether.

## Layout

- `deploy/hub/server.ts` — Provisioning hub (`bun run deploy:hub`) that binds strictly to your hub's Tailscale IP and serves `bootstrap.sh`, predefined `envs/common.env`, and optional synced auth/skills configuration to devices owned by your personal Tailscale account.
- `deploy/bootstrap.sh` — Single-command installer for any new Linux or chrooted Linux device.
- `deploy/rules/` — Git-tracked provider rules symlinked by `bootstrap.sh` (`antigravity/*.md` → `~/.gemini/config/rules/`, `codex/AGENTS.md` → `~/.codex/AGENTS.md`).
- `deploy/tailscale.sh` — Zero-root userspace Tailscale supervisor in `tmux` (for chrooted Linux without systemd/TUN). Never enables `--ssh`.
- `deploy/service/` — Detached `tmux` supervisor (`bun run service:run | stop | status | logs`) used by both the hub and fleet workers.

---

## 1. Onboard a New Linux / Chroot Device (One Command)

### Step A — Start the provisioning hub on `shepherd-host`

```bash
cd ~/shepherd
bun run deploy:hub
```

The server binds **only** to `shepherd-host`'s Tailscale IP (default port `8789`, configurable via `SHEPHERD_PROVISION_PORT`) and verifies every caller against your personal Tailscale user ID. On chrooted Linux in userspace Tailscale mode (where no kernel Tailscale interface exists), it automatically binds `127.0.0.1:8789` and prints the private `./deploy/tailscale.sh cli serve --bg --https=8789 http://127.0.0.1:8789` command. Nothing is exposed to the public internet, and SSH is never enabled.

### Step B — Join Tailscale on the new device (no SSH)

Generate an **untagged** Tailscale auth key in the Tailscale Admin Console (**Settings → Keys → Generate auth key**). Leave **Tags off** so the device is owned by your personal Tailscale user ID (Shepherd Fleet ignores tagged/service identities).

- **On a standard Linux host:**
  ```bash
  curl -fsSL https://tailscale.com/install.sh | sh
  sudo tailscale up --hostname=shepherd-<name> --authkey=tskey-auth-XXXX
  ```
- **On a chrooted Linux host (no systemd/TUN):**
  ```bash
  git clone https://github.com/triloy8/shepherd.git ~/shepherd
  ~/shepherd/deploy/tailscale.sh install
  ~/shepherd/deploy/tailscale.sh login --hostname=shepherd-<name> --authkey=tskey-auth-XXXX
  ```

### Step C — Run the bootstrap script from the hub

Replace `100.x.y.z` with the Tailscale IP printed by `bun run deploy:hub`:

```bash
curl -fsSL http://100.x.y.z:8789/bootstrap.sh | bash -s -- --name <name>
```

`bootstrap.sh` automatically:
1. Installs missing base packages (`curl`, `git`, `gh`, `tmux`, `unzip`, `flock`), `bun`, and pinned `@openai/codex`.
2. Clones (or updates) `~/shepherd` and runs `bun install --frozen-lockfile`.
3. Pulls your predefined `envs/common.env` (`chmod 600`) and optional synced auth files (`.codex/auth.json`, `.config/gh/hosts.yml`) from the hub.
4. Clones `triloy8/shepherd-skills` into `~/.agents/skills`, syncs `github/local.env` (`chmod 600`), creates the `~/.claude/skills` and `~/.gemini/config/skills` symlinks, and symlinks `deploy/rules/` into `~/.gemini/config/rules/` and `~/.codex/AGENTS.md`.
5. Starts the detached `tmux` supervisor (`bun run service:run`).
6. Prints only any remaining manual subscription logins (for example `agy acp --login` if Antigravity is installed).

> [!TIP]
> For headless Claude Code subscription auth across all devices, run `claude setup-token` once on `shepherd-host` and set `CLAUDE_CODE_OAUTH_TOKEN=...` in `envs/common.env` (with `CLAUDE_AUTH_MODE=subscription`). Every bootstrapped device will inherit it automatically.

---

## 2. Standalone Bootstrap (Without the Hub)

You can also run `deploy/bootstrap.sh` directly from a local checkout:

```bash
cd ~/shepherd
./deploy/bootstrap.sh --name <name> --no-start
```

Pass `--chroot` to force `deploy/tailscale.sh` or `--system-tailscale` to force system `tailscaled` (auto-detected by default based on `/run/systemd/system`).

---

## 3. Userspace Tailscale (Chrooted Linux)

On chrooted Linux (such as a rooted Android Ubuntu chroot without systemd or TUN):

```bash
./deploy/tailscale.sh install
./deploy/tailscale.sh login --hostname=shepherd-host
./deploy/tailscale.sh status
./deploy/tailscale.sh logs
./deploy/tailscale.sh stop     # temporary; next service:run starts it again
./deploy/tailscale.sh start
./deploy/tailscale.sh disable  # stop and opt out; preserves device identity
```

State and device identity live in `~/.local/state/tailscale` (mode `700`), outside the checkout. Binaries live in `~/.local/lib/tailscale`. On the hub, configure private Tailscale Serve once:

```bash
./deploy/tailscale.sh cli serve --bg http://127.0.0.1:8788
```

---

## 4. Service Supervision & Updates

Start, inspect, or stop the detached `tmux` supervisor on any device:

```bash
cd ~/shepherd
bun run service:run
bun run service:status
bun run service:logs
bun run service:stop
```

Repeat `bun run service:run` after rebooting or re-entering a chroot. While running, Fleet **Host controls** can restart or deploy updates across the hub and workers cleanly.

For manual recovery:

```bash
cd ~/shepherd
git fetch origin main
bun run service:stop
git switch --detach FETCH_HEAD
bun install --frozen-lockfile
bun run check
bun run test
bun run service:run
bun run service:status
```

### Day-to-Day Usage

- **Stop the hub when you're done onboarding:** Press `Ctrl-C` on `bun run deploy:hub` — it does not need to stay running for Fleet to operate.
- **Re-sync `envs/common.env` after edits:** Start `bun run deploy:hub` on `shepherd-host` and re-run the same `bootstrap.sh` one-liner on any device. It is idempotent: it updates `envs/common.env`, preserves existing local skills and auth files (unless `--force-auth` is passed), and keeps your running checkout intact.
- **Headless Claude Code subscription auth:** Run `claude setup-token` once on `shepherd-host` and put `CLAUDE_CODE_OAUTH_TOKEN=...` in `envs/common.env` (with `CLAUDE_AUTH_MODE=subscription`). Every bootstrapped device inherits it automatically.
- **After a reboot or chroot restart:** Re-enter Linux and run `bun run service:run`. When chroot Tailscale is enabled (`~/.local/state/tailscale/enabled`), `manage.sh` starts `deploy/tailscale.sh` automatically.

### Hub Provisioning Options

| Environment Variable | Default | Purpose |
| --- | --- | --- |
| `SHEPHERD_PROVISION_PORT` | `8789` | Port for `bun run deploy:hub` on the Tailscale IP |
| `SHEPHERD_SKILLS_REPO` | `triloy8/shepherd-skills` | Shared skills repository cloned into `~/.agents/skills` |
| `SHEPHERD_PROVISION_SYNC_AUTH` | `true` | Set to `false` to skip syncing `~/.codex/auth.json` and `~/.config/gh/hosts.yml` |
