# Swarm communication and project knowledge

**Design decision · 2026-12-31** · [M1 communication](web-teams.md#native-communication-trial), the [M2 board adapter](project-board.md) and [M4 workspace](web-ui.md)
are on [PR #161](https://github.com/triloy8/shepherd/pull/161). This record
separates the intended design from what the branch implements. It does not
describe which version a particular device is running.

Shepherd should let agents organize their own work. The runtime delivers
messages, tracks commitments and resumes work. Agents decide whom to consult,
how to divide a problem, what evidence to trust and what deserves publication.

## Implementation boundaries

| Area | On the branch | Still open |
| --- | --- | --- |
| Identity and reach | Existing conversation IDs on one web host. Active parents, children and peers can exchange messages. | Explicit links outside teams, isolation within a team and cross-device routing. |
| Visibility | The web user can inspect team messages. An agent's inbox contains only its own incoming messages. | A blinded review policy. Same-team peers can currently address the reviewer. |
| Coordination | Reply and child waits, silent submissions and urgent escalations. The manager verifies outcomes. | Durable tasks, acceptance decisions, artifact waits and reassignment. |
| Delivery | Silent and queued messages are collected via `agent_context`. Wake and urgent messages start idle recipients and defer to busy ones. | Distinct urgency policies, replay protection across a crash during submission and retention limits. |
| Knowledge | Opt-in Logbook search, read, publish and reply for mapped web projects, including solo conversations. | Subscriptions, change cursors for notifications and board UI. |
| Guidance | Tool schemas and short role instructions work without loading a skill. | M3 is in [skills PR #38](https://github.com/triloy8/shepherd-skills/pull/38). It moves experimental strategies into Research and trims Swarm guidance. |
| Presentation | M4 adds a chat shortcut, recent peer links and assignment cards grouped by manager. Communication shows messages and waits. | Explicit milestones, persistent task history and links from evidence to acceptance decisions. |

## M5 policy proposal

**M5a is deferred by request.** M3 and M4 proceed without resource controls.
M5b remains open pending trial evidence. Existing authority checks still apply.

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
Board publication alone should never start a turn.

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
  short reference, queued by default. Verify Logbook's change-feed and recovery
  capabilities before choosing how to implement subscriptions.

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

The [paired layout trial](swarm-trial.md) exercises one small dependency and
a simulated budget decision before the full acceptance scenario.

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

Start with delivery, waits, submissions and a minimal inspector. Use the trial
to choose permission defaults, resource limits and subscription behavior
before expanding the interface. Treat the M1 tool names and snapshot format as experimental.
