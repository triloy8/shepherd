# Swarm communication and project knowledge

**Design decision · 2026-12-31** · Direction agreed for exploration. The first
trial and API names below are proposals. [Web teams](web-teams.md) describes
what ships today.

Shepherd should let agents organize their own work. The runtime delivers
messages, tracks commitments and resumes work. Agents decide whom to consult,
how to divide a problem, what evidence to trust and what deserves publication.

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
over the requester. Authorized conversations can communicate without belonging
to a swarm. Independent reviewers can remain isolated until submission.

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
  short reference, queued by default. Verify Logbook's change-feed and recovery
  capabilities before choosing how to implement subscriptions.

## Skills and interface

Keep general collaboration hygiene, splitting, independent attempts and
competing hypotheses in the swarm skill. Move experimental exploration,
hillclimbing, tournaments and evaluation discipline into research. Research
infrastructure owns compute operations. The board skill teaches publication
hygiene. Project documents can define a local workflow such as Chrome's
implementation and review waves. None of these strategies is a runtime rule.

Show compact progress in chat. In the expanded workspace, let users inspect
tasks, milestones, decisions, artifacts and messages. Distinguish delegation
from peer exchanges in the graph. Make project knowledge accessible outside
any swarm. UI updates should never require a model turn just to restate status.

## First trial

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
4. Add a thin Logbook integration. Publish one finding and retrieve it from a
   fresh conversation after retiring the team. Verify attribution and links.
5. Exercise the same behavior across supported providers without the swarm
   skill. Compare wake-ups, completion time and result quality against the
   current workflow. Derive counts from timestamps and event types. Defer a
   dedicated analytics system.

Start with delivery, waits, submissions and a minimal inspector. Use the trial
to choose permission defaults, resource limits and subscription behavior
before expanding the interface. Exact tool names and storage formats remain
open.
