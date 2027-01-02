# Teams in web conversations

See [Swarm communication and project knowledge](swarm-communication.md) for the design and remaining work.

The ordinary web conversation is the manager. No team record is allocated by
opening a chat or asking for status. Create one explicitly with **New team** or let the first valid delegation create it.
Workers belong to that parent and do not appear in the main active/archive lists.
The Swarm panel shows status, assignments and read-only worker history. Normal
chat, models, approvals and history continue through the existing web interface.
After a dispatch, the roster shows the task and status for its exact turn using
worker history and live state. The worker inspector keeps the original assignment
alongside the full conversation. Inspectors can answer pending questions, choose
offered approval decisions, interrupt active turns and retire idle leaf workers.
The manager handles requests to add or redirect a worker and retire a sub-manager.
The inspector has no general message composer for worker threads.

A [Fleet worker](fleet.md) is a device. A Swarm worker is a delegated
conversation. A team runs on the manager’s device, even when the dashboard
is on another machine. Select the device when creating the manager.

## Checking local resources

During an active turn, call `agent_resources({})` from a solo conversation,
manager or worker. It reads the current provider's allowance windows and
samples the host running that conversation. Times are Unix seconds.
Check freshness and all applicable windows before relying on a percentage.
Shared usage can change at any time. Missing or stale data cannot establish
remaining capacity.

Host CPU and RAM are utilisation percentages. Busy conversations include
sessions with a turn or background work. Counts cover this Shepherd process
and include the caller. The tool cannot select another device, reserve
capacity, spend credits or schedule a wake.

## Native communication trial

Use **Swarm → Communication** to inspect the last 100 messages per team and
active waits. The web user can see exchanges between participants. The tool
inbox only returns messages addressed to the caller. Agents can contact their
active parent, children and peers in the same team. Reviewers in the same team
can receive peer messages, so use a separate team if isolation is required.
Closing the parent team also disables messaging in its child teams.
Peer messages never authorize management actions.

- `agent_context` lists participants and collects up to 20 inbox messages.
  Check `remaining` to drain a backlog. Copy the participant's `address`
  object into `to`. Both `deviceId` and `threadId` are required.
  The oldest 20 delivered items needing receipt and the oldest 20 unanswered
  requests appear separately in `pendingAcknowledgments` and `outstandingRequests`.
  Confirm or answer them to advance each list.
- `agent_message` queues information. `agent_request` asks for a reply.
  Call `agent_reply` with the original request's `messageId` as `replyTo`.
  Reuse the same sender-scoped `requestId` and payload for a retry.
- Add `acknowledgment: "required"` to a message or request when receipt matters.
  The recipient calls `agent_ack({messageId})` with the incoming message's `id`.
  A linked reply also confirms receipt, even if it declines the request.
  Receipt grants no approval. Reading the inbox records delivery only.
- `agent_wait` with `until: "acknowledgment"` and the outgoing `messageId`
  returns an existing `acknowledgedAt`, reports `unavailable` for a lost route,
  or registers a durable wait. Only one wait is active per conversation.
  A new pending wait replaces the previous one.
- `agent_wait` with `until: "reply"` and `messageId` registers a reply wait.
  A manager can use `until: "children"` to wait for its team. This installs
  watches before checking which workers are still busy. When the result
  says `waiting: true`, finish the turn. The ordinary completion notice to the
  parent is suppressed while the wait is active. Failures and approvals still
  surface. A matching reply resumes a waiter even if the reply was queued.
- `swarm_submit` records a silent handoff for the parent to collect.
  `swarm_escalate` sends an urgent blocker. Verification stays with the manager.

Silent and queued messages are collected through the inbox. Wake and urgent
delivery start an idle recipient or wait for a busy turn to finish. Neither
interrupts an active turn. Within a team, requests and replies default to wake. Delivery
means the message entered a turn or was collected through the inbox.

The host saves messages and waits in the local `shepherd.db` under the swarm
directory. Restart retries pending wakes and gives managers
waiting on children a reconciliation prompt to restore process-local watches.
If a message wakes the manager first, the same turn carries both instructions.
A crash between provider acceptance and the delivery receipt can replay a
wake. There is no automatic history pruning in this trial.

### Run a live peer exchange

Run `bun tests/manual/swarm-communication.ts --live` with a signed-in Codex
account. This consumes model quota. The trial uses an in-process web host,
temporary local workspaces and its own store. It creates a manager and two
workers, archives idle trial threads on exit and removes the temporary store.

The first worker asks a question and yields. The second collects the request
and replies. The trial checks that the reply resumes the first worker, clears
its wait and produces a silent handoff with the expected text. Membership is
seeded locally, so this check does not exercise repository provisioning,
manager watches or a production deployment.

## Conversation alarms

Tap the conversation title or choose **… → Details → Scheduled wakes**.
For a worker, open its inspector in Swarm. The next check appears in the
viewer's time zone. Expand **Receipt** for the original time, request and
alarm IDs and any returned turn ID. Long reminders are collapsed.
**Recent receipts** shows up to ten submitted or cancelled wakes.

Choose **Cancel wake**, then **Confirm cancellation**. Check the returned
status. If dispatch already started, cancellation cannot recall the turn.
After a connection failure, refresh before retrying. The panel refreshes
while visible every 30 seconds and on return to the tab. Inspection reads
only the local alarm store and never refreshes quota or starts a model turn.

On the alarm branch, an active web conversation can schedule its own
one-shot model turn. Solo conversations, managers and workers use the same
tools. No team or task record is needed.

| Tool | Use |
| --- | --- |
| `agent_schedule({dueAt, requestId, note?, minRemainingPercent?})` | Choose a future UTC timestamp such as `2027-02-01T04:00:00Z`. Save the returned alarm ID. Reuse the request ID with identical input on retry. |
| `agent_schedules({})` | Inspect this conversation's times, notes, reasons and receipts. |
| `agent_cancel_schedule({id})` | Cancel a pending alarm. Check the returned status because a claimed turn cannot be recalled. |

Scheduling returns immediately. End the turn if waiting. Incoming messages,
manual turns and existing waits remain independent. Scheduled turns can
consume allowance. Use them only within user authorization. A reminder
grants no additional permission.

Omit `minRemainingPercent` for an ordinary time-only alarm. To ask for at
least 20% left before the next turn, use a conditional alarm.

```json
{
  "dueAt": "2027-02-01T04:00:00Z",
  "requestId": "resume-tests-1",
  "minRemainingPercent": 20,
  "note": "Check the latest test results and intervening messages."
}
```

The optional threshold is a whole percentage from 1 to 100. At the due
time Shepherd requests fresh provider data without starting a turn. Every
reported window must meet the threshold, including separate model pools.
This deliberately conservative rule can delay work on an available model.
Ordinary usage must be allowed. The check never redeems credits or reserves
capacity. A turn can still consume more than the chosen threshold.

If usage is too high, the next check uses the latest known blocking reset.
Missing reset times or insufficient evidence trigger backoff at 1, 2, 4 and
8 minutes. Event-only data, stale readings, observations before the scheduled
check or more than two minutes old, and active overage cannot authorize a
wake. After five blocked checks the alarm needs review. Inspect
`agent_schedules` for its reason, next check and number of quota deferrals.

The owning host checks overdue alarms after restart. Busy sessions and
pending approvals delay a wake. Repeated open failures or changed authority
require review. Starting a web archive attempt cancels pending alarms even
if the archive later fails. A fired receipt records submission, not work
completion. For dispatching or uncertain receipts, inspect history before
trying again. See [schema 8](swarm-storage.md#conversation-alarms--schema-8).

## Direct conversation links

For conversations outside the same team, open each endpoint on its own
web host. Use one installation or two devices in the same [Fleet](fleet.md). Each needs an `owner/repo` project identity, including
local checkouts where Shepherd resolved a repository. A path alone is
insufficient. There is no global conversation directory.

1. Share the intended recipient's `agent_context().self` and `project`
   through an existing channel. An agent with that address can offer a link.
   The example below assumes both conversations share a repository.
2. The recipient checks `agent_context().links` for an incoming pending offer.
   Invitations are silent. Only the recipient can accept.
3. Both conversations can inspect their own links and revoke by ID, including
   pending invitations. Use a new request ID to offer again after revocation.

```text
A  agent_link(action="offer", to=B.self, requestId="contact-1")
B  agent_context()
B  agent_link(action="accept", linkId=invitation.linkId)
A  agent_request(to=B.self, body="Which test failed?", requestId="ask-1")
A  agent_wait(until="reply", messageId=request.messageId)
B  agent_context()
B  agent_reply(replyTo=request.messageId, body="Layout check", requestId="answer-1")
A  agent_link(action="revoke", linkId=invitation.linkId)
```

Linked participants appear with `relation: "linked"`. Direct requests and
replies default to queued. Only queued or silent delivery is allowed.
A matching reply or acknowledgment can resume an explicit waiter. If the
recipient is idle, arrange for them to check the inbox separately. After a
restart, reopen both endpoints and check context. A suspended link appears
with `available: false`.

### Across repositories

Both parties must supply `peerProject` with the exact repository of the other
conversation. For example, A works in `owner/client` and B in `other/server`.

```text
A  agent_link(action="offer", to=B.self, peerProject="other/server", requestId="api-1")
B  agent_context()
B  agent_link(action="accept", linkId=invitation.linkId, peerProject="owner/client")
```

The invitation shows A's address and repository to B before acceptance.
Check `links[].peerProject` and `links[].crossProject` before agreeing to
exchange messages. Omit `peerProject` for revocation. A changed project
suspends delivery. The endpoint still in its original project can see
`available: false` and revoke. Restoring both original projects restores
an unrevoked link.

### Across Fleet devices

Upgrade the hub and participating nodes together. Exchange the full
`agent_context().self` address, including the stable Fleet `deviceId`.
Use the same offer, accept, message and revoke calls as above. Share the
exact repository name too when crossing projects. The receiving conversation
must be open in its original project to receive new work. An offer to a
missing address or mismatched project can stay pending until revoked.

Check `agent_context().links[].pendingTransfers` for the number of outbound
frames awaiting confirmation. This includes invitations and receipts.
`available` reflects local eligibility. It cannot establish remote presence.
Repeat the exact send with its original `requestId` to inspect `receivedAt`,
`deliveredAt` and `acknowledgedAt`. Use `fromAddress` for a new direct message
to a remote sender, or `replyTo` with the original ID to answer a request.

Revocation takes effect locally immediately. A disconnected peer learns
about it after reconnecting. [Fleet delivery details](swarm-delivery.md#m8c--fleet-routing)
cover replay, custody and limits.

A link grants no access to history, decisions, delegation or Logbook.
Direct traffic is outside the team feed. Inspect it through **Direct links**
in the individual conversation menu or worker inspector. The host retains messages in
SQLite and a user viewing a conversation can still see its tool activity.

## Project knowledge

On a configured host, solo and team conversations can use the
[project board](project-board.md). A submission enters the parent's inbox.
Publishing a finding is a separate, explicit action. Closing a team leaves
its published posts in Logbook.

## Architecture

- `server/adapters/web/api.ts` composes one browser API with team routes and events.
- `AgentCommunicationService` handles addressed messages, delivery receipts, waits and recovery through `AgentCommunicationStore`.
- `SwarmService` owns saved membership, revisions, lifecycle and dispatch receipts.
- `SwarmManagerService` verifies the active caller, provisions isolated workers,
  installs watches before dispatch, and handles reports, decisions and interruption.
- Shared browser transport supplies history, controls, assets and SSE.
- The web surface composition supplies `SqliteSwarmStore`; core depends on its port.
- `ui/src/swarm` contains the workspace, graph, list, inspector, team creation, API and roster hooks.

The separate Orbit application, surface registration, listener, configuration
example, font bundle and UI entry point are removed. No forwarding modules or
surface aliases remain. Deployment migration is documented in `deploy/README.md`.

## Persistence and authority

Read the [SQLite migration and rollback guide](swarm-storage.md) before first
start. The database lives in `~/.shepherd/swarm-groups`. Override the
path with `SHEPHERD_SWARM_STATE_DIR` in `envs/web.env`. Saved manager thread IDs
rebind through web on resume. A delegated manager can create a child team. A leaf worker cannot delegate. A manager can control
only its own members during its current active turn. Duplicate dispatch IDs
return their saved receipt; uncertain pending receipts require history inspection.
Watches are renewed by status on the manager's next turn after restart.
Watcher updates name the worker turns that changed while the manager was busy.
Pass the worker thread ID and turn ID to `swarm_report` to get that turn's
dispatch receipt, status, final reply and pending decisions. Omit the turn ID to
page through full worker history.

New isolated workers require an owner/repo project. Local-path chats can work
alone. Closed teams retain history. Creating another team for the same parent
requires new delegation; old worker identities remain workers.

Workers can finish with edits and verification in their own workspace. Stage,
commit, push, or open a pull request only when the user requests it.

`swarm_delegate` accepts an optional exact `model` ID for the selected `provider`.
Fresh workers use the host's default provider when `provider` is omitted. Shepherd
watches the new worker before sending its real assignment as the first turn with
that model. Retries with the same request ID return the existing receipt.

Retired workers stay hidden from the main conversation list. Use **Show retired**
to inspect them in the team.

## Verification boundaries

Automated tests exercise API authority, duplicate dispatch suppression, storage,
restart/rebinding, events, worker visibility, and the single web listener. Browser
fixtures exercise layout and inspection. Synthetic tests do not establish real
provider approval behavior, physical phone keyboard behavior, or command-process
cancellation. See `.docs/errors.md` for the known cancellation and history races.

The [live Codex trial](#run-a-live-peer-exchange) exercised the worker
exchange and handoff. Automated tests cover tool discovery through Codex,
Claude and Antigravity, watch restoration, pending wake delivery and parent
closure. Full-suite, production-build and browser results from earlier team
releases predate the Communication view and do not verify this change.
