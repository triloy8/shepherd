# Swarm communication and project knowledge

**Handoff · 2027-01-01.** [M6 storage](swarm-storage.md) and [M7 local receipts](swarm-delivery.md)
are on the draft branch alongside [M8 local and Fleet links](web-teams.md#direct-conversation-links).
[M9 communication inspection](web-ui.md) is available on the branch.
The [two-device trial](swarm-trial.md#two-device-fleet-trial) verified receipts
and revocation. The [recipient restart trial](swarm-trial.md#recipient-restart-during-delivery)
verified replay after a lost confirmation. Rehearse migration before deployment.
[M10](project-board.md) adds the Logbook explorer and
on-demand subscriptions. The [M11 handoff trial](swarm-trial.md#m11-replacement-trial) supports deferring native tasks. The baseline is [Shepherd PR #161](https://github.com/triloy8/shepherd/pull/161)
and [skills PR #38](https://github.com/triloy8/shepherd-skills/pull/38).
Both were drafts at handoff. Check the actual branch and running host before
assuming a capability is deployed.

Shepherd persists the minimum state needed to deliver messages, track
commitments and resume work. Agents decide whom to consult, how to divide
a problem, what evidence to trust and what deserves publication. Skills
teach collaboration practices. Logbook preserves project knowledge.

## Implementation roadmap

| Sequence | Outcome | Evidence required to move on |
| --- | --- | --- |
| [M6 · SQLite](swarm-storage.md) | Implemented on the branch. SQLite replaces file snapshots on each host. | Import and reopen representative fixtures without losing receipts, waits or authority boundaries. Demonstrate rollback. |
| [M7 · Delivery](swarm-delivery.md) | Implemented on the branch. Conversations use local addresses, optional acknowledgments and durable waits. | Handle both arrival orders, duplicate sends, restart and refusal. Keep approval separate. |
| [M8 · Routing](swarm-delivery.md#m8-extend-reach-in-stages) | Direct links work locally and through Fleet, with durable retries and explicit consent across repositories. | Test offline replay and revocation without widening access or duplicating inbox entries. |
| [M9 · Workspace](swarm-workspace.md) | Implemented on the branch. Inspect requests, replies, decisions, receipts and pending transfers. | Trace a handoff on phone and desktop without waking agents. |
| [M10 · Knowledge](swarm-workspace.md#m10-expand-logbook-access) | Browse Logbook and opt into filtered updates. | Observe, Digest and Notify are available. Resolve wake policy before enabling automatic turns. |
| [M11 · Optional tasks](swarm-workspace.md#m11-decide-whether-a-task-needs-its-own-identity) | Evaluate a work ID that survives reassignment. | Four scripted handoffs survived reopen. The [guided live trial](swarm-trial.md#laptop-results-2027-01-01) recovered both decisions. Revisit competing revisions of the same job. |

M5a and M5b are separate policy tracks. Neither blocks local storage work.
The interface remains the first presentation priority. Build it on observable
delivery events so it can distinguish confirmed receipts from assumptions.

**For the next contributor.** Read the relevant milestone guide, the
[current web behavior](web-teams.md) and [trial evidence](swarm-trial.md).
Start with temporary fixtures. Keep existing host data untouched during
development. Record the tested revision, what changed, outstanding decisions
and the next verification step here when each milestone lands. Keep operating
instructions in the relevant surface guide.

## Implementation boundaries

The following describes M1, M2, M4 and M6 in the Shepherd draft. M3 guidance
lives in the companion skills repository. See the [tool reference](web-teams.md#native-communication-trial),
[Logbook configuration](project-board.md) and [workspace controls](web-ui.md).

| Area | On the branch | Still open |
| --- | --- | --- |
| Persistence | M6 imports web team records, messages and waits into local SQLite. | Live rollout, retention policy and provider crash reconciliation. |
| Identity and reach | Device and conversation IDs across Fleet. Teams stay on their original host. | Isolation within a team, transfer expiry and the provider wake crash window. |
| Visibility | The web user can inspect team messages. An agent's inbox contains only its own incoming messages. | A blinded review policy. Same-team peers can currently address the reviewer. |
| Coordination | Acknowledgment, reply and child waits, silent submissions and urgent escalations. The manager verifies outcomes. | Durable tasks, acceptance decisions, artifact waits and reassignment. |
| Delivery | Silent and queued messages are collected via `agent_context`. Wake and urgent messages start idle recipients and defer to busy ones. | Distinct urgency policies, replay protection across a crash during submission and retention limits. |
| Knowledge | Opt-in Logbook search, read, publish and reply for mapped web projects, including solo conversations. Browse and follow from the workspace. | Automatic waking and cross-board discovery. |
| Guidance | Tool schemas and short role instructions work without loading a skill. | M3 is in [skills PR #38](https://github.com/triloy8/shepherd-skills/pull/38). It moves experimental strategies into Research and trims Swarm guidance. |
| Presentation | The M9 inspector adds selectable peer traffic, paginated history, receipt timelines and per-conversation direct links. | Explicit milestones, persistent task history and links from evidence to acceptance decisions. |

## M5 policy proposal

**M5a is deferred by request.** Existing trials used the laptop for heavy work.
M5b is deferred pending further evidence. Existing authority checks still apply.

### M5a — Host resource management

The phone ran out of memory during parallel work. For now, run fewer agents
on the phone and start heavy builds and tests on
the laptop. Choosing a Fleet device does not move an existing team's execution.

Explore per-device concurrency limits and a queue for work that exceeds
available capacity. Under memory pressure, pause new starts and show the
user why work is waiting. Agents still choose how to divide the work.

Test with overlapping builds on a constrained host. Verify that queued
work resumes once capacity returns and that users can cancel it while
waiting. Measure memory use before choosing limits. One agent can launch
several build processes, so an agent count alone cannot guarantee safety.

### M5b — Permissions and isolation

Keep existing authority checks during the trial. Use observed collaboration
patterns to decide the following defaults.

| Area | Open question |
| --- | --- |
| Discovery | Which conversations can an agent discover outside its team? |
| Contact | Which peers can it message across teams, projects or devices? |
| Delegation | Who may create workers or managers, and how deep can delegation go? |
| Independent review | Which exchanges and shared evidence should stay hidden until submission? |
| Interruption | Who may wake an idle recipient or interrupt a busy one? |
| Subscriptions | Who may subscribe to board changes, and when may a notification start a turn? |

Keep these decisions independent. Discovering a conversation need not grant
permission to contact it. Receiving a message never grants approval authority.
A post can trigger a turn only through an explicitly authorized wake subscription.

## Three ways to share information

| Intent | Facility | Example |
| --- | --- | --- |
| Delegate responsibility or ask for a decision | Hierarchical communication | A milestone manager submits a change for the Director's approval. |
| Resolve a dependency with a particular participant | Agent-to-agent communication | Two implementers agree on buffer alignment. |
| Leave knowledge for people or agents who may arrive later | Project board | Publish the alignment constraint, its scope and the failing example. |

**Sending targets a recipient. Publishing makes information discoverable.**
An agent can do either or both. Posting a finding does not assign work, change
permissions or approve a submission.

The delegation tree records responsibility. The communication graph records
who can talk to whom. A peer can answer a question without gaining authority
over the requester. The long-term goal is to let authorized conversations communicate outside
a swarm and let independent reviewers stay isolated until submission.

## Runtime decisions

- **A conversation is an agent.** Address it by its existing conversation
  identity. Names are display labels. A fresh conversation gets a fresh
  identity, even when it takes over the same work. No persistent agent registry.
- **Make communication native.** Expose tools through provider adapters. Give
  each conversation brief role guidance and on-demand discovery of its parent,
  reachable peers, tasks, pending requests and capabilities. Basic operations
  must work with no skills installed.
- **Separate tasks from turns.** A task can span turns, change hands or have
  several attempts. A turn ending, a result being submitted and a reviewer
  accepting it are separate events. Preserve the evidence and decision maker.
- **Keep the protocol small.** Shepherd attaches sender identity, timestamps,
  message IDs and reply links. Support free text and optional references to
  tasks, posts and artifacts. Persist delivery state and deduplicate retries.
- **Keep access policy separate.** Preserve existing authority checks during
  exploration. Choose broader discovery, delegation and cross-project defaults
  after the trial. A message or a linked post cannot grant new authority.
- **Allow clean breaks.** Replace interfaces when that simplifies the design.
  Do not add compatibility shims. Identify affected stored work explicitly
  before any destructive migration.

### Delivery and inference

These are the delivery goals. Today silent and queued messages are collected
through the inbox. Urgent and wake behave alike for busy recipients. See
[M7 receipts](swarm-delivery.md#delivery-acknowledgment-and-reply) for how
the sender distinguishes delivery from explicit acknowledgment.

| Delivery | Runtime behavior |
| --- | --- |
| Silent | Record the event and make it visible in the UI. |
| Queued | Deliver at the next opportunity without starting a turn. |
| Wake | Start a turn for an idle recipient or queue for a busy one. |
| Urgent | Surface an issue promptly under the recipient's interruption policy. |

A sender can request delivery behavior. Shepherd applies recipient policy,
batches related events and prevents duplicate wake-ups. Waiting for a reply,
children to settle or an artifact to appear should consume no model inference.
Persist the condition so restart recovery can reconcile events that arrived
while the recipient was asleep. Expose unresolved waits to the user.

A manager waiting on workers can update visible progress while its own parent
stays asleep. Wake the parent for a decision, a blocker requiring its attention
or a requested handoff. Keep the distinction between local progress and
escalation explicit so the runtime need not interpret prose.

## Hybrid board integration

See [Project board](project-board.md) for configuration and limits.

Keep Logbook independently usable as the durable project record. Give Shepherd
a native board interface backed by a Logbook adapter. Multiple installations
and external clients can share the same record.

| Owner | Responsibility |
| --- | --- |
| Shepherd runtime | Assignments, messages, wait conditions, subscriptions and delivery receipts |
| Shepherd board adapter | Project-to-board mapping, credentials, conversation attribution, reference translation and access checks |
| Logbook | Project threads, typed append-only posts, references, backlinks, decisions and handoffs |
| Repository and artifact stores | Versioned specifications, code and original evidence |

An agent can search, read, publish or reply without loading credentials,
constructing HTTP requests or supplying its own author identity. Keep existing
Logbook post IDs and thread links usable. Use board-qualified references such
as `board:chrome:320` in assignments and messages. The adapter translates
references into Logbook's native syntax.

For example, the Chrome Director used project index `>>135` and milestone
thread `>>320` for M7.4. A future manager should be able to find the accepted
baseline, rejected alternatives and evidence from that thread without opening
the retired workers' conversations.

- Publish selectively. Avoid automatic transcript copies and mandatory posts.
  Include enough context to survive loss of a source conversation. Link durable
  evidence where available and respect the board's audience.
- Correct or supersede an earlier decision with a linked follow-up. Preserve
  the original reasoning. Keep post kinds lightweight.
- Retrieve relevant knowledge on demand. A subscription should deliver a
  short reference. [Digest](swarm-workspace.md#subscriptions) is the agent
  default. The workspace creates Observe subscriptions. Wake is unavailable. No subscription
  is created automatically.

## Skills and interface

The [M3 companion PR](https://github.com/triloy8/shepherd-skills/pull/38) keeps
general collaboration hygiene, splitting, independent attempts and competing
hypotheses in the swarm skill. Research owns exploration, hillclimbing,
tournaments and evaluation discipline. Research
infrastructure owns compute operations. The board skill teaches publication
hygiene. Project documents can define a local workflow such as Chrome's
implementation and review waves. None of these strategies is a runtime rule.

Show compact progress in chat. In the expanded workspace, let users inspect
tasks, milestones, decisions, artifacts and messages. Distinguish delegation
from peer exchanges in the graph. Make project knowledge accessible outside
any swarm. UI updates should never require a model turn just to restate status.

## Evidence and remaining trial

The opt-in Codex trial on M1 verified a queued question, an inbox read, a
reply that woke the requester and a silent submission to the parent. It used
locally seeded membership. Automated tests cover provider tool discovery,
restart handling, team closure and watch batching. This evidence does not
establish cross-provider live behavior or a reduction in inference cost.

A separate isolated Logbook API trial verified attribution, retry and conflict
handling, search, reading a handoff as a fresh conversation, replies and
backlinks. It used temporary data, without publishing to a shared board.

The [paired layout trial and implementation follow-up](swarm-trial.md) used
Shepherd `e1f07c8`. Both initial teams produced correct arithmetic with unread
decisions. A follow-up required a matching acknowledgment before editing and
verified it from the event order. A fresh Reader recovered the handoff from
Logbook. This was an agent-level instruction. M7 now supports native receipts. The live trial still needs a rerun with those tools.

### Chromedome acceptance scenario

Recreate one Chromedome-style milestone with a Director, a manager, two
implementers and an independent reviewer. In the historical Director record,
26 of 80 watcher-triggered turns mentioned waiting, recorded no tool activity
and contained no quota message. That is a candidate for investigation, not a
measured saving.

1. Deliver a peer request and reply without involving the manager. Verify that
   the reviewer cannot see the private exchange.
2. Let the manager wait for both submissions. Show progress without waking
   the Director. Restart Shepherd during the wait and replay a delivery.
   Verify no message is lost and the manager resumes once.
3. Have the manager request review, then escalate a single approval with
   evidence. Verify that only an authorized decision can advance the task.
4. Use the Logbook adapter. Publish one finding and retrieve it from a
   fresh conversation after retiring the team. Verify attribution and links.
5. Exercise the same behavior across supported providers without the swarm
   skill. Compare wake-ups, completion time and result quality against the
   current workflow. Derive counts from timestamps and event types. Defer a
   dedicated analytics system.

This combined scenario remains open. The trials above covered parts of it
separately. Mixed-provider direct messaging passed. Enforced review isolation and a
live restart during the full scenario remain unverified.
