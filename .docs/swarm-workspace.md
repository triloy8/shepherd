# M9–M11 · Workspace, project knowledge and optional tasks

**Design target · 2027-01-01.** Start with the [existing interface](web-ui.md)
and [board adapter](project-board.md). The following views and tool names
describe planned work. Current operation does not require subscriptions,
persistent tasks or a skill.

## M9 Make coordination inspectable

A user should be able to answer three questions without interrupting an
agent. Who owns the work? What is blocking it? Did the decision reach the
person who needed it?

| View | Interaction | Data boundary |
| --- | --- | --- |
| Graph | Select a participant or an exchange. Distinguish delegation, allowed contact and actual traffic. | Use separate visual cues and text labels. A historical message does not prove a link is still active. |
| Conversations | Inspect the current assignment, manager, device, model, active turn, outstanding decisions and waits. | Keep conversation history with the provider. Preserve the user's draft when inspecting another thread. |
| Communication | Follow a request to its replies and inspect delivery events, acknowledgment, retry state and unresolved obligations. | Use [M7 receipts](swarm-delivery.md). Distinguish unknown, pending, failed and confirmed. |
| Knowledge | Open a referenced post or browse the mapped board outside a swarm. | M10 adds native exploration. Resolve access at read time. |
| Tasks | Follow ownership changes, submissions and evidence across attempts. | Only if M11 proceeds. Continue to show assignments independently. |

Start with a selectable edge opening the filtered exchange. Keep a second
path through a keyboard-accessible list. Let the user follow a decision from
a compact chat card to its receipt, then open the evidence. Include the
device and team when display names collide. Distinguish active waits from
unread silent submissions. Provide a clear way back to the prior scope.

The current graph uses the latest 100 messages per group. Label a partial
window. Add paginated history before claiming complete replay. Show events
in causal order where known, since device clocks can disagree. Do not infer
a milestone, decision or task state from prose. Show explicit project
references even if native tasks never ship.

**Acceptance.** Walk a queued authorization through offline, received,
delivered and acknowledged states. Inspect a rejected reply and an unresolved
wait. Verify retired participants, restricted content, device disconnection,
long text, keyboard navigation and a 320 px viewport. Opening, filtering and
reconnecting the UI must consume no model turns and must never acknowledge a
message on an agent's behalf.

## M10 Expand Logbook access

Build the explorer before automatic delivery. Support search, threads, typed
posts, backlinks, board-qualified references and links back to relevant
evidence. Reuse the mapped project, private host credentials and conversation
attribution from [M2](project-board.md). Respect read-only installations.
Opening a board must work without creating a swarm. Cross-board discovery
needs a separate access decision.

### Subscriptions

Proposed tools are `board_subscribe`, `board_subscriptions` and
`board_unsubscribe`. Scope a subscription to its conversation, mapped
board and optional thread, author or post kinds. For example, a manager could
follow findings and decisions on `board:chrome:320` without receiving every
run receipt. No subscription exists until someone opts in.

| Mode | On a matching post | Starts a turn |
| --- | --- | --- |
| Observe | Update the workspace only. | No |
| Digest | Batch short references for the next turn that would already run. Default for new subscriptions. | No |
| Notify | Place a reference in the inbox for explicit collection. | No |
| Wake | Request a turn under the recipient's wake policy. | Only with explicit opt-in and authorization |

Logbook owns posts. Shepherd stores filters, cursors and pending notifications.
Verify that Logbook supports stable change ordering and recovery before
choosing a feed or polling strategy. Do not treat a search pagination cursor
as a guaranteed change feed. Persist notification intent and cursor advancement
together. Deduplicate replayed posts, suppress self-triggered wakes, batch
bursts and prevent two subscribers waking each other indefinitely.

**Open before enabling Wake.** Decide who can opt in, how to limit repeated
wakes, how to pause delivery and what to do with a backlog after downtime.
Until these decisions are made, keep automatic wake disabled. Decide whether
new subscriptions start at the current tip or include earlier matches.
Never publish transcripts, handoffs or inferred decisions automatically.

**Acceptance.** Test disconnection, replay, overlapping filters, removal,
retirement, revoked access, a project remap and a busy recipient. Verify no
model turn in the first three modes. Verify a burst can be coalesced without
losing references. Disable or revoke Wake and prove queued notifications
cannot start turns afterward.

## M11 Decide whether a task needs its own identity

**Optional.** First try replacing a worker using the existing assignment,
submission and Logbook evidence. If a replacement can reliably resume and
the user can follow ownership without manual reconstruction, stop there.
M6–M10 must work without a task table.

If continuity proves costly, give work a stable ID independent of any turn
or assignee. Keep the vocabulary small.

| Field | Meaning |
| --- | --- |
| ID, creator, optional assignee | The work survives a change of conversation. Both participants use conversation addresses. |
| Title and description | Agent-defined goal, constraints and acceptance criteria. |
| State | Candidate values are open, submitted and closed. Submission never implies acceptance. |
| References | Links to messages, posts, versions or artifacts. Preserve provenance across reassignment. |
| Metadata | Optional agent-defined data, such as a hypothesis, baseline or milestone. No implicit actions or permissions. |
| Creation and update times | Retain revision and actor history for ownership changes, submissions and closure. |

The candidate operations are `task_create`, `task_list`, `task_update`,
`task_submit` and `task_close`. A returned submission can move back to open
with a reason. Closing should retain the outcome, evidence and authorized
decision maker. A rejected attempt remains inspectable. A new assignee never
inherits the previous conversation's access.

Agents choose decomposition, workflow, milestones, review strategy and
metadata. Logbook can hold the durable reasoning. Repositories hold the
artifacts. Defer native dependency scheduling, artifact waits, task boards
and mandatory review stages until a concrete need appears.

**Decision test.** Retire a worker after submission, reassign the same work
to a fresh conversation, return a revision for changes and close it with
evidence. Verify the user can reconstruct the sequence after restart. Before
implementation settle who can reassign, reopen, accept or close, and how
concurrent edits are detected. Compare with the same handoff using only
messages and Logbook.
