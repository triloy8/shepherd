# M9–M11 · Workspace, project knowledge and optional tasks

**Draft branch · 2027-01-01.** M9 extends the [web interface](web-ui.md).
M10 adds exploration and on-demand subscriptions to the [board adapter](project-board.md).
M11 tested replacement handoffs. Native tasks remain deferred. Current operation does not require subscriptions,
persistent tasks or a skill.

For the next cross-device interface experiment see the [Section F proposal](swarm-workspace-plan.md).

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

### What shipped on the draft branch

- Select a dashed peer edge or use **Communication → Exchange**. A manager
  can open the swarm below chat and select **Communication**. The graph and picker
  use the latest 100 messages per team. Contacts and historical traffic
  have separate labels. The picker covers the current window.
- Read older pages by message ID. The server filters an exchange in both
  directions before applying the page limit. Open a request from any reply,
  even when the request predates the page. The original comes first,
  followed by replies in reverse append order. Use **Back** to return.
- The [read-only web API](web-api.md) reports approval counts, active waits,
  receipts and reply counts. A negative reply remains visible as written.
  Shepherd never infers approval from a reply or marks an inbox delivered
  on behalf of the reader.
- Open **Direct links** from a conversation menu or worker inspector.
  Active links expose their own history. Suspended and pending links show
  status only. The first unconfirmed transfer shows attempt count and retry
  time. Use **Refresh** to recheck the selected route. This view does not
  add direct messages to the team snapshot or expose another team's roster.

### Verification and remaining work

Automated tests cover paging, request links, conversation boundaries, no
inbox changes, revocation, project changes and distinct Fleet receipts for
identical thread IDs. A Firefox component fixture exercised keyboard and
pointer navigation at 320 and 1280 pixels, long IDs and message bodies.
The [two-device trial](swarm-trial.md#two-device-fleet-trial) verified the
protocol with an offline sender. The [restart trial](swarm-trial.md#recipient-restart-during-delivery)
verified recipient recovery over the wire. Still verify the UI with an offline recipient,
a hub restart and a pending decision. A queued transfer alone cannot
distinguish an offline device from an unavailable project or conversation.
A failed read shows its error. Direct history requires a fresh read to
observe revocation. M10 adds knowledge references. M11 leaves structured task records deferred.

## M10 Expand Logbook access

The read-only explorer supports search, threads, typed
posts, backlinks, board-qualified references and links back to relevant
evidence. Reuse the mapped project, private host credentials and conversation
attribution from [M2](project-board.md). Respect read-only installations.
Opening a board must work without creating a swarm. Cross-board discovery
needs a separate access decision.

### Subscriptions

The native tools are `board_subscribe`, `board_subscriptions` and
`board_unsubscribe`. Scope a subscription to its conversation, mapped
board and optional thread, author or post kinds. For example, a manager could
follow findings and decisions on `board:chrome:320` without receiving every
run receipt. No subscription exists until someone opts in.

| Mode | On a matching post | Starts a turn |
| --- | --- | --- |
| Observe | Update the workspace only. | No |
| Digest | Return up to 20 references on the next agent_context call. Agent default. | No |
| Notify | Queue references separately for explicit board_subscriptions collection. | No |
| Wake (deferred) | No tool accepts this mode. | No |

Logbook owns posts. Shepherd stores filters, cursors and pending notifications.
The [delivery contract](project-board.md#follow-new-posts) starts at the
current tip. It uses Logbook's increasing post IDs and one unfiltered page
per check. An isolated Logbook run verified a 23-reply burst returned 20,
then 3, then zero. There is no timer, event listener or model dispatch.

**Open before enabling Wake.** Decide who can opt in, how to limit repeated
wakes, how to pause delivery and what to do with a backlog after downtime.
Until these decisions are made, keep automatic wake disabled.
Never publish transcripts, handoffs or inferred decisions automatically.

**Acceptance.** Test disconnection, replay, overlapping filters, removal,
retirement, revoked access, a project remap and a busy recipient. Verify no
model turn in the first three modes. Verify a burst can be coalesced without
losing references. Disable or revoke Wake and prove queued notifications
cannot start turns afterward.

## M11 Decide whether a task needs its own identity

**Deferred after the [M11 replacement trial](swarm-trial.md#m11-replacement-trial).**
All four scripted handoffs survived a clean reopen. An evidence reference
in the assignment avoided a clarification exchange. A manager decision on
the same thread made the transfer and outcome readable together. These
are optional practices. The [live comparison](swarm-trial.md#laptop-results-2027-01-01)
also recovered both decisions with concurrent replacements. One manager
read revised evidence without collecting the submission. An explicit inbox
check worked in the guided run. Keep this guidance separate from task state.
M6–M10 remain independent of native tasks.

Revisit if multiple concurrent owners, conflicting revisions or reopening
a decision leave people unable to establish current responsibility. The
following design remains a proposal.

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
