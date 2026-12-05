# Future Implementations

## Future 001 — Unified Discord authorization

### Status

Proposed.

### Context

Shepherd currently relies on Discord server and channel permissions for access
control. Any user who can send messages where the bot is listening can invoke
the available `!` commands. This includes conversation-scoped commands such as
`!repo`, `!thread`, and `!model`, as well as process-scoped commands such as
`!restart` and `!deploy`.

Adding authorization to only a subset of commands would create an inconsistent
and difficult-to-explain security model. Until a unified policy exists,
`!restart` and `!deploy` should follow the same access model as the other
commands.

### Proposed direction

Introduce one Discord authorization layer that runs before any command or
approval side effect. It should receive a normalized principal and action, then
return an allow or deny decision with a user-facing reason.

The policy should cover:

- every `!` command;
- approval button interactions and structured-question button/modal submissions;
- guild, channel, thread, user, and role context;
- process-wide actions such as restart and deployment;
- conversation and workspace actions such as repo selection, skill changes,
  thread mutation, and turn interruption.

### Design constraints

- Keep authorization at the Discord adapter boundary so the core remains
  surface-agnostic.
- Use one policy path for commands and interactions instead of scattered
  per-command checks.
- Deny before starting network, filesystem, Codex, or process side effects.
- Make the default and configuration precedence explicit.
- Return consistent denial messages without exposing sensitive policy details.
- Add structured audit logging for allowed and denied administrative actions.
- Test the complete action matrix, including role changes and thread channels.

### Open decisions

- Whether the primary policy is based on Discord roles, explicit user IDs,
  allowed channels, or a composition of all three.
- Whether read-only commands and mutating commands require different grants.
- Whether direct mentions that start or steer Codex turns use the same policy.
- Whether deployment and restart require an additional confirmation step.

### Completion criteria

Authorization is considered unified when all command, approval, and structured-question entry points
delegate to the same policy service, no individual command contains its own
identity allowlist, and the behavior is documented and covered by integration
tests.

## Swarm

### Retire an individual worker

Proposed. The current [web teams workflow](web-teams.md) supports closing an
entire team. Add a way to retire one worker so the manager can replace it while
the rest of the team keeps working.

- Allow retirement when the worker is idle and has no pending decisions.
- Record retirement on the existing membership. Preserve the worker's thread,
  assignment, and dispatch receipts for read-only inspection under **Past workers**.
- Stop watching the retired worker and exclude it from future assignments and
  the active roster count. A fresh worker can take its place with a different
  model in the same team.
- Verify that retirement survives reload, existing receipts still resolve to
  the right turns, and other workers continue receiving assignments and sending
  updates.

## Future 002 — Centralize provider configuration and reduce global CLI reliance

### Status

Proposed (deferred until a Claude subscription is available for live verification).

### Context

Today each provider loads its own environment variables and inherits different amounts of user-global CLI state:

- **Claude** passes `settingSources: ["user", "project", "local"]`, pulling in personal `~/.claude` settings, hooks, and `CLAUDE.md`, and reads `CLAUDE_MODEL` / `CLAUDE_EFFORT` in its own `defaults.ts`.
- **Codex** inherits `~/.codex/config.toml` unless overridden via `-c` flags, and reads `CODEX_MODEL` directly inside `session.ts`.
- **Antigravity** already isolates default customizations (`--include-default-customizations=false`), installs its managed agent profile at `~/.gemini/config/agents/shepherd.md`, and reads `AGY_MODEL` / `AGY_EFFORT` in `config.ts`.
- `createProviderServices()` eagerly constructs every registered provider at startup, so a malformed env var for an unused provider can fail startup.

### Proposed direction

- Keep CLI authentication in each provider's native login store (`~/.codex`, `~/.claude`, `~/.gemini`).
- Decouple Shepherd conversation behavior from personal global CLI configs (e.g., drop `"user"` from Claude `settingSources` or make it opt-in, and explicitly pass Shepherd-owned overrides for Codex).
- Standardize provider default model, effort, and executable loading/validation under a shared config convention so every provider behaves consistently and unused providers don't break host startup.
- Verify live across Codex, Claude, and Antigravity before shipping.
