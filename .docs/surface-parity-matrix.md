# Surface parity matrix

Full surface review: 2026-09-20 against `35cd417` (PR #70). Account usage/reset
coverage reviewed 2026-10-04 against `c49d4a3` plus the implementation in this
change, using Codex CLI `0.160.0`.
User-question coverage reviewed 2026-10-09 against `7e30d66`
([PR #88](https://github.com/triloy8/shepherd/pull/88)), using Codex CLI `0.160.1`.
Documentation audit: 2026-10-31 against `0475c5e`; generated schemas were not
available in this checkout.
Fleet and Restore reviewed 2026-12-17 against `899f7fa`.
Registered surfaces are **Discord** and **web**. Web includes
[teams and worker inspection](web-teams.md).
This is an inventory of implemented user-facing behavior,
not a roadmap requiring identical interfaces. Provider capabilities that neither
surface exposes are not automatically parity work.

**Yes** = implemented by Shepherd; **Partial** = implemented with the stated
restriction; **No** = no Shepherd surface control; **N/A** = transport-specific;
**Client** = provided by the surrounding Discord client, not Shepherd code.
Web means the built-in UI unless a cell explicitly says API-only. A shared core
method or generated schema alone does not count as UI support.

## Provider scope

Provider coverage reviewed 2026-10-10 against `f3ae071` on
`feat/multiple-agent-providers`; the rows were rechecked against the code on
2026-10-31 at `0475c5e` on `main`. The detailed native
inventories are the [Codex parity matrix](codex-parity-matrix.md) and
[Claude parity matrix](claude-parity-matrix.md). The surface rows below describe
available workflows; provider capabilities can restrict an individual conversation.
They must not be read as a promise that every row is available with Claude.
The [Antigravity parity matrix](antigravity-parity-matrix.md) details the
provider's ACP coverage and verification limits.

| Feature | Codex | Claude | Antigravity | Surface consequence |
| --- | --- | --- | --- | --- |
| Create with an explicit provider | Default unless `SHEPHERD_DEFAULT_PROVIDER` names another agent | Web, Discord and API choice | Yes | Web Agent picker and Discord `!newthread [provider]`; both use the configured default agent when none is named |
| Resume/fork with saved provider | Yes | Yes | Resume only | Identity is preserved; no in-place provider switch |
| Text/images, follow-ups, interruption | Yes | Yes, with adapter input/queue limits | Yes | Shared controls; see each provider inventory for limits |
| Tool approvals | Yes | Yes, native permission mapping differs | Yes | Shared decision cards; not identical sandbox/policy semantics |
| Tool call detail | Command text, file summaries, tool names; no output | Tool name and input detail while running; shared activity detail in history | Yes | The web UI retains its main timeline; providers supply shared activity records |
| Structured questions | Yes | Yes | Deferred | Web supports multiple selections; Discord redirects any question set with a multiple-selection or secret question, or more than five questions, to web |
| Stored history and metadata actions | Yes | Yes, from each provider's own sessions | History for Shepherd-created sessions | Shared navigation, rename, archive, restore, and detach |
| Model and effort controls | Yes | Yes, model-dependent | Yes, for loaded conversations | Discovery follows the conversation provider, or the default agent when there is no conversation |
| Manual compaction | Yes | No | Deferred | Disabled in the web context dialog for Claude and hidden in Discord `!help`; unsupported calls rejected |
| Turn-based conversation revert | Yes | No | Deferred | Hidden for Claude in web; unsupported calls rejected |
| Skill discovery and toggles | Yes | No | Deferred | Hidden for Claude in web and Discord `!help`; native Claude skill loading is separate |
| Execution policy selection | Host configuration (`SHEPHERD_POLICY`) | Host configuration (`SHEPHERD_POLICY`) | Native permissions, stricter host policies refused | With an explicit host policy, each conversation uses its agent's least restrictive profile within it; an agent with no such profile is refused. The default `provider_default` leaves each agent's own configured defaults. Policy never loosens |
| Sidebar account usage and resets | Codex account and resets | Claude account allowances | Deferred | Main dialog styling with a neutral provider selector and account allowances; resets appear only when supported |
| Context-window percentage | When reported | Yes, from the SDK model context window | Deferred | Shown beside the web composer when usage is reported. The context dialog shows the underlying token counts |

Account-limit reporting uses host accounts. It does not assign a separate
allowance to each conversation, and context tokens do not determine subscription
quota. Discord `!limits [provider]` reads the named agent's account, otherwise the
channel conversation's agent, otherwise the default agent.

## Conversation and workspace management

| Feature | Discord | Web | Scope / distinction |
| --- | --- | --- | --- |
| Create conversation | Yes — `!newthread`; ordinary input can ensure a thread | Yes — New conversation | Shared conversation core |
| Select project/repository/local workspace | Yes — `!repo <owner/repo>`, `~`, `~/path` | Yes — project dialog for new conversations | Shared project resolution |
| Read selected project | Yes — `!repo`, `!status` | Yes — Conversation details | Presentation differs |
| Change binding for future conversations | Yes — `!repo` | Partial — choose when creating a conversation | Discord change does not move the current session's cwd |
| List stored conversations | Yes — `!threads` | Yes — sidebar | Most recently updated first; paged in both |
| List archived conversations | Yes — `!threads archived` | Yes — Archived filter | Separate from active/stored view |
| List host-loaded conversations | Yes — `!threads loaded` | No | Web attachment dots are not a host-loaded list |
| Switch/resume stored conversation | Yes — `!thread <id>` | Yes — select conversation; saved workspace resumes directly | Normal workflow covered in both |
| Paste an arbitrary conversation ID | Yes — `!thread <id>` | No UI; API accepts `threadId` on create | Optional navigation difference |
| Read current conversation ID | Yes — `!thread`, `!status` | Yes — Conversation details | Shared thread ID |
| Inspect ID/name/update time/preview together | Yes — `!threadread [id]` | Partial — ID/name in details; previews in navigation | No combined update-time/preview metadata panel |
| Rename | Yes — `!threadname <name>` | Yes — conversation actions | Current conversation |
| Fork | Yes — `!fork [id]` | Yes — conversation actions | Web forks selected conversation; Discord can target an ID |
| Archive | Yes — `!archive [id]` | Yes — conversation actions | Web acts on selected conversation |
| Restore archive | Yes — `!unarchive <id>` | Yes — Restore in archived list | Shared core action |
| Detach without interrupting work | Yes — `!detach` | Yes — conversation menu | Detach is not deletion or stop |
| Compact context | Yes — `!compact [id]` | Yes — conversation menu and context dialog | Web selected conversation; active work/approvals constrain actions |
| Revert conversation from a selected turn | No — `!rollback` returns a retirement notice | Yes — Revert from here beside Copy under user messages | Uses `thread/revert` with `beforeTurnId`; removes selected turn and later history; local files unchanged; confirmation and active-work/approval guards |
| Conversation search | No Shepherd command | No | Discord channel search is a client feature, not stored-thread search |

Sources: [Discord commands](../server/adapters/discord/commands.ts),
[web app](../ui/src/App.tsx), [conversation actions](../ui/src/components/ConversationActions.tsx),
[web routes](../server/adapters/shared/browser_api.ts), [shared controls](../server/core/surface/control_actions_service.ts).

## Input, routing and approvals

| Feature | Discord | Web | Scope / distinction |
| --- | --- | --- | --- |
| Send text | Yes — channel/DM message | Yes — composer | Shared ingress |
| Send follow-up during a turn | Yes | Yes — Send follow-up | Steers active work; not a separate UI queue |
| Interrupt active turn | Yes — `!interrupt` | Yes — composer Interrupt response button when the draft is empty | Shared interruption action |
| Open/mention-only listening | Yes — `!listen [open\|mentions]` | N/A | Web submission is explicit |
| Pause and resume conversation ingress | Yes — `!pause`, `!resume` | N/A | Discord control commands remain available while paused |
| Direct-message routing | Yes — open unless paused | N/A | Discord transport behavior |
| Command help | Yes — `!help` | N/A — labeled controls | No web command interpreter |
| Current surface status | Yes — `!status` | Partial — status dot/details, settings, sidebar host controls | No single equivalent status report |
| Command/file-change approval decisions | Yes — approval buttons | Yes — approval cards | Both use shared allowed choices |
| Approval request details | Yes — rendered approval request | Yes — expandable request details | Presentation differs |
| Structured Codex questions (`requestUserInput`) | Partial — Submit answers opens a text modal for up to five nonsecret questions | Yes — choice cards, permitted custom text, multiple questions, masked secret fields | Shared validation and exact question-ID answer map; Discord requires exact option labels; no automatic selection or submission |
| Blocking/nonblocking question requests | Yes — request stays pending until answered/skipped or withdrawn | Yes — Waiting for your answer for blocking requests; nonblocking requests allow continued work | Provider `isBlocking` determines whether agent work waits; ordinary assistant prose does not create a form |
| Explicitly skip questions | Yes — Skip questions | Yes — Skip questions | Sends an empty answer map, never the recommended option |
| Restore pending questions after browser reconnect/reload | N/A — existing card remains, stale submissions rejected | Yes — pending requests refetched | Unsubmitted answer drafts are not persisted; interrupted/completed turns, session shutdown, and provider resolution expire requests |
| Arbitrary questionnaire/form answers outside Codex user input | No general form renderer | No general form renderer | MCP form/URL elicitation remains unsupported |
| Image-only prompts | Yes | Yes | Text is optional when images are present |
| Text plus images | Yes — attachments | Yes — attachments | PNG, JPEG, GIF, WebP |
| Image attachment picker | Client | Yes | Web also supports paste/drop |
| Paste/drop images | Client | Yes | Web validates before sending |
| Image size/count limits | Yes — 10 MiB per image | Yes — four images, 5 MiB each, 10 MiB total | These are Shepherd limits; Discord transport limits also apply |
| Audio/voice input | No — explicit unsupported-audio response | No | No transcription workflow |
| General non-image file input | No dedicated ingestion workflow | No | Do not infer support from a client's file picker |
| Drafts while switching conversations | Client | Yes — text/images in page memory | Web keys drafts by thread |
| Draft persistence across page reload | Client | No | Web remembers selection, not draft content |
| Failed-send draft retention | Client | Yes | Web warns to check outcome before retrying |

Sources: [Discord ingress](../server/adapters/discord/message_ingress.ts),
[Discord interactions](../server/adapters/discord/interactions.ts),
[web composer](../ui/src/components/Composer.tsx), [web approvals](../ui/src/components/Approvals.tsx),
[question forms](../ui/src/components/UserQuestions.tsx), [question guide](user-questions.md),
[Discord image input](../server/adapters/discord/image_input.ts),
[web image limits](../shared/protocol/image_input.ts).

## Responses, activity and history

| Feature | Discord | Web | Scope / distinction |
| --- | --- | --- | --- |
| Live response delivery | Yes — edited/chunked messages | Yes — streamed transcript | Transport-specific delivery |
| Interim versus final answer | Yes — progress/final presentation | Yes — grouped assistant turns | Interim text is user-facing progress, not raw internal reasoning |
| Collapse completed progress | Partial — Discord progress presentation | Yes — completed progress disclosure | Failed activity remains visible in web |
| Command execution activity | Yes — progress lines | Yes — expandable activity | Summary, not a terminal emulator |
| File-change activity | Yes — progress lines | Yes — expandable activity | No dedicated interactive diff viewer |
| Tool activity (application, MCP, built-in) | Yes — progress lines | Yes — expandable activity | Titles written by surfaces from shared activity fields |
| Web-search activity | Yes | Yes | Shared activity mapping |
| Agent delegation activity | Yes | Yes | Summaries, not an agent management UI |
| Subagent work inside a delegation | History only — items labeled `Subagent ·` | Yes — nested inside the delegation step | Live Discord progress lines show only the conversation's own steps |
| Image-view/generation activity | Yes | Yes | Separate from actual generated image delivery |
| Wait/sleep activity | Yes | Yes | Shared activity mapping |
| Per-item completed activity state | Partial — live lines emphasize started/failed | Yes — Running/Done/Failed/Stopped labels | Not identical lifecycle presentation |
| Turn failure/context-limit feedback | Yes | Yes | Shared events with surface-specific rendering |
| Markdown response rendering | Yes — Discord normalization/rendering | Yes — GFM tables, syntax highlighting, math, and Mermaid diagrams | Markdown dialects differ; web also renders Markdown in draft previews |
| Mermaid diagrams | Source code blocks | Rendered diagrams with source toggle and copy | Invalid or oversized diagrams fall back to source; diagram links are disabled |
| Copy assistant response button | Client | Yes | Web copies response text |
| Dedicated per-code-block copy | Client | Yes | Web copies the original source, including Mermaid diagram source |
| Generated image display | Yes — attachment delivery | Yes — scoped image viewer | Shared artifact handling; different delivery |
| Viewed image display (including screenshots) | Activity only | Yes — scoped image viewer, live and from history | Requires a completed provider `imageView` item with a readable local file |
| Input image previews in transcript | Client for original attachment | Yes — bounded valid inline images | Unavailable images get a placeholder |
| Per-conversation transcript | Partial — channel messages may span several conversations | Yes | Native web history workflow |
| Read earlier stored turns | Yes — `!history [thread-id]` | Yes — Load earlier messages | Same need, different presentation |
| Raw turn-item inspection | Yes — `!history items <turn-id> [thread-id]` | No | Web inspector intentionally removed in PR #70 |
| History page navigation | Yes — history controls | Yes — prepend older transcript pages | No separate web history panel |
| Research signal notice | Yes — research state-change card | Partial — signal refreshes state and the wake prompt is attributed to Webhook | No dedicated web signal notice card |
| Thread watch notice (experimental) | Yes — delegated agent card with group state counts | Partial — signal refreshes state and the wake prompt is attributed to Watched thread update | No dedicated web card; see [thread watches](thread-watch.md) |
| Background conversation working/unread badges | Client notifications; no Shepherd overview | No | Web attachment dot means attached, not working/unread |
| Jump-to-latest control | Client | No | Web follows output while near the bottom |
| Persist reading position per conversation | Client | No explicit web persistence | The timeline keeps the reader's place while it changes, but saves no position |

Sources: [Discord event presentation](../server/adapters/discord/thread_event_handler.ts),
[Codex activity mapping](../server/providers/codex/history_presentation.ts), [web timeline](../ui/src/components/Timeline.tsx),
[web messages](../ui/src/components/Message.tsx), [web images](../ui/src/components/ImageArtifact.tsx),
[Discord signal notices](../server/adapters/discord/signal_notice.ts),
[web conversation controller](../ui/src/use-conversation.ts).

## Models, usage and skills

| Feature | Discord | Web | Scope / distinction |
| --- | --- | --- | --- |
| List available models | Yes — `!models` | Yes — settings model picker; account catalog API | Paged discovery; usage titles resolve model names without a selected conversation |
| Read current/pending model | Yes — `!model` | Yes — settings | Pending choice applies to a new turn |
| Set model | Yes — `!model set <id>` | Yes — settings | Shared model validation |
| Read/set reasoning effort | Yes — `!effort [set <level>\|default\|clear]` | Yes — settings | Includes default/reset and supported choices |
| Context/token usage | Yes — `!context` | Yes — composer context control/dialog | Available telemetry; not always present before a turn |
| Account rate limits/workspace credits | Partial — `!limits` | Yes — sidebar Usage & limits | Host accounts, independent of conversation allowance. Discord `!limits [provider]` lists the chosen account's reported windows, reset times and extra usage; web has a provider selector with the same data. Workspace credit balances and banked resets remain Codex-only |
| Banked reset count/details/expiration | No | Yes — sidebar Usage & limits | Available count is authoritative; detail rows may be unavailable or capped; non-expiring resets are labeled |
| Use a banked reset | No | Yes — Use this reset per credit; Use next available reset for count-only/capped details | Shared consume RPC; explicit outcome feedback and limits refresh. Unknown outcomes retain the request key and selected credit ID for retries, including across page reload in the same tab |
| List discovered skills | Yes — `!skills` | Yes — Skills dialog from the conversation menu | Workspace-scoped discovery |
| Reload skill discovery | Yes — `!skills reload` | Yes — Reload skills | Not an installer |
| Enable/disable skill | Yes — `!skill enable/disable <name-or-path>` | Yes — per-skill control | Shared configuration; may affect other conversations |
| Filter discovered skills | No dedicated filter command | Yes — name/description/path/scope filter | Web presentation convenience |
| Install/edit skills through a dedicated control | No | No | An agent can work on files; that is not a surface installer |

Sources: [Discord commands](../server/adapters/discord/commands.ts),
[web settings](../ui/src/components/ConversationSettings.tsx),
[web usage](../ui/src/components/Usage.tsx), [web skills](../ui/src/components/ConversationSkills.tsx).

## Host lifecycle, access and recovery

| Feature | Discord | Web | Scope / distinction |
| --- | --- | --- | --- |
| Run alone or alongside the other surface | Yes | Yes | `SHEPHERD_SURFACES`; shared runtime, not two hosts |
| Browse conversations across [Fleet devices](fleet.md) | Local only | Combined Active and Archived lists | New chats choose a device. Existing chats stay on their owner. |
| Target another device for restart or deployment | Local only | Host controls device selector | Remote actions require a supervised worker |
| Restart host | Yes — `!restart` | Yes — Host controls | Host-wide; shared active-work/approval guards |
| Deploy stable main | Yes — `!deploy` | Yes — Deploy with blank/main branch | Shared validation and restart workflow |
| Deploy named branch | Yes — `!deploy branch <name>` | Yes — Deployment branch field | Same host-wide operation |
| Inspect checkout deployment status | Yes — `!deploy status` | Yes — Host controls | Commit, locally known remote refs, deployment state |
| Distinguish running and checkout commits | No dedicated pair in command output | Yes — both displayed | Checkout may differ from running process |
| Deployment progress/failure report | Yes — lifecycle cards | Yes — polled operation status | Validation failure retains/restores prior checkout through shared service |
| Explicit host-action confirmation UI | No — command submits action | Yes — confirmation step | Interaction difference, not different lifecycle authority |
| Reconnect transport after disruption | Yes — Discord client reconnect | Yes — SSE reconnect and snapshot refresh | Does not promise durable delivery of every intermediate event |
| Replay/deduplicate browser events | N/A | Yes — bounded SSE replay and snapshot fallback | Replay buffer is in-memory |
| Reconcile pending approvals after browser reconnect | N/A | Yes | Shared pending approval/question state; host restart is different |
| Recover after surface-initiated host restart | Partial — recovery instructions | Partial — pending operation in session storage, resume when possible | Neither guarantees full host reboot recovery |
| Resume after unrelated host restart | Partial — restore channel binding | Partial — manually resume stored conversation when needed | Ephemeral bindings/handles are not durable sessions |
| Durable host operation journal | No | No | Web operation tracking is bounded and in-memory |
| Access boundary | Discord access/channel permissions | Private network plus Host/Origin checks | Fleet also verifies remote device membership and ownership |
| Surface health reporting at startup | Yes | Yes | Shared host lifecycle/logging |
| Full host reboot validation | Not established by this review | Not established by this review | Previously deferred; code/fixture checks are not reboot evidence |

Sources: [surface launch](surface-launch.md), [web API contract](web-api.md),
[Discord lifecycle commands](../server/adapters/discord/commands.ts),
[web host controls](../ui/src/components/HostControls.tsx),
[web host operation service](../server/adapters/shared/browser_host_controls.ts),
[web conversation recovery](../ui/src/use-conversation.ts).

Revert support reviewed 2026-09-30 against Codex 0.159.2 in [PR #75](https://github.com/triloy8/shepherd/pull/75), based on
`7e18d1d`: web uses `thread/revert`; Discord rollback is retired. See the
[Codex matrix](codex-parity-matrix.md).

Layout navigation reviewed 2026-10-01 in [PR #76](https://github.com/triloy8/shepherd/pull/76),
based on `d83232b`: compact header, floating composer, and sidebar host controls.

## Interpretation and maintenance

Core everyday workflows are covered on both surfaces. Differences such as channel
listening modes, explicit thread IDs, and the web conversation sidebar reflect the
surfaces' interaction models. A No/Partial cell is an inventory result, not an
approved backlog item. This document does not prescribe resume-by-ID, a loaded-thread
panel, or a replacement history inspector as next work.

Keep this matrix symmetric: add a row when either surface gains a user-visible
feature, update both cells, and describe meaningful limits. Update the review date
and source commit. Distinguish built-in controls from API-only support, shared core
capabilities, and Discord-client behavior. Keep detailed API/setup instructions in
the linked references. The separate [Codex parity matrix](codex-parity-matrix.md)
tracks the Codex provider protocol; the [Claude parity matrix](claude-parity-matrix.md)
tracks the Claude adapter. Neither is a surface feature inventory.
