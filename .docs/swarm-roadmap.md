# Shepherd swarms · Delivery and next steps

**2027-01-02 · Draft branch snapshot.** [Shepherd #161](https://github.com/triloy8/shepherd/pull/161)
at `7362a7c` and [shepherd-skills #38](https://github.com/triloy8/shepherd-skills/pull/38)
at `9796d7e` were open drafts. The production UI build passed. Deployment,
installation of the companion skills and the [Section F workspace](swarm-workspace-plan.md)
are separate work. Check each running host before relying on a feature.

## What changed

A manager can now delegate a piece of work, let two workers compare findings
directly, wait for a reply and inspect the evidence before accepting the result.
A solo conversation can use the same messaging tools with an agreed contact on
another device. If someone takes over, they get a new conversation address.
A handoff can point them to the exact evidence and a decision in Logbook.
The team chooses how much of that workflow to use.

Shepherd owns addressing, authorization, delivery, waits, recovery and local
coordination state. Tool schemas, role instructions and `agent_context` tell an
agent what it can do now. Skills teach habits such as checking the inbox before
closing work. Agents choose strategy, decomposition, review and when to publish.
The UI lets a person inspect progress and intervene. A conversation is addressed
by device and thread ID. There is no permanent agent identity, compulsory task
record or provider-specific collaboration method.

## What landed on the drafts

| Milestone | Capability and boundary |
| --- | --- |
| M1 · Native communication | [Managers, sub-managers and workers](web-teams.md#native-communication-trial) can assign, submit, escalate, report, wait for children and replace workers. Peers can exchange messages, requests and replies directly. |
| M2 · Project knowledge | Solo conversations and teams can search and read a [mapped Logbook](project-board.md). Publishing and replying require write access. Private exchanges stay private unless someone deliberately shares an authorized finding. |
| M3 · Guidance | The [skills draft](https://github.com/triloy8/shepherd-skills/pull/38) trims Swarm, moves research strategies into Research and describes inbox checks, links and handoffs. Shepherd exposes the tools independently. |
| M4 · Team UI | [Web teams](web-teams.md) expose hierarchy, read-only worker inspection, manager navigation and pending human decisions. |
| M5 · Deferred | [Host resource controls and broader isolation policy](swarm-communication.md#m5-policy-proposal) remain open. Existing authorization still applies. |
| M6 · Local persistence | Each installation uses Bun SQLite for web coordination. [Migration](swarm-storage.md) imports team JSON. Schema v6 includes subscription state. Provider histories and Logbook posts stay with their respective systems. |
| M7 · Receipts | [Messages and waits](swarm-delivery.md) distinguish submission, receipt, delivery, acknowledgement and reply. A sender can wait asynchronously. |
| M8a–c · Direct links | [Explicit contacts](web-teams.md#direct-conversation-links) span solo conversations, teams, projects, providers and Fleet devices. Each endpoint persists transfers. The hub routes them. Teams stay on their original host. |
| M9 · Inspection | [Communication](swarm-workspace.md) shows the roster, peer edges, paged exchanges, waits, receipts and transfers. Direct links have their own inspector. The manager keeps their draft. |
| M10 · Following knowledge | [Logbook](swarm-workspace.md#subscriptions) supports search, threads, backlinks and opt-in filters. Observe updates the workspace, Digest returns references in context and Notify holds them for explicit collection. Checks run on demand from the current tip, up to 20 posts per page. None wakes an agent. |
| M11 · Task experiment | [Replacement trials](swarm-trial.md#m11-replacement-trial) tested whether work survives a change of owner. Keep tasks agent-defined for now. No native scheduler or task table was added. |

### How to interpret an exchange

A sent request may still be queued. A remote receipt means the recipient host
committed it. Delivery means it reached a turn or inbox collection. An explicit
`agent_ack` or a reply can satisfy an acknowledgement wait. A reply can say
“no”. Only a separate review establishes acceptance of the work, and human
approval stays with the authorized person.

For direct contact, offer a link to a conversation, have the other side accept
and revoke it when appropriate. A link grants contact only. Direct traffic is
quiet. A sender who chose to wait can resume when the condition is met.
See the [delivery contract](swarm-delivery.md) for retry and access rules.

## What we verified

| Evidence | Result and limit |
| --- | --- |
| [Paired laptop runs](swarm-trial.md) | Both layouts were correct. Unread approvals prompted a follow-up with acknowledgement before editing. A separate reader recovered the result. |
| [Scripted handoffs](swarm-trial.md#m11-replacement-trial) | Four cases survived reopening. Exact evidence references reduced one fixture from seven messages to five. Recording the closing decision mattered for recovery. |
| [Concurrent live replacements](swarm-trial.md#concurrent-replacement-trial) | The standard run found both decisions with four of five submissions delivered. Reading the board bypassed one inbox item. After a quota interruption, the completed guided run delivered five of five in 81.902 seconds with no waits left. An independent reader recovered both outcomes in two searches. This is a small sample. |
| [Live Fleet](swarm-trial.md#two-device-fleet-trial) | Phone Claude Sonnet via Antigravity and laptop Codex exercised contact, sender disconnection, reconnect, acknowledgement before reply and revocation. |
| [Recipient restart](swarm-trial.md#recipient-restart-during-delivery) | After commit and lost confirmation, replay stored one request. The sender resumed once on its own reply wait. A crash after provider acceptance and before local recording can still repeat a wake. |
| Automated checks | At `7b2379c`, 1,003 tests passed alongside server and contract checks. The companion skill check passed nine assertions. These checks cover specific revisions. |
| [Production UI build](https://github.com/triloy8/shepherd/pull/161#issuecomment-8301159193) | Laptop build at `90ef2a1` passed after phone memory pressure. All 135 files matched over HTTP. Vite warned about large chunks. The test-only follow-up at `7362a7c` covered the Swarm flow in Firefox at 320, 390, 1440 and 1920 px, narrow Direct links and mock Logbook layouts, and 12 asset/render tests. |

## What remains

| Area | Next question and evidence needed |
| --- | --- |
| A · Reliability and storage | Rehearse recovery and rollback. Inject failure around provider acceptance, trace late receipts across reconnects and test combined cross-project, cross-device contact. Decide retention, expiry and pruning only after verifying pending waits and replay survive cleanup. |
| B · Resources | M5a stays deferred. Run heavier work on the laptop with modest concurrency. Compare host memory pressure, active turns and failures before proposing limits. Remote contact alone cannot place a worker on another host. |
| C · Permissions | M5b stays deferred. Test revocation and project boundaries. Document concrete cases requiring narrower capabilities or blinded review before adding policy. |
| D · Board delivery | Keep following opt-in and on demand. Revisit Wake only with an owner, pause control, deduplication, a wake budget and a downtime backlog rule. |
| E · Tasks | Reopen M11 if concurrent edits, reassignment or reopening after manager replacement repeatedly lose the identity of the work. Test the smallest optional record against the same handoffs first. |
| F · Workspace | [Prototype one cross-device workflow](swarm-workspace-plan.md). Can a person distinguish a decision they owe from an agent waiting for a peer, then reach the evidence and return to chat? |

## Recommended sequence

1. **Prepare the release.** Review both drafts. Follow [Before first start](swarm-storage.md#before-first-start)
   on isolated private copies from phone and laptop with writers stopped and live
   dispatch disabled in the rehearsal environment. Compare group IDs, revisions,
   retired workers, dispatches, waits and message counts without bodies. Test
   restoring the untouched snapshot. Older binaries reject v6 and there is no
   reverse importer. Record any writes that a rollback would lose.
2. **Design F in parallel.** Use a fixture with two devices and one human decision.
   Compare the existing path with the proposed path before expanding the API.
   Keep the production build result separate from the prototype.
3. **Roll out after approval.** Coordinate Fleet versions, verify backup and
   recovery, then check local and remote messaging, pending wakes, links and UI
   on each upgraded host. Startup may resume work. Install and verify the skills
   separately. Record the deployed revisions and any failures here.
4. **Try a real handoff.** Use a bounded laptop-led workload inspired by
   Chromedome Director’s Cut. Replace a worker, interrupt a connection and ask
   a fresh reader to find the accepted revision. Record missed decisions, extra
   messages, stale UI and host pressure without collecting private transcripts.
   Use the observed failures to prioritize A–E and decide how far F should go.

For protocol details and milestone criteria see the [implementation roadmap](swarm-communication.md#implementation-roadmap).
Update this snapshot when a release, trial or decision changes the recommended next step.
