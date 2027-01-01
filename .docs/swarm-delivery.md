# M7–M8 · Conversation messaging and delivery

**Draft branch · 2027-01-01.** M7 implements [team-scoped tools](web-teams.md#native-communication-trial)
with [local persistence](swarm-storage.md). M8 adds [direct links](web-teams.md#direct-conversation-links) on one host.
Fleet hosts use their device ID. Standalone hosts use `local` within that
installation only. The runtime rejects foreign device IDs before lookup.
Stored routes are local thread IDs scoped by the host database.

## M7 Make contact independent of delegation

Address a conversation by `{ deviceId, threadId }`. Use the stable device
identity from [Fleet](fleet.md) and the existing opaque thread ID. Resolve a
local conversation in its host context. Never route by display name, model,
project name or a browser handle. A replacement conversation has a new
address. A durable task could later refer to both owners in its history.

The delegation tree determines who manages work. A separate set of authorized
links determines who can contact whom. Initially derive reachability from the
same active memberships used today. A direct link does not confer delegation,
history access, board access, wake privileges or permission to decide anything
for another conversation. The runtime binds the sender to the active turn.
The agent chooses the recipient and delivery preference.

Keep `agent_context` as the entry point for the inbox, outstanding requests,
reachable addresses and capabilities. Use `agent_wait` for receipts, replies
and manager-only child waits. The old wait tool and string destinations
have been removed. Refresh tool discovery for existing sessions. Leave hierarchical submission and escalation
attached to the responsible manager.

## Delivery, acknowledgment and reply

A delivery mode answers **when should this reach a turn?** A receipt answers
**what actually happened?** Store both. A message may have several receipts.

| Event | Evidence | What the sender can conclude |
| --- | --- | --- |
| Queued | Origin committed the message | Shepherd can retry it. |
| Received | Destination committed the message ID and payload | The destination can recover it. The two commits may coincide locally. |
| Delivered | Inbox collection or provider turn acceptance | The message entered the recipient's context. |
| Acknowledged | Recipient explicitly acknowledged the message or sent a qualifying reply | The recipient confirmed receipt. |
| Replied | A reply references the original message ID | The recipient supplied an answer. Its content determines the next step. |

A delivery receipt cannot establish comprehension. Acknowledgment alone
does not approve a change, accept work or authorize execution. A rejection
can both acknowledge a request and deny it. Keep approval decisions bound
to their existing authority checks.

**Example exchange.** A Director sends a decision that must reach a
Coordinator before the Director can close the handoff.

```text
Director     agent_message(to=coordinator.address, body=decision, delivery=wake,
                           acknowledgment=required, requestId=decisionKey)
Shepherd     returns messageId
Coordinator  agent_ack(messageId)
Director     agent_wait(until=acknowledgment, messageId=messageId)
Shepherd     returns the existing receipt or registers a durable wait
```

- Default to no requested acknowledgment. For required acknowledgment, expose
  the obligation in context. Only the addressed conversation may confirm.
  A linked reply from that recipient satisfies the acknowledgment too. A
  standalone acknowledgment leaves a request for an answer outstanding.
- Support receipt before wait and wait before receipt. A retry or late reply
  cannot generate a second wake for the same resolved wait. Never ask an
  agent to acknowledge an acknowledgment. Persist the receipt without starting
  a model turn unless it satisfies a wait or another authorized wake condition.
- Keep silent and queued delivery available without automatically starting a
  turn. A matching reply can resume an explicit waiter. Request wake when
  idle recipients need to act. Preserve current busy-recipient behavior.
  Urgent interruption policy remains open under M5b.
- Show a pending obligation separately from an active wait. On retirement,
  revoked access or expiry, surface the reason the obligation cannot be
  fulfilled. Do not silently convert it into a success. Timeout defaults
  and cancellation mechanics still need a decision.

[The trials](swarm-trial.md) showed why this matters. Two teams produced the
right answer with unread authorizations. A later team returned a private
decision reference before editing. The reference was a test instrument.
The native version uses the original message ID and active recipient turn.
The inspector shows why an unconfirmed receipt became unavailable. The
sender can recheck via `agent_wait`. Revocation does not start a new turn.
There is no automatic expiry or cancellation tool.

**Regression coverage.** Automated tests cover immediate, delayed, duplicate, wrong-recipient and
post-restart acknowledgments, a negative reply, a silent message with
no waiter, a busy recipient and a closed team.

**Before rollout.** Verify independently that
the approval system rejected any unauthorized decision. Repeat the delivery
trial with different supported providers and no Swarm skill.

## M8 Extend reach in stages

### M8a · Same repository on one host

Implemented on the draft branch. Both conversations must be open on the
same web host with the same explicit `owner/repo`. Each uses its active turn.
An offer requires a known address. The recipient can inspect and accept it.
Either endpoint can revoke. This allows two solo conversations, two agents
in different teams, or one of each to exchange queued messages. Links
are bilateral and non-transitive. No team record or new agent identity is
created. Existing team routes take precedence for new sends within a team.
Replies always follow the original route.

Each link has its own `link:` route ID. Recheck project and team eligibility
at collection and before provider submission. Reopening both conversations
after restart allows the next communication check to use a persisted link.
A retired participant or closed team blocks linked delivery. Revocation clears
matching waits in the same commit, blocks pending delivery and preserves
historical records. A new link cannot recover messages sent on the old one.
Already submitted turns cannot be recalled.

Automated tests cover solo and cross-team exchange, same-project checks,
recipient consent, retirement, revocation, restart and provider schemas.
Still to exercise live on two providers. Exchange addresses, invite, accept,
request a receipt, resume an explicit waiter, revoke with an unread message
and verify the old message stays hidden after reconnecting.

### M8b · Cross-project links on one host

Implemented on the draft branch. [Both endpoints name the other repository](web-teams.md#across-repositories)
when offering and accepting. Omitting `peerProject` restricts the operation to
the caller's own project. Use the exact slug from the web conversation.
An invitation exposes the offering address and repository to its recipient.
No new discovery, wake or management privileges are granted.

SQLite binds the two project identities at offer time. A retry with different
bindings conflicts. Revalidate each endpoint against its original project,
including on acceptance, inbox collection, reply, acknowledgment and final
wake submission. Even if both conversations move into the same repository,
the old grant remains suspended. Context hides links outside the caller's
original project. Either endpoint may revoke using the link ID.

### M8c · Fleet routing remains open

1. Route a permitted exchange over Fleet between two hosts. Keep local
   custody of outbound messages at the sender and inboxes at the recipient.
   Fleet supplies transport. It does not move the team or replicate SQLite.
2. Exercise disconnects in both directions. An offline destination remains
   queued at the origin. On reconnect verify current authorization and
   destination identity again. Retry the original ID with bounded backoff.
   Commit receipt at the destination before confirming it to the origin.
   Replay of a received ID returns the existing receipt. Reject conflicting
   content. Preserve reply links across devices.

The [current Fleet transport](fleet.md) keeps connections in memory. It
does not already provide this durable route. Decide hub relay behavior,
offline retention, expiry and retry limits before rollout. Never redirect a
message to a local thread when its intended device disappears.

**Acceptance.** Test two devices with colliding thread labels, two users of
different providers, an offline sender after delivery, a lost return receipt,
a restarted relay and a grant revoked while disconnected. Verify one logical
inbox entry, no unauthorized wake, no leaked history and correct status in
the [workspace](swarm-workspace.md). Do not promise exactly-once provider
execution in the crash window described in [M6](swarm-storage.md).
