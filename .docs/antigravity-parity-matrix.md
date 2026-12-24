# Antigravity parity matrix

Status as of 2026-12-05: **implemented**. The official Antigravity CLI
1.5.25 on Linux ARM64 is the live verification baseline.

A signed-out ACP session returned `Authentication required`. On the signed-in
host, direct ACP checks verified instruction updates on create, load, and
resume. A separate Shepherd conversation-service check verified registration,
model discovery, scoped MCP tool execution, one-time approval, cancellation
with a permission request pending, and restart recovery with identical stored
turn and item IDs. Live steering kept both prompt responses in the same
Shepherd turn. An isolated Web host verified provider discovery, approval,
and resume with saved history after a host restart. The model reported no
callable native delegation tools under the installed profile on create and
resume.

## Runtime and account scope

Shepherd registers `antigravity` at startup and launches the official
`agy acp` over stdio when opening an Antigravity conversation. The adapter
negotiates ACP v1 and uses the existing
provider boundary for thread ownership, history, events, and approvals.
[Google's ACP guide](https://antigravity.google/docs/cli/acp) ·
[Shepherd provider adapters](provider-abstraction.md)

Google's consumer terms explicitly permit third-party ACP clients for the
unmodified runtime. Google prohibits using Antigravity OAuth credentials
outside that runtime, using it as a raw inference proxy, and pooling personal
entitlements. Enable a personal account only on a single-operator Shepherd
instance. Any client that can reach the Web API has operator access, and
Discord accepts messages from users who can reach the bot. Restrict Web access
at the network boundary and keep Discord access exclusive to the account
holder or disable Discord on that instance. For shared use, validate the
organization's approved authentication and access model under its applicable
terms. [Google Antigravity Terms, §6](https://antigravity.google/terms) ·
[ACP authentication options](https://antigravity.google/docs/ide/extensions/acp#authentication) ·
[Shepherd Web access model](web-api.md#private-access-and-trust)

The operator installs the official CLI and signs in as the OS user that runs
it, using interactive `agy` or `agy acp --login`. Antigravity owns the sign-in
and cached credentials. The adapter uses `~/.local/bin/agy` by default,
with an absolute path override through `AGY_EXECUTABLE`. The process inherits
a limited runtime environment. Sign-in and quota failures surface as provider
errors.
[Google's ACP guide](https://antigravity.google/docs/cli/acp)

## Capability matrix

**Implemented** means the adapter exposes the capability through the existing
provider contract. **Deferred** means the control is unavailable in this release.

| Capability | Google or ACP behavior | Shepherd status |
| --- | --- | --- |
| Create a conversation | ACP `session/new` accepts a working directory and returns a native session ID. [ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup) | **Implemented.** Launch the session with the resolved workspace and scope its native ID to the provider. |
| Text, images, streaming | Google documents images and live updates. ACP streams prompt updates and returns a stop reason. [Google ACP features](https://antigravity.google/docs/ide/extensions/acp) · [ACP prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn) | **Implemented.** Stream normalized messages, reasoning, and activity. Accept inline supported images when the CLI advertises image input. |
| Follow-ups and interruption | Google documents steering by prompting during a turn. ACP defines `session/cancel` and cancellation of pending permission requests. [Google ACP features](https://antigravity.google/docs/ide/extensions/acp) · [ACP cancellation](https://agentclientprotocol.com/protocol/v1/prompt-turn#cancellation) | **Implemented.** ACP processes initial and follow-up prompts within one Shepherd turn. Resolve a pending permission request before sending a follow-up. Interrupting expires pending approvals. |
| Tool details and approvals | Google documents tool updates and Allow/Deny prompts. Existing Antigravity rules can decide an action before an ACP prompt is issued. [Google ACP permissions](https://antigravity.google/docs/ide/extensions/acp#permissions) · [ACP tool calls](https://agentclientprotocol.com/protocol/v1/tool-calls) | **Implemented.** Translate native decisions and activity to shared events and approval controls. Native permission rules apply. |
| Shepherd tools over MCP | ACP sessions accept client-supplied MCP servers. Google documents process isolation for client-configured HTTP MCP servers. [ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup) · [Google ACP flags](https://antigravity.google/docs/ide/extensions/acp#flags) | **Implemented.** Expose registered Shepherd tools through a loopback MCP endpoint scoped to one session. Calls require an active Shepherd turn. |
| Agent delegation | Antigravity can start native subagents with `invoke_subagent`. Google documents custom agents that can omit default built-in tools. [Google custom subagents](https://antigravity.google/docs/subagents?tab=cli) · [Antigravity CLI changelog](https://antigravity.google/docs/changelog?tab=cli) | **Implemented.** Use the restricted `shepherd` agent and reject native slash commands. Registered Shepherd tools provide Swarm delegation. |
| Resume and stored history | Google documents listing, loading, resuming, and closing sessions. ACP `session/load` replays history when advertised. `session/resume` restores context without replay. [Google ACP sessions](https://antigravity.google/docs/ide/extensions/acp#sessions) · [ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup) | **Implemented.** Resume native sessions and serve durable normalized history for Shepherd-created conversations. |
| Model and effort controls | Google documents session options for model and thinking level. Google restricts third-party models to specified clients. [Google ACP model options](https://antigravity.google/docs/ide/extensions/acp#models-and-thinking-level) | **Implemented.** New conversations default to `gemini-4-neon` with `medium` effort (`AGY_MODEL` and `AGY_EFFORT` override them) when offered by the session. Refresh thinking options after changing model and report applied settings. |
| Host-supplied instructions | Google documents `_meta.antigravity.systemPrompt.append` for its ACP server. CLI 1.5.25 applied distinct instructions on create, load, and resume in the direct probe. [Antigravity changelog](https://antigravity.google/docs/changelog) | **Implemented.** Append Shepherd role instructions on create and resume using the negotiated ACP extension. |
| Execution policy | Google documents `--dangerously-skip-permissions`, native permission rules, and an optional terminal sandbox. [Google ACP flags](https://antigravity.google/docs/ide/extensions/acp#flags) · [Antigravity permissions](https://antigravity.google/docs/cli-permissions) | **Implemented with limits.** `bypass` launches `agy acp --dangerously-skip-permissions`; `provider_default` leaves native permissions in effect. Shepherd refuses stricter policies. |
| Structured questions | Google documents ACP elicitation forms and a chat fallback. [Google ACP features](https://antigravity.google/docs/ide/extensions/acp) | **Deferred.** Verify the elicitation payload and answer lifecycle before enabling dedicated forms. |
| Fork, rename, archive, and unarchive | ACP advertises `session/fork` returning a new native session ID; Shepherd owns local Antigravity conversation metadata and turn storage. [ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup) | **Implemented.** `forkThread` forks via ACP `session/fork` and copies stored turns; `setThreadName`, `archiveThread`, and `unarchiveThread` update local metadata and emit live updates. |
| Skill discovery (read-only) | ACP emits `available_commands_update` with discovered skills and descriptions on session start. | **Implemented (read-only).** `listSkills` returns the skills advertised by the active ACP session. Toggling individual skills (`skillConfig`) remains deferred. |
| Revert, compaction, skill toggling, workspace changes | Google documents session lifecycle and native customization. ACP sets the working directory during setup. [Google ACP sessions](https://antigravity.google/docs/ide/extensions/acp#sessions) · [Google Antigravity FAQ](https://antigravity.google/docs/faq) | **Deferred.** Create each thread in its intended workspace. Defer moving an existing thread, compaction, revert, skill toggling, and importing sessions created in other clients. |
| Account allowance and context usage | ACP emits `usage_update` context fill and `session/prompt` token breakdowns; `agy usage --json` reports subscription quota windows. [ACP prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn) | **Implemented.** Stream and persist per-conversation context/token usage (`thread.tokenUsage.updated`) and report global quota windows through `agy usage --json`. Banked resets remain unsupported. |

## Implementation constraints

- **Thread catalog and history.** The adapter stores a local catalog and
  normalized turns under `SHEPHERD_PROVIDER_STATE_DIR/antigravity` (defaults
  under `~/.shepherd/providers`). The direct ACP probe replayed messages
  without native message IDs. Shepherd assigns stable turn and item IDs as
  it receives updates, and uses ACP resume to continue the native session.
  Direct ACP resume also worked for an empty session that the native list
  did not return.
  Preserve both stores to move a conversation between hosts.
  [Provider registration and identity](../server/runtime/provider_registration.ts) ·
  [ACP session setup](https://agentclientprotocol.com/protocol/v1/session-setup)
- **Capabilities.** Model discovery runs at the provider level through cached
  `agy models` output (authoritative catalog with per-model effort levels).
  The adapter validates image input and choices against the current ACP
  session. Context usage comes from ACP `usage_update` and `session/prompt`
  results, and account quota windows come from `agy usage --json`.
  [ACP session options](https://agentclientprotocol.com/protocol/v1/session-config-options)
- **Shepherd Swarm.** The adapter installs its restricted `shepherd` agent at
  `~/.gemini/config/agents/shepherd.md` on first use if needed. It verifies
  this profile and refuses workspace definitions that shadow it. It launches
  with default customizations disabled, omits native delegation tools, and
  rejects slash commands at the input boundary. Swarm and thread-watch
  features use the Shepherd tools registered by the host.
  [Google ACP flags](https://antigravity.google/docs/ide/extensions/acp#flags) ·
  [Shepherd Swarm tools](web-teams.md) · [Thread watches](thread-watch.md)
- **Git contributions.** A completed assignment may leave its changes in the
  local workspace. Provider instructions and completion checks must omit any
  requirement to stage changes, commit, push, or open a pull request. Perform
  those actions when the user requests them. Keep agent attribution and
  co-author trailers out of commit messages and pull requests. The local
  Antigravity setup symlinks `~/.gemini/config/rules/git-contributions.md` from
  `deploy/rules/antigravity/git-contributions.md` via `deploy/bootstrap.sh`.
  Shepherd's existing Swarm workspace isolation uses an owner/repo project.
  [Google's rules guide](https://antigravity.google/docs/rules/) ·
  [Shepherd Swarm workspaces](web-teams.md)
- **Permissions and process exit.** `SHEPHERD_POLICY=bypass` launches
  `agy acp` with `--dangerously-skip-permissions` to auto-approve tool calls.
  `SHEPHERD_POLICY=provider_default` omits that flag so Antigravity's native
  permissions apply. Neither mode makes sandbox, network, or mandatory review
  guarantees. Cancellation expires native permission requests. A subprocess
  exit fails the turn and the next submission reconnects without replaying
  the failed request. [Google ACP permissions](https://antigravity.google/docs/ide/extensions/acp#permissions) ·
  [ACP cancellation](https://agentclientprotocol.com/protocol/v1/prompt-turn#cancellation)

## Verification limits

The adapter's automated tests use a controlled ACP subprocess for failure,
settings, permissions, and restart cases. Antigravity's autonomous background
wake-ups, app-specific native workflows, and sessions created outside Shepherd
are outside this release's coverage. Verify Discord permissions before
exposing a provider backed by a personal login.

See the [surface parity matrix](surface-parity-matrix.md) for user-facing
coverage and the [provider interface](../server/ports/provider_session.ts) for
the required history and execution methods.
