# Web API

The web surface serves the built-in UI and a private conversation API from the
same loopback listener. It runs alone or alongside Discord using the shared core.
It supports text and image input, conversation management and history, live events,
approvals, structured agent questions, model/effort settings, usage, skills, and host restart/deployment controls.
It does not expose arbitrary Codex RPC. See the [surface parity matrix](surface-parity-matrix.md)
for implemented features and differences between surfaces.

For a multi-device dashboard, start with [Fleet setup](fleet.md). Workers connect
to this listener on the hub. Workers have
no browser listener of their own.

## Enable explicitly

For standalone web, copy `envs/web.env.example` to `envs/web.env` and configure:

```env
SHEPHERD_WEB_PORT=8788
SHEPHERD_WEB_ORIGINS=
```

Set `SHEPHERD_SURFACES=discord,web` in `envs/common.env` (or `web` without Discord).
Run `bun run build` and `bun run check:config`, then restart through the normal
deployment flow.
Configuration validation does not connect or open a listener. Disabled web
configuration is not loaded. Invalid selected configuration or a port collision
fails host startup and cleans up all initialized adapters.

The listener is always `127.0.0.1`; there is no public bind option. Origins are a
comma-separated list of exact browser origins, including scheme and any port,
with no trailing slash or path. HTTPS is required except for loopback development
origins such as `http://localhost:3000`. Wildcards are rejected. The listener’s
actual loopback origins are automatically allowed for local UI use. Standalone remote origins must be configured explicitly.
Fleet replaces that list with the hub’s HTTPS MagicDNS origin after validating
the web settings. Request Host must match a local or configured origin’s host;
forwarded headers do not override this. CORS is not authentication.

## Private access and trust

Shepherd has no browser login or API token. Local processes on the hub are
trusted. Authorized operators share navigation state and can read history,
submit work under the target device’s policy, answer approvals and use
available host controls.

- **Standalone web** relies on network access controls. Every client that can
  reach the listener can act as an operator.
- **Fleet** additionally checks remote requests against the Tailscale network
  map. The hub expects its own MagicDNS host, HTTPS forwarding and a single
  client IP supplied by private Serve. The IP must identify an eligible
  same-owner device. Direct loopback requests must omit forwarding headers.
  See [membership and recovery](fleet.md#discovery-and-access-failures).

In both modes, restrict access to trusted devices through tailnet policy.
Use private Serve directly to loopback. Never use Funnel or a public proxy.
Host and Origin checks cannot authenticate non-browser clients.

For remote access, use an already authenticated Tailscale host and client. From
the host checkout, the managed Tailscale CLI can proxy the loopback API privately:

```bash
./deploy/tailscale.sh cli serve --bg http://127.0.0.1:8788
./deploy/tailscale.sh cli serve status
```

Use the HTTPS URL printed by Serve, and allow access only to the intended tailnet
members through tailnet policy. No API token is needed. Serve may
prompt to enable HTTPS for the tailnet. This is an explicit operator step:
Shepherd startup and `!deploy` do not configure Serve. Check existing Serve
configuration before assigning its root route. Do not enable Funnel for this API.
To remove this HTTPS listener, use `./deploy/tailscale.sh cli serve
--https=443 off` after checking status and ensuring no other route depends on it.
See [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) and
[CLI syntax](https://tailscale.com/docs/reference/tailscale-cli/serve).

A standalone deployment preserves its configured surface selection.
Tailscale authentication and daemon supervision remain independent of Shepherd's
lifecycle. Origin configuration changes take effect at the next host restart.

## Fleet routes

Use the hub origin for every request. Paths in this table include `/api`.

| Request | Behavior |
| --- | --- |
| `GET /api/fleet` | Returns `hostName` and connected workers in `devices`, each with `id` and `name`. Standalone hosts return 404. |
| `GET /api/fleet/connect` | Worker WebSocket upgrade. Requires a recognized worker and rejects browser Origin headers. A duplicate connection returns 409. |
| `/api/fleet/:deviceId/…` | Forwards supported requests to the connected worker by roster ID. For example, `GET /api/fleet/:deviceId/threads` lists that worker’s chats. |

Unprefixed requests such as `GET /api/threads` stay on the hub. Worker
routes include conversations and their streams, threads, models, providers,
teams, read-only usage limits and host status. Only supervised workers accept
host actions. Battery and account reset stay local. An offline worker returns
503 without forwarding to another device. Check history before resending
a write if the response was lost.

A rejected operator gets 403. When discovery cannot verify membership,
remote requests with valid forwarding metadata receive 503 with `fleet_unavailable` and
`Retry-After: 10`. Reconnect reads and streams after recovery. Never replay
a mutation automatically.

## HTTP contract

All paths below are relative to `/api`. JSON request bodies require
`Content-Type: application/json`. Unknown body fields are rejected. Shared
TypeScript response/event types are in `shared/protocol/web.ts` and its imported
protocol files. Error responses are `{ "error": { "code": "...", "message": "..." } }`.

| Method | Path | Body or result |
| --- | --- | --- |
| GET | `/health` | `{ ok: true }`; availability, not downstream readiness |
| GET | `/models?cursor=...&limit=100` | Provider catalog; optional `provider=<registered-id>` defaults to the configured default provider. Hidden models require `includeHidden=true`; supports pagination (default limit 20). Conversation-scoped catalogs use the attached provider. |
| GET | `/providers` | Registered provider IDs, display names, `isDefault`, and capabilities |
| GET | `/limits?provider=<id>&refresh=true` | `ProviderAccountLimits` for any registered provider. Provider defaults to the configured default provider; refresh is optional. No conversation needed. |
| POST | `/limits/reset` | `{ provider, idempotencyKey, creditId? }` → `{ outcome }`; requires the provider’s reset capability (`422 unsupported_capability` otherwise). Query parameters are ignored. |
| GET | `/threads?cursor=...&limit=20&archived=false` | Stored thread summaries and pagination cursors; archived defaults to false |
| GET | `/conversations` | `{ conversations: [{ id, threadId, project, provider?, name?, activity? }] }` with optional `review`, `waiting`, `failed`, `running` or `background` activity and team counts |
| POST | `/conversations` | `{ project, provider? }` creates a thread (provider defaults to the configured default provider); `{ threadId }` resumes its saved workspace/provider; 201 with `{ id, threadId, project }` |
| GET | `/conversations/:id` | Handle summary, `hostInstanceId` matching the owning host’s `/host` instance ID, and `state` with active-turn/session state |
| DELETE | `/conversations/:id` | Detaches the handle and closes streams; `{ ok: true }` |
| GET | `/conversations/:id/schedules` | Read [wake receipts](../shared/protocol/conversation_alarms.ts) for this attached conversation. Includes all pending and unresolved wakes and the ten most recently created terminal records. |
| POST | `/conversations/:id/schedules/cancel` | `{ id }` with the alarm ID. Returns the actual receipt. Only a pending alarm can change to cancelled. Workers require the roster action below. |
| POST | `/conversations/:id/rename` | `{ name }`; rename through shared controls, `{ ok: true }` |
| POST | `/conversations/:id/archive` | `{}`; archive and detach the web handle, `{ ok: true }` |
| POST | `/conversations/:id/fork` | `{}`; 201 with a new `SurfaceConversation`; source remains attached |
| POST | `/threads/:threadId/unarchive` | `{}`; restore a stored conversation without attaching it |
| POST | `/conversations/:id/messages` | `{ text }`; returns `{ type: "submit" or "steer", threadId, turnId }` |
| POST | `/conversations/:id/interrupt` | `{ turnId? }`; `{ ok: true }` |
| GET | `/conversations/:id/turns?cursor=...&limit=20` | Full persisted turns and pagination cursors |
| GET | `/conversations/:id/settings` | `{ model, effort }`; current/pending settings and supported effort levels |
| GET | `/conversations/:id/models?cursor=...&limit=20` | Available model page with `data` and `nextCursor` |
| POST | `/conversations/:id/model` | `{ model }`; resolve model ID/name through shared controls; `{ ok: true }` |
| POST | `/conversations/:id/effort` | `{ effort }`; opaque effort string, `{ "mode": "default" }`, or `null` to clear; `{ ok: true }` |
| GET | `/conversations/:id/context` | `{ threadId, tokenUsage }`; telemetry may be null |
| GET | `/conversations/:id/approvals` | `{ approvals: [...] }` with choices/status and optional `userInput` question request |
| POST | `/conversations/:id/approvals/:approvalId` | `{ decision, reason?, answers? }`; `{ ok: true }` |
| GET | `/conversations/:id/events` | SSE stream; optional `Last-Event-ID` |

`project` is required only for new conversations and accepts the shared project-target
syntax (`owner/repo`, `~/path`, or `~`). Resume takes `threadId` and uses the saved
absolute working directory and provider; a provider override on resume is rejected.
A project override on resume is ignored; the saved workspace always wins. Loaded
threads retain their current cwd. Cold resume validates the saved directory without
creating or cloning a replacement; missing/invalid directories return 409
`workspace_unavailable`. The resumed handle's `project` displays its restored cwd.
The selector and expired-handle recovery resume directly without a project dialog.
Fork inherits the source handle's project target internally, including restored
absolute local workspace targets.

Messages follow the same submit/steer policy as Discord: a message during an
active turn steers it. Providers that need a permission decision before steering
return `409 approval_pending`. HTTP completion acknowledges routing, not completion of
the agent's response. Use events/history to follow the result. The messages endpoint has no
idempotency key: do not blindly retry a message after losing its HTTP
response; inspect state/history first. Competing mutations on one handle return
`409 conversation_busy`.

Approval IDs are URL-encoded path components. Choices carry opaque request-scoped tokens and shared allow/deny/answer/cancel intent. Send an exact `choices[].value`
from a pending approval. Invalid choices return 400 without consuming it; missing
approvals return 404; already-decided approvals return 409. Approvals must belong
to the handle's thread.

### Structured user questions

The existing approvals routes carry Codex `item/tool/requestUserInput` requests
and Claude `AskUserQuestion` callbacks through the same shared question contract.
Records include `userInput: { threadId, turnId, itemId, isBlocking, questions }`;
each question has `id`, `header`, `question`, `isOther`, optional `multiSelect` and `isSecret`, and nullable
`options: [{ label, description }]`. Use `status === "pending"` to decide whether
the request can still be answered. Submit to the record's `approvalId` using:

```json
{
  "decision": "<value of the offered answer choice>",
  "answers": {
    "provider": ["Select per conversation (Recommended)"],
    "notes": ["Remember my last choice."]
  }
}
```

Use exact question IDs and one nonempty string per question unless `multiSelect`
is true. Missing/false `multiSelect` means a single answer; true accepts 1–100
distinct nonempty strings in the answer array. Each string is at most 16,000
characters. Custom text is accepted for free-text questions or when `isOther`
is true; otherwise use an exact option label. Missing/extra IDs, empty answers,
and disallowed choices return `400 invalid_decision` without consuming the
request. The overall 64 KiB body limit still applies. Already answered or expired
requests return `409 approval_decided`. Cross-thread/missing IDs return
`404 approval_not_found`.

To explicitly skip, send the token from the offered choice with `intent: "cancel"`. Shepherd returns an empty
answer map to Codex or denies the Claude question callback, without selecting an
option. It does not interpret ordinary
chat messages as answers to this form. Submitted answer text is not copied into
approval records or bridge events.

Requests remain pending until submitted/skipped, the turn ends, the session
stops, Codex withdraws the request with `serverRequest/resolved`, or Claude aborts
the callback. The provider's `isBlocking` flag governs whether the agent waits;
Claude questions always block. Shepherd starts no answer timer.
Refresh the approvals snapshot on reconnect and after decision/lifecycle events.
Pending question records are process-local, not a durable journal. They count as
pending decisions for the existing conversation and host lifecycle guards.

See [question workflows and screenshots](user-questions.md) for the built-in UI
and Discord limits. MCP elicitation remains a separate unsupported request type.

Before the first user message, a newly created thread has no persisted history.
Its first turns page returns 200 with empty `data` and null pagination cursors.
This applies only to Codex's explicit not-yet-materialized thread response;
missing threads, invalid cursors and other backend failures remain errors.

## Event and restart recovery

Use streaming `fetch` to supply a saved `Last-Event-ID` explicitly, or native
EventSource for its automatic reconnection. Neither needs credentials. SSE has `id`, `event` and JSON `data` fields. Events are:

- `bridge`: `WebBridgeEvent` (the shared `BridgeEvent` union with image items
  presented as web assets), including agent deltas, completion,
  errors and pending decision notifications, including `approval.expired` for
  withdrawn user questions.
- `signal`: a shared `SignalEnvelope` delivered to this surface.
- `reset`: `{ reason: "event_too_large" }` or `{ reason: "history_changed" }`; reload
  state, history and approvals, replacing cached history when it changed.

The server sends comment heartbeats every 15 seconds. Save the last processed
SSE ID and send it in `Last-Event-ID` on reconnect. IDs are opaque and scoped to
one conversation. A fresh stream replays retained events. Deduplicate bridge
messages by their event identity when combining them with an existing view.
An unknown/expired replay cursor returns `409 event_cursor_expired`: reconnect
without the cursor, refresh state/history/approvals and reconcile streamed events.
Open the stream before fetching the snapshot so intervening events can be buffered.
The stream is not a durable event log; history is the recovery source.

Browser disconnection does not interrupt agent work. Detaching a handle releases
its bindings, subscriptions and replay buffer; it does not archive, cancel or
stop the underlying provider session. Interrupt first if that is intended. A host
restart discards all handles and replay cursors. List stored threads and POST a
new handle using the desired thread ID after restart.

## Provider support

`GET /api/providers` returns capabilities for each registered agent. In addition to
questions, skills, fork, compact, revert and `accountReset`, descriptors advertise `steer`,
`interrupt`, `rename`, `archive`, `unarchive`, `workspaceChange`, `modelCatalog`,
`modelSelection`, `effortSelection`, `skillConfig`, `policyProfiles`, `inputKinds`, and
`imageDetail`. Input kinds are
`text`, `image` (URL or data URL), `image_file`, `audio`, `audio_file`, and `skill`.
Image inputs may set `detail` to `low`, `high`, or `full` (no downscaling) when
`imageDetail` is true; omit it to let the provider choose.
Thread state exposes the same session capabilities. `skills` controls discovery;
`skillConfig` controls configuration writes. A catalog can be read-only; model and effort
selection are independent of catalog support. Flags describe adapter support, while
model capabilities constrain the selected model. Missing catalog metadata remains unknown.
Unsupported operations/settings produce `422 unsupported_provider_operation` before execution.
The web create, resume and fork routes use the execution device’s `SHEPHERD_POLICY`; they do
not accept a per-request `policy` (the shared internal thread API does; see
[provider adapters](provider-abstraction.md#configuration-and-persistence)). Thread state reports `policy` as the provider profile
and its restrictions, or null when the agent uses its own defaults. Native policy spellings,
granular SDK policy objects, and the removed `approvalPolicy` and `sandbox` fields are rejected. Shared internal thread
requests use typed `effort` rather than a raw SDK configuration object. Native configuration,
model backend selectors, and native listing/database filters remain adapter-owned.

## Limits and failure handling

Request bodies are capped at 64 KiB except for the larger
[image-message envelope](#image-input); prompts are capped at 32,768 characters. There are
at most 32 concurrent requests and 32 attached/provisional handles. Each handle
supports four SSE clients and retains up to 256 events or 128 KiB, whichever is
reached first. An event larger than that buffer becomes a reset notification.
Each stream has a bounded 256 KiB application queue; slow readers are disconnected
and can reconnect. Detached underlying sessions remain owned by the host until
shutdown, so handle limits are not a total session budget.

Pagination limits are 1–100. Limit exhaustion returns 429, shutdown returns 503,
and unclassified backend failures return a sanitized 502 with details in host
logs. Oversized requests may be rejected by Bun before application routing and
therefore are not guaranteed a JSON error body. Listener quiescence can also return
an empty 503 response. Normal API responses use
`Cache-Control: no-store` except image assets, which allow private caching with
mandatory revalidation.

Shutdown quiesces ingress, closes streams/listener and lets the shared host stop
all sessions, including sessions still initializing. A web adapter never stops
the other adapters itself. Tests cover browser-origin checks, route
validation, concurrent mutations, replay/backpressure, real loopback sockets,
shared host operation and pending-session cleanup. Live Codex credentials and a
remote tailnet connection are not required by these automated tests.

## Turn activity and images

How the browser presents these items is described in [Web UI](web-ui.md#transcript-work-and-images).

History items have an application `type`: `user_message` (with `content` parts `text`,
`image`, `image_file`, `audio`, `audio_file`, `skill`, or `attachment`), `assistant_message` (with `text` and an optional
`phase` of `interim` or `final`), `plan`, `reasoning` (with `parts` and a `form`: `summary` when
the provider wrote a summary of its reasoning, `full` when it is the reasoning itself),
`activity`, `image`, or `other`.
Turn `status` is `completed`, `interrupted`, `failed`, or `in_progress`. A turn that was not a
person's message carries `trigger` (today only `background`: the agent's own background work
woke it), in history and on `turn.started`. A provider's capabilities list the triggers it
reports in `turnTriggers`; for a provider that lists none, an unmarked turn means unknown. Live, an interrupted
turn ends with `turn.completed` carrying `interrupted: true`.
Activity items carry `status` (`started`, `completed` or `failed`) and a typed `activity`.
Image items carry `webImage: { url, prompt, name, path, kind }` with a scoped asset URL and the source path as metadata.
Live turns stream the same items over SSE: `item.started` for items that take time,
`item.delta` for streamed text (`channel` is `message`, `plan`, `reasoning` or `output`; a
reasoning delta states its `form` and may name its `part`), and
`item.completed` with the canonical item. Live items are presented exactly as history presents
them, including the scoped image URL, so a reload shows what the live view showed. The browser
uses these fields for the work timeline and image previews; it does not request files by
filesystem path. Plan and reasoning deltas show as running steps until their item completes;
`output` shows the latest output of a running step. A finished command activity carries
`result: { output, exitCode }`: the last 4,096 characters of what it printed (prefixed with `…` when truncated), and its exit code when the
provider reports one.

`GET /conversations/:id/images/:assetId` serves only an artifact registered from a
provider image event or that conversation's stored history. IDs are opaque and
scoped to the attached conversation. Origin/host checks and the private network
boundary apply to images too. Responses use `Cache-Control: private, max-age=0, must-revalidate` and an ETag
(with 304 support), verified raster MIME types and nosniff. PNG, JPEG, GIF and WebP files up to 10 MiB are supported by
the shared loader used for Discord. No SVG/HTML or arbitrary file endpoint exists.
Each handle retains at most 256 image references; detach/restart discards them.
Reloading the relevant history registers images again. Unknown references return
404; missing, oversized or unsupported files return sanitized 422 errors.

## Conversation settings

`GET /api/models` lists the selected/default provider’s normal model catalog, with cursor and limit pagination. Optional `includeHidden=true` also lists models omitted from the normal picker. Hidden does not mean forbidden: explicit model-ID validation includes hidden entries so saved selections remain usable. Duplicate or invalid boolean filters return 400.

Model and effort routes delegate to the same control service as Discord. They
queue changes for the next new turn and subsequent turns; steering an active
turn does not apply them. `settings` distinguishes current and pending values.
Effort choices/default belong to the pending model when present, otherwise the
current/default model. Changing the model does not silently rewrite an existing
effort override; select a compatible effort or clear it if necessary. An effort
string selects that exact provider value, including `default`. `{ "mode": "default" }`
resolves the model's advertised default; `null` queues an explicit clear. Settings
report `pendingEffortClear` to distinguish clearing from leaving effort unchanged.
Discord uses `!effort set <level>`, `!effort default`, and `!effort clear`.

Masked answers (`isSecret: true`) use password inputs; omitting the flag uses a normal answer field. Masking does not encrypt answers or change provider storage.

Unknown models and unsupported effort return 400 with stable error codes;
unavailable model metadata returns 409. Writes share the conversation mutation
lock with sending, interrupting and detaching (409 when busy). Malformed bodies
and extra fields are rejected. Unexpected backend failures remain sanitized 502
responses. A failed usage read does not prevent unrelated settings requests.

Model/effort overrides follow existing loaded-session lifetime rules; the web
surface adds no persistence or global defaults. `accountReset` in the provider descriptor is the sole operation-support flag; account `resets` contains availability counts and credits, not a second support flag. Account limits are provider data
and may be incomplete/unavailable. They are host account allowances shared across
conversations. Codex exposes reported usage buckets and banked reset counts/details.
The [Usage & limits panel](web-ui.md#usage-and-limits) presents both providers.


Claude returns the shared `ProviderAccountLimits` DTO: provider, account plan/auth
mode, availability, source, last check time, allowance windows, extra usage status
and a safe explanatory message. Each window has a reported percentage (nullable),
reset time (nullable), status (nullable), observation time and stale flag. Extra
usage has its own observation time and stale flag. No credentials, email or native
account IDs are exposed. API accounts report subscription limits as not applicable.

The Claude reader uses an experimental native SDK control with no model prompt,
project settings, tools or MCP servers. It coalesces reads across callers, caches
for 30 seconds, limits manual refreshes to one per five seconds and times out after
ten seconds. Native conversation events also update the same account snapshot. Failed
reads retain last reported values with stale labels. Unknown percentages remain
unknown; passed reset times never imply zero usage. Data older than 120 seconds
is stale. Account or credential changes discard the previous account snapshot.
Unknown, duplicate or malformed limits query parameters return 400.

Codex reset redemption uses `account/rateLimitResetCredit/consume`. The request key must
be non-empty (maximum 100 characters); an optional non-empty credit ID (maximum
256 characters) selects a particular reset. Without an ID, Codex selects the next
available reset. Shared outcomes are `reset`, `already_redeemed`, `nothing_to_reset`, and
`no_credit`. Read `/limits` after a known result. Retry an unknown result with the
same key; never generate a new key for the same attempt. Malformed bodies
and extra fields return 400; backend failures remain sanitized 502 responses.

## Conversation management

Rename accepts a non-empty trimmed name of at most 200 characters. Archive
uses the shared archive operation, then closes the handle's streams and removes
its web navigation state. It does not delete stored history. Restore uses the
opaque stored thread ID and does not require creating a web handle first.
Encode the ID once as a URL segment, for example with `encodeURIComponent`.
The route accepts plain and provider-scoped IDs up to 256 decoded characters.
Malformed or double-encoded IDs return 400. A read-only Swarm worker returns
403 with `worker_read_only`.

Fork creates a new handle using the source handle's selected project and the
shared fork operation. It returns the new handle without detaching or changing
the source. Provisional handles are cleaned up on failure, and the normal
32-handle limit applies. The source's conversation mutation lock covers the fork.
Archive and fork return `409 conversation_active` while a turn or approval is
active; stop/resolve it first. Rename remains available during a turn. Restore
shares an existing handle's mutation lock when the thread is attached.

`archived` accepts only `true` or `false`; pagination remains independent for each
list view. There is no idempotency key for fork: after losing an HTTP response,
refresh the conversation list before retrying to avoid duplicate forks.

### Skills

The attached conversation exposes `GET /api/conversations/:id/skills` returning
`SkillsListResponse`: `{ workspacePath, skills, errors }`, where `workspacePath` is the
conversation's effective workspace, `skills` lists names, descriptions, paths, scopes and
effective enabled state, and `errors` lists skill files that could not be loaded. Workspace selection comes from the
shared conversation service, not a client-supplied directory.

Discovery is scoped to the conversation’s effective workspace; clients cannot override it with arbitrary directories. The provider port receives one `workspacePath` and an optional refresh preference, and returns `{ skills, errors }`; core adds the workspace. Codex's per-directory grouping is merged inside its adapter.

`POST /api/conversations/:id/skills-reload` with `{}` repeats discovery with
`refresh: true` and returns the same shape. `POST /api/conversations/:id/skills`
with `{ "path": "/absolute/skill/SKILL.md", "enabled": false }` uses the same shared
`skill.set-enabled` action as Discord and returns the resulting state, such as `{ "enabled": false }`.
This HTTP route takes an explicit path, as the UI sends it, to distinguish duplicate
names. Shared controls also support name resolution for callers such as Discord;
the HTTP route does not expose that selector.
Both writes share the conversation mutation lock and existing origin/host checks.

Skill configuration is shared provider configuration, not a per-conversation override.
Effective state can differ from the requested value. Reload discovery after changing
skill files; it does not install skills or restart the host.

### Compaction and revert

`POST /api/conversations/:id/compact` with `{}` starts compaction through the
shared `thread.compact` control action. `{ "ok": true }` means the start request
was accepted, not that compaction finished. Existing turn/activity events report
progress and failures.

`POST /api/conversations/:id/revert` with `{ "beforeTurnId": "turn-id" }`
removes that turn and all later turns through shared `thread.revert` and provider
`thread/revert`. `beforeTurnId` must be a non-empty string of at most 256 characters.
The attached thread is fixed by the conversation handle; clients cannot override it.
The provider validates that the turn belongs to that thread. This changes persisted
conversation history, not files, commands, or other side effects. Both history
mutation endpoints use the conversation mutation lock and reject active turns or
pending approvals with 409. The old `/rollback` route is removed and returns 404.

History responses include a per-handle `revision`. After each attempted upstream
revert, including a potentially ambiguous failure, the revision increments and
the event feed discards prior replay before publishing `reset` with reason
`history_changed`. Provider `thread/reverted` notifications also invalidate history for connected clients,
including changes initiated outside the web API. A notification received during the
local mutation supplies the same reset without duplicating it on completion.
History reads spanning that change return 409 `history_changed`.
Clients must replace cached history and pagination on reset/revision changes; merging
would retain removed turns. Old event cursors expire, triggering normal snapshot
recovery. The revision is navigation state, not persistent conversation metadata.

### Host lifecycle controls

`GET /api/host/battery` returns `WebHostBatteryResponse`: `{ battery: { percentage,
status } }`, or `{ battery: null }` when no system battery can be read. Percentage
is an integer from 0 to 100; status is `charging`, `discharging`, `full`,
`not-charging`, or `unknown`. This reads the Shepherd host's Linux/Android sysfs
power supplies, excludes supplies marked with Device scope, and requires neither
a conversation nor lifecycle controls. It follows the same origin checks as other
API routes.

`GET /api/host` returns `WebHostStatus`: web instance identity/start time, lifecycle
availability, the commit captured at host startup, current checkout status, and the
latest web-requested operation. Running and checkout commits can differ while a
validated deployment waits for restart. Startup commit may be unavailable outside a
Git checkout. Checkout status also reflects deployments started on other surfaces.

`POST /api/host/actions` accepts `{ "requestId": "unique-id", "action": "restart" }`
or `{ "requestId": "unique-id", "action": "deploy", "branch": "optional-preview" }`.
Omit branch to deploy stable main. To roll back, send `action` set to `rollback`
with a new `requestId`, the current checkout hash in `checkout` and the advertised
`rollbackCommit` in `commit`. The previous running commit must match the record
saved by a successful deployment in this worktree. Stale pairs are rejected.
Rollback uses the same validation and drain flow as deployment. The response is 202 with a `WebHostOperation`;
clients poll host status for starting, validating, draining, restarting, and finished
phases. `draining` waits for running turns, background tasks and pending approvals to
finish; its message says what it waits for. Meanwhile new messages and compactions
return 503 `restart_pending`, while reads, steering, interrupts and approval decisions
keep working. A finished operation may be a validation failure or a drain that did
not finish within 30 minutes; read its message. The shared runtime lifecycle
orchestrator owns draining, validation, restoration on failure, quiescing, and restart. No shell command is
constructed by the web adapter.

Accepted operations survive client disconnects. Repeated request IDs with identical
inputs return the recorded operation; conflicting inputs return 409. The journal
retains at most 32 requests within the current web instance. It is not a persistent
restart/deployment audit log. Output is capped at 64,000 characters with an explicit
truncation marker; host logs contain full output. Existing private listener and
Host/Origin protections apply, and no conversation attachment is required.

After process restart, instance identity changes and operation records are gone.
Clients must re-read running/checkout state and must not automatically resend an
uncertain action. A reconnect alone is not proof of a successful deployment.

### Image input

`POST /api/conversations/:id/messages` accepts `{ "text": "Describe this", "images":
["data:image/png;base64,..."] }`. `images` is optional; text may be empty when at least
one image is attached. Inputs become the same shared text/image user-input records
used by Discord, for both new turns and steering an active turn.

The web contract allows up to four PNG/JPEG/GIF/WebP images, 5 MiB per image and
10 MiB decoded total. Strict base64 envelopes, declared MIME types, and raster
signatures are checked before forwarding. Remote image URLs, local file paths,
SVG, and unsupported formats are rejected. Image signatures share the same detector
as Discord input and generated-image loading. Signature detection does not fully
decode/re-encode the image.

Only the message route accepts the larger bounded JSON envelope needed for base64;
other route bodies remain capped at 64 KiB. The listener accommodates that larger
envelope, while the API limits concurrent message processing to two and uses the
existing per-conversation mutation lock. An oversized JSON envelope or aggregate
image size returns 413; invalid image content/count or an individual image over
5 MiB returns 400. No temporary upload files or separate public URLs are
created. Images are stored as part of provider conversation history.

User-message history preserves bounded valid inline images for previews. Unsupported
or remote image URLs become an unavailable-image placeholder, never a browser fetch.

Model catalog rows include the shared `ModelCapabilities` fields: `inputModalities`
(`text`, `image`, `audio`, or `null` when unreported), `supportedEfforts`, and
`defaultEffort`. `GET /api/conversations/:id/settings` also returns
`modelCapabilities.current` and `modelCapabilities.next`; these differ when a model
change is pending. The active turn continues to use the current model. Unsupported
model media returns HTTP 422 with `unsupported_model_input`; adapter restrictions
still return `unsupported_provider_operation`.

### Conversation list freshness

Stored conversation pages explicitly use `updated_at` descending, matching Discord
`!threads`, including archived and later pages. Active means not archived, not
currently running.

Stored-thread summaries include `provider` and `canUnarchive`; Restore is disabled
when the owning provider cannot unarchive. Stored-thread listings can return
`unavailableProviders` with partial results. The `conversations` array lists attached web
handles. An optional `detached` array contains visible unbound activity and team summaries
without a surface ID. Both arrays may include `workers`, `approvals` and `decisions`.
Each decision identifies a worker by thread ID, manager thread ID and name. These
summaries come from runtime state and do not read provider transcripts.

Archived listings may include `previews` mapping each `threadId` to an opaque `id`.
Use the ID for GET requests to the standard conversation turns and images routes.
The host checks membership again on each read. A preview grants no live conversation
actions. Refresh the listing after a restart or preview eviction.

Stored-list cursors retain the provider availability notice
until the first page is reloaded, which retries the unavailable providers.

## Independent provider metadata

Provider descriptors expose `accountReporting`; a provider without an account reader returns an unsupported-operation error from `/limits`, and clients should omit reporting requests for it. `signedIn: null` means login state is unknown.

Conversation model discovery uses the attached session. Model/effort selection does not require discovery: clients can submit opaque selections to adapters without catalogs. Unknown current/default models remain null, `supportedEfforts: null` means effort metadata is unreported, and `effortOptionsKnown: false` distinguishes unknown options from a reported empty set. Known catalog constraints remain enforced. `modelCatalogAuthoritative` determines whether unlisted selections are rejected by shared controls; advisory catalogs also permit custom IDs in the picker. `modelCatalogScope` specifies whether bootstrap can validate before provider execution or needs the newly established conversation context.

Token input/output/total counts may be null. `last` and `total` token breakdowns may each be null; cumulative-only reports remain usable. Thread IDs exposed to clients are application identities, not native provider handles. Provider-local IDs are scoped at registration; approval IDs are scoped to their thread.

### Swarm communication

`GET /api/swarms/{groupId}` includes a `communication` snapshot alongside
`group`, `manager` and `workers`. The web user can inspect the last 100 messages
in append order and current waits for that team. The roster refreshes after
a `swarm` event. A message carries sender and recipient conversation IDs,
kind, delivery mode, body, request ID, creation time and optional reply and
delivery information. A required receipt adds `acknowledgment: "required"`
and, once confirmed, `acknowledgedAt`. An unfulfilled receipt can carry an
`acknowledgmentUnavailable` reason when the route closes. A wait names the
conversation and condition (`reply` or `acknowledgment` with a message ID,
or `children`). See the
[wire types](../shared/protocol/agent_communication.ts).

Reading the snapshot leaves delivery receipts unchanged. Agent inbox reads
and sends require the active conversation's native tools. Automatically
started message turns use the `agent_message` source.

### Read-only communication history

`GET /api/swarms/{groupId}/messages` returns the latest 100 team messages in
append order, current team waits and `teamContact` for current team eligibility.
Retirement still restricts individual contact. Pass both `a` and `b` as thread
IDs to restrict messages to a pair in either direction. A request carries a
`replies` count across the full route. When earlier rows exist, pass the
returned `before` message ID to fetch the preceding page. Use `request` with
the original message ID to get the scoped request and a page of its replies.
The root stays visible on older reply pages. IDs cannot select another route.

`GET /api/conversations/{handle}/links` lists direct links for an open,
eligible endpoint. A link includes peer address, repository, status, direction
and optional queue information. The transfer describes the head of the queue
and the total pending count. `retryAt` uses Unix milliseconds. Zero attempts
means queued. The response omits queued frame contents.

Pass `link` with the link ID for history. Only active links involving the
selected endpoint allow this read. Missing or inaccessible links return 404.
The same `before` and `request` parameters apply. Routes use `self` and `peer`
relative to this handle, including when both hosts have the same provider
thread ID. Only the selected conversation's waits are returned. This read
does not collect messages, confirm receipt or resume a conversation.

### Worker actions

The web surface accepts POST requests to `/api/swarms/{groupId}/worker-interrupt`,
`worker-decide`, `worker-retire` and `worker-cancel-schedule`. Cancellation takes
the alarm `id` and returns its current receipt. Each operation requires the current `revision`,
`managerThreadId` and worker `threadId`. Interrupt also requires the active
`turnId`. A decision requires the pending `approvalId`, an offered `decision`
and, for a question being answered, validated `answers`. Retirement requires
an idle leaf worker with no unresolved requests or pending dispatch.
These endpoints recheck membership under the manager lock. They do not grant
ordinary conversation writes to hidden workers.

## Project Logbook

Under `/api/conversations/{id}/logbook`, GET lists threads by default.
Pass `post` for a post with backlinks, `thread` for a discussion, or `q`
and/or `kind` for a search. Use the returned `next` as `cursor` on the same
query. The host resolves the project and strips unrelated backlinks.

GET `/api/conversations/{id}/logbook/subscriptions` checks one page and
returns subscriptions, pending IDs by mode and `more`. It can persist
new matches without consuming them. POST JSON to the same route with
`action` set to `observe` (optional numeric root `thread`, `author`, `kinds`),
`seen` (inclusive `through` ID for Observe), or `remove` (subscription `id`).
Managed workers allow GET only. These routes never publish or start turns.
