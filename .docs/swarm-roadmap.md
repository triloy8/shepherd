# Shepherd Swarms — where we stand

**2027-01-02 · Deployment and planning snapshot.** Shepherd now provides native communication
infrastructure. Agents retain the freedom to organise their work. The trials
support that division of responsibility, particularly the experiment where
a small change in inbox guidance improved a handoff.

## 1. The architecture

| Layer | Responsibility |
| --- | --- |
| Shepherd | Communication, routing, persistence, delivery, recovery and permissions |
| Skills | Collaboration hygiene, strategies and domain-specific guidance |
| Agents | Planning, decomposition, coordination and decisions within their authority |
| Logbook | Durable project knowledge, evidence and decisions |
| UI | Observation, inspection and human intervention |

A conversation is addressed by device and thread ID. A replacement gets a
fresh address. There is no persistent agent identity, mandatory workflow,
hardcoded research methodology or compulsory task management.

The [architecture and protocol guide](swarm-communication.md) explains how
delegation, direct communication and project knowledge fit together.

## 2. What we’ve implemented

The core release is deployed. The next tracks are [resource awareness and
conversation alarms](swarm-resources.md) and the [workspace audit](web-workspace-audit.md).
See section 6 for installed revisions and outstanding PRs.

### M1 — Native communication

Two complementary communication patterns let agents coordinate.

```text
                  Manager
                 /       \
          Manager A     Manager B
           /     \          |
          A1     A2         B1
           ↔──────↔──────────↔
```

**Hierarchical communication** establishes responsibility. Managers can
delegate to workers and sub-managers, receive submissions and escalations,
wait for children, receive completion notifications, retire workers and
bring in replacements.

**Agent-to-agent communication** lets reachable peers discover one another,
send direct messages, request an answer, correlate replies, acknowledge
receipt and register waits that resume automatically. The diagram shows
possible exchanges subject to the participants’ access. M7 and M8 extend
these patterns with durable receipts and links beyond the team.

Agents discover [native tools](web-teams.md#native-communication-trial)
through runtime instructions, tool schemas and `agent_context`. They can
communicate without loading a skill.

### M2 — Native Logbook integration

| Tool | Purpose |
| --- | --- |
| `board_search` | Find relevant project knowledge |
| `board_read` | Retrieve evidence |
| `board_publish` | Publish durable findings |
| `board_reply` | Continue discussions |

[Logbook](project-board.md) is available to solo conversations and swarms.
The host controls project mapping, credentials and write access. Agents
choose which authorized findings to publish. Private exchanges stay private
by default.

### M3 — Skills restructuring

The [skills update](https://github.com/triloy8/shepherd-skills/pull/38)
simplifies Swarm. General collaboration strategies stay in Swarm. Experiment
design and research strategies move into Research. Shepherd handles delivery
and recovery. The skills explain when to check the inbox, acknowledge
decisions, establish direct contact and leave evidence for a successor.

Both hosts have the updated skills installed.

### M4 — Swarm interface

The [team interface](web-teams.md) exposes the hierarchy, individual
assignments and activity. Users can navigate between managers and workers,
inspect workers in read-only views, handle approvals and revisit retired
workers’ history.

### M5 — Resource management and permissions

**M5a is active** and starts with provider quota awareness. M5b remains
deferred for broader permissions and isolation. Existing authorization checks remain in force.
Sections 4B and 4C describe the open questions.

### M6 — SQLite persistence

Reliable coordination needs enough local state to recover after a restart.
Each installation uses Bun’s integrated SQLite driver and a local
`shepherd.db`. The alarm branch upgrades schema 6 to **version 8**.
Older binaries cannot open v8. Keep a verified pre-upgrade backup and
reconcile new dispatches before any rollback.

- Swarm membership, assignments and dispatch receipts
- Messages, replies, acknowledgments and waits
- Direct conversation links and pending cross-device transfers
- Board subscriptions, cursors and pending references
- [One-shot conversation alarms](web-teams.md#conversation-alarms) and dispatch receipts on the alarm branch

The [storage guide](swarm-storage.md) describes migration from web team JSON.
Provider histories remain separate and Logbook owns its posts. No external
database service or shared Fleet database is required.

### M7 — Delivery guarantees

Experiments with agents proceeding before receiving decisions showed why
the [delivery protocol](swarm-delivery.md) needs distinct states.

| State | Meaning |
| --- | --- |
| Sent | Shepherd committed the message at the origin. |
| Received | The destination committed it. This may coincide with sending locally. |
| Delivered | The recipient collected it or the provider accepted a turn containing it. |
| Acknowledged | The recipient used `agent_ack` or supplied a qualifying reply. |
| Replied | The recipient answered the original request. |
| Accepted | An authorized agent or human made a separate decision to accept the work. |

A reply can say “no” and still acknowledge receipt. Human approvals remain
with the authorized person. A sender can wait asynchronously for the
particular signal it needs.

### M8 — Communication across teams, projects, devices and providers

Conversations can communicate within a swarm, across swarms, between
independent conversations, across projects with explicit consent, across
devices and across model providers.

```text
Phone                              Laptop
──────────────────                 ──────────────────
Antigravity                        Codex
Conversation A                     Conversation B
       │                                  │
       └──────── Shepherd Fleet ──────────┘
                  Tailscale
```

[Direct links](web-teams.md#direct-conversation-links) support invitation,
acceptance and revocation. Each device owns its local state and persists
outbound transfers through temporary disconnections. The hub relays frames
without maintaining a separate queue.

A direct link grants contact only. It cannot arbitrarily wake another agent.
A conversation can register its own wait and resume when the condition is
met. Teams still run on their original host.

### M9 — Communication workspace

The [workspace](swarm-workspace.md) makes coordination inspectable without
consuming an agent’s inbox.

- Select a peer edge on the graph and browse paged exchange history.
- Follow a request to its replies and inspect delivery and acknowledgment times.
- Inspect waits, direct links, pending transfers and retry information.
- Navigate back to conversations with the manager’s draft intact.

### M10 — Logbook explorer and subscriptions

Users can search and browse threads, filter post kinds, read posts and
backlinks, navigate references and follow boards, threads, authors or post
kinds. Following is opt-in.

| Subscription mode | Behaviour | Starts a turn |
| --- | --- | --- |
| Observe | Updates the workspace | No |
| Digest | Returns references on the next `agent_context` call | No |
| Notify | Holds references for explicit collection | No |
| Wake | Deferred | Unavailable |

Agents use `board_subscribe`, `board_subscriptions` and `board_unsubscribe`.
[Subscriptions](swarm-workspace.md#subscriptions) begin at the current board
tip. Checks run on demand with persistent cursors, deduplication and up to
20 posts per page. There is no background polling or automatic dispatch.

### M11 — Native task management

**Evaluated and intentionally deferred.** We tested whether assignments
need an independent, persistent identity. Messages, assignments and Logbook
handled worker replacement, concurrent assignments, rejected submissions,
revised requirements, evidence preservation and recovery by a fresh agent
in the tested scenarios.

The trials gave us insufficient reason to introduce another mandatory
abstraction. The [candidate task model](swarm-workspace.md#m11-decide-whether-a-task-needs-its-own-identity)
remains available if continuity becomes a recurring problem.

## 3. What we’ve actually verified

| Experiment | Result |
| --- | --- |
| Native roles versus Swarm skill | Both produced correct solutions |
| Explicit acknowledgment before action | Passed |
| Fresh agent recovering Logbook knowledge | Passed |
| SQLite migration and persistence | Passed in fixtures |
| Four scripted replacement scenarios | Passed |
| Live concurrent worker replacement | Passed with inbox guidance |
| Independent reader recovering decisions | Passed |
| Cross-device, mixed-provider communication | Passed |
| Offline sender and reconnection | Passed |
| Recipient hub restart during delivery | Passed |
| Duplicate request prevention during replay | One stored request in the restart trial |
| Automatic wake during restart | Exactly one observed for the sender’s reply wait |
| Automated test suite | **1,003 passed** at `7b2379c` |
| Production UI build | **Passed** on the laptop |

The most interesting finding was that an agent could reach the correct
decision through Logbook while leaving a direct submission unread. With
a small reminder to check the inbox, the subsequent completed run collected
all submissions. This supports keeping behavioural guidance in skills.
One successful repeat leaves the size of the effect uncertain.

### Trial details and limits

| Evidence | Result and limit |
| --- | --- |
| [Paired laptop runs](swarm-trial.md) | Both layouts were correct. Unread approvals prompted a follow-up with acknowledgement before editing. A separate reader recovered the result. |
| [Scripted handoffs](swarm-trial.md#m11-replacement-trial) | Four cases survived reopening. Exact evidence references reduced one fixture from seven messages to five. Recording the closing decision mattered for recovery. |
| [Concurrent live replacements](swarm-trial.md#concurrent-replacement-trial) | The standard run found both decisions with four of five submissions delivered. Reading the board bypassed one inbox item. After a quota interruption, the completed guided run delivered five of five in 81.902 seconds with no waits left. An independent reader recovered both outcomes in two searches. This is a small sample. |
| [Live Fleet](swarm-trial.md#two-device-fleet-trial) | Phone Claude Sonnet via Antigravity and laptop Codex exercised contact, sender disconnection, reconnect, acknowledgement before reply and revocation. |
| [Recipient restart](swarm-trial.md#recipient-restart-during-delivery) | After commit and lost confirmation, replay stored one request. The sender resumed once on its own reply wait. A crash after provider acceptance and before local recording can still repeat a wake. |
| Automated checks | At `7b2379c`, 1,003 tests passed alongside server and contract checks. The companion skill check passed nine assertions. These checks cover specific revisions. |
| [Production UI build](https://github.com/triloy8/shepherd/pull/161#issuecomment-8301159193) | Laptop build at `90ef2a1` passed after phone memory pressure. All 135 files matched over HTTP. Vite warned about large chunks. The test-only follow-up at `7362a7c` covered the Swarm flow in Firefox at 320, 390, 1440 and 1920 px, narrow Direct links and mock Logbook layouts, and 12 asset/render tests. |

## 4. What’s missing

### A. Reliability edge cases

The restart trial covered a lost confirmation after the receiving database
committed a request. Another failure can occur when a provider accepts a
wake and Shepherd crashes before recording that acceptance. Recovery may
dispatch the wake again. **Universal exactly-once execution remains unproven.**

- Inject a crash in that window and compare provider turns with local receipts.
- Combine simultaneous endpoint failures, a hub restart and delayed receipts.
  Compare the UI with agent tools after reconnection. Include a live
  cross-project exchange across devices.
- Decide expiration and retention rules for old messages, subscriptions and
  unreachable transfers. Preserve pending waits, replay protection and a
  visible reason when delivery becomes impossible.
- Verify the next hub upgrade with an independent recovery route. Repeat the
  private migration rehearsal for future storage changes.

### B. Resource awareness — M5a

The phone crash under memory pressure and recent provider quota consumption
illustrate two different constraints. A laptop may have memory to spare
while its provider has little usage remaining.

**M5a is open.** Give an agent a read-only view of its provider’s shared
allowance first. Then test one-shot conversation alarms with an optional
allowance condition. An alarm wakes
the host to check eligibility before any model turn begins. See the
[M5a design and acceptance tests](swarm-resources.md).

Add available RAM, system pressure and active turns where measurable.
Mark stale or missing readings explicitly. Give managers enough context
to suggest a better device for an assignment.

Compare those signals with real failures before considering optional
concurrency budgets. One agent can launch several build processes. Agent
count alone is a poor measure of memory demand. For now, keep phone
concurrency low and run heavy builds and tests on the laptop.

### C. Permissions — M5b

Membership, project boundaries, link consent and approval controls provide
the foundation. Preserve agent freedom within those boundaries while
gathering examples that call for finer control.

- Who can discover a conversation and who can initiate contact?
- Who can wake an idle agent or interrupt a busy one?
- Who can publish to shared knowledge?
- Can users grant access temporarily or revoke individual capabilities?
- Can managers delegate specific authority to a worker?
- What should independent reviewers be unable to see until submission?

Keep these decisions independent. For example, permission to contact a
reviewer conveys no right to inspect their history or approve their work.
See the [M5 policy proposal](swarm-communication.md#m5-policy-proposal).

### D. Automatic board subscriptions

Following already works on demand. **Automatic waking remains disabled.**
A post that starts a model turn introduces usage costs and the possibility
that agents responding to one another create a loop.

Before enabling Wake, decide who can opt in, how to pause a subscription,
how to suppress loops and repeated notifications, how to group a large
backlog after downtime and how to budget model usage. Test a burst of
replies, a disconnected subscriber and a busy recipient. Verify that
pausing or revoking access prevents further dispatch.

### E. Task management

Revisit tasks if real handoffs repeatedly lose track of ownership,
conflicting revisions, reopened decisions or long-running responsibilities.
An example would be two replacements editing different revisions after
the original manager has gone away, with no reliable way to tell which
revision was accepted.

Compare the same incident with and without a minimal optional work record.
Give the work a stable ID, an owner, a goal, a state and evidence references.
Keep a history of reassignment and closure. Let agents define the rest.
The test is whether a fresh reader can recover responsibility and the
accepted revision after restart. Scheduling is a separate decision.

### F. Interface improvements

A unified view across conversations and devices could make existing
capabilities easier to use. This is a proposed arrangement.

```text
Workspace
├── Conversations
├── Swarms
├── Communication
│   ├── Active exchanges
│   ├── Waiting conversations
│   ├── Pending acknowledgments
│   └── Cross-device links
├── Knowledge
│   ├── Logbook
│   ├── Decisions
│   └── Subscriptions
└── Devices
    ├── Phone
    ├── Laptop
    └── Desktop
```

The [Section F proposal](swarm-workspace-plan.md) starts with a smaller
question. Can someone returning to chat distinguish a decision they owe
from an agent waiting for a peer, see which devices are reachable and
inspect the evidence without losing their draft? The existing production
build covers the current interface. This unified view remains future work.

## 5. Where we should go next

### Phase 1 — Ship what we have

- [x] Review and merge [Shepherd #161](https://github.com/triloy8/shepherd/pull/161)
  and [Skills #38](https://github.com/triloy8/shepherd-skills/pull/38).
- [x] Complete the production UI build on the laptop.
- [x] Rehearse migration and restore private copies. The phone copy contained
  45 teams, 192 members and 314 dispatches. The laptop had no legacy records.
  See [storage recovery](swarm-storage.md) before considering a rollback.
- [x] Upgrade both devices and install the skills. Verify the live hub database,
  original teams, communication snapshot, 135 UI files and Fleet reconnection.
- [ ] Verify a graceful upgrade with the restart fixes and repeat the live
  request, acknowledgment, reply and wait checks on the deployed pair.

**Incident.** During the first rollout the old hub stopped serving requests
but shutdown did not complete. The recovery script timed out stopping the
supervisor. A manual stop/start restored service. SQLite v6 integrity checks
passed and all original team IDs were present. The exact blocking operation
remains unknown. Plan the next upgrade with independent access to the hub.
The running supervisor needs a full stop/start to load changes to its script.

### Phase 2 — Use it for real work

Run ordinary engineering projects, ambitious research experiments and longer
creative swarms. Observe where coordination becomes expensive or confusing.
Compare time spent finding decisions, repeated messages, missed submissions
and unnecessary wakes without collecting private transcripts.

Revisit a workload on the scale of *Chromedome Director’s Cut*. Begin with
a bounded laptop-led run. Replace a worker, interrupt a connection and ask
a fresh reader to find the accepted revision. Use the same handoff to
evaluate the proposed workspace and identify where the protocol falls short.

### Phase 3 — Resource-aware coordination

A future manager might decide to keep coordination on the phone, send
compilation and testing to the laptop and use another available provider
for independent review.

That requires separate decisions about capacity reporting, cross-device
delegation and worker placement. Cross-device communication works today.
Automatic distribution of swarm workers across devices remains future work.
Start M5a alongside Phase 2 with read-only quota snapshots and a
[Details link to Usage & limits](web-workspace-audit.md). Prototype alarms
with fixtures while the durable wake path is tested separately.

### Phase 4 — Evolve from evidence

Use incidents from real work to decide whether richer permissions,
automatic subscriptions, persistent task identities or scheduling would
help. For each proposal, record the failure, try the smallest intervention
and repeat the scenario. Keep successful collaboration patterns available
as guidance so agents can choose their own methods.

## 6. Current project status

| Component | Status at the snapshot |
| --- | --- |
| [Shepherd PR #161](https://github.com/triloy8/shepherd/pull/161) | Merged. Phone hub and laptop running `bd8bcba`. |
| [Skills PR #38](https://github.com/triloy8/shepherd-skills/pull/38) | Merged. Installed at `0665096` on both hosts. |
| [Restart reliability #162](https://github.com/triloy8/shepherd/pull/162) | Draft tested in isolation. Live upgrade pending. |
| [Chat cleanup #163](https://github.com/triloy8/shepherd/pull/163) | Draft removes both redundant transcript shortcuts. |
| [M5a](swarm-resources.md) and [Section F](swarm-workspace-plan.md) | Resource snapshots and conditional alarms are in draft PRs #165 and #166. Human controls are next. |

Shepherd is approaching a general-purpose collaboration layer that works
across providers, devices, hierarchies and methodologies. The opportunity
is to make coordination effortless across machines while keeping Shepherd
thin enough for agents to invent their own ways of working.

Update this snapshot when a release, trial or decision changes the plan.
Keep detailed evidence in the [trial log](swarm-trial.md) and protocol
criteria in the [implementation roadmap](swarm-communication.md#implementation-roadmap).
