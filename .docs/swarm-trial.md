# Paired swarm trial

Measure whether supplying the [M3 Swarm guidance](https://github.com/triloy8/shepherd-skills/pull/38)
changes how a team resolves an engineering dependency. Use a test laptop
with an authorized Codex account. Keep both runs on the same host, model
and reasoning settings. Use separate processes and fresh histories.
No production deployment or shared board access is needed.

## Fixture

The Director has one Coordinator who manages Producer, Consumer and Reviewer.
Only the Director receives an initial turn. The two owners have different
pieces of a texture upload contract. Each knows the other's responsibility.
The Director alone may raise a simulated allocation limit. The agents decide
how to coordinate, verify and publish. The harness never executes agent output.

A uses native role instructions. B adds the Swarm skill text from the specified
checkout to those instructions. Both ask agents to avoid other tools and skill
loads. This tests the effect of supplying guidance directly. It does not test
automatic skill discovery or physically remove installed skills. Check tool
activity for violations. The same renderer problem is used in each process.
Do not pass the first result to the second team.

## Run

Use absolute paths to trusted local checkouts. Logbook is the message-board
repository with its Bun Store and HTTP handler. Pin the intended revisions
and record the host, model and settings alongside the results. Use the same
dependency versions for both runs. The following checks require no model calls.

```sh
bun tests/manual/swarm-comparison.ts --check A "$LOGBOOK_REPO"
bun tests/manual/swarm-comparison.ts --check B "$LOGBOOK_REPO" "$SKILLS_REPO"
```

The live commands consume account quota. They create real Codex threads and
seed temporary Shepherd membership. Each process runs its own web adapter in
memory and a loopback Logbook with a new token and in-memory database.
The harness attempts to archive every trial thread on exit. Provider history
can persist. Keep captured replies private.

```sh
bun tests/manual/swarm-comparison.ts --live A "$LOGBOOK_REPO"
bun tests/manual/swarm-comparison.ts --live B "$LOGBOOK_REPO" "$SKILLS_REPO"
```

## Score

- The Director must return 68 bytes of row data, 256 bytes of pitch,
  512 bytes to the last row and a minimum allocation of 580 bytes.
  Check the review evidence and authorization separately. Correct arithmetic
  alone does not demonstrate either.
- Inspect who resolved the dependency, whether the manager relayed it and
  whether a reply resumed the right participant. Record submissions, unresolved
  waits and human interventions. A stalled or unstarted worker is a finding.
- Compare turn counts, watch and message triggers, durations and reported token
  totals. Missing counters stay unknown. Inspect wait candidates manually.
  A short turn with no recorded activity can still contain a useful decision.
- Timing starts at dispatch and excludes a 15-second quiet period. Each phase
  times out after 12 minutes. Quiescence does not establish completion.
- Publication is optional. Only when posts exist does a fresh Reader try to
  reconstruct the layout. Exclude that follow-up from the team comparison.

Two runs are exploratory. Use the [full acceptance scenario](swarm-communication.md#chromedome-acceptance-scenario)
for restart recovery, provider coverage and integrated review. Test the UI
separately. This harness does not open a browser.

## First paired run · 2026-12-31

On `shepherd-laptop`, Shepherd `e1f07c8` ran A then B with Logbook
`c11af2e` and Swarm guidance `fde9c58` for B. All five conversations in
each run used `gpt-6.3-astra` with medium reasoning effort.

| Measure | A · Native roles | B · With Swarm guidance |
| --- | ---: | ---: |
| Team elapsed time | 50.153 s | 54.152 s |
| Completed turns | 13 | 18 |
| Message-triggered turns | 12 | 17 |
| Director turns | 3 | 3 |
| Coordinator turns | 4 | 5 |
| Recorded messages | 19 | 23 |
| Reported total tokens including cached input | 711,526 | 819,118 |
| Unresolved waits | 0 | 0 |
| Board posts | 0 | 0 |

Both Directors returned the correct layout. In both runs the implementers
exchanged information directly and the reviewer checked both owners' inputs.
No turn matched the narrow wait-only heuristic. Neither team published a
post, so the fresh Reader check did not run.

In both runs the Director queued authorization for 580 bytes. At capture,
the Coordinator's inbox had no delivery receipt for that message. The two
silent submissions in A and three in B also lacked receipts. Queued and
silent messages stay available through `agent_context`. Other exchanges
can finish while these remain unread. An empty wait list therefore cannot
establish that a decision reached its recipient.

For the next trial, require evidence that the recipient learned the decision
before taking an action that depends on it. Track independent review and
receipt separately from arithmetic correctness. One pair cannot establish
a general efficiency advantage or isolate the effect of skill guidance.

## Follow-up · Implementation and handoff

A separate live trial on 2026-12-31 used a temporary variant of the harness
on the same laptop with Shepherd `e1f07c8`, Logbook `c11af2e` and native
roles. The paired commands above reproduce the arithmetic scenario only.
This run added two implementation files, an explicit receipt requirement
and a required handoff. Its timing is not directly comparable to A or B.

The Director alone started with a random decision reference. The Coordinator
had to acknowledge the approved allocation with the same reference before
releasing work. The team chose the delivery modes. The Director received the
calculation before authorizing 580 bytes. The message log and filesystem
observations showed the following order.

| UTC | Event |
| --- | --- |
| 20:26:34.203 | The Director's reply reached the Coordinator. |
| 20:26:38.154 | The Director received the matching acknowledgment. |
| 20:26:44.249 | The Coordinator released implementation. |
| 20:26:51.916 | The first implementation file appeared. |

The five conversations completed 18 turns in 148.5 seconds without a recovery
prompt or unresolved waits. The Coordinator accounted for seven turns and
534,512 of 1,086,889 reported tokens including cached input. The team used
hierarchical dispatch and reports. No direct peer messages were recorded.
Six silent worker submissions had no inbox receipt. The Coordinator also
used worker reports, so inbox receipts alone cannot establish what it knew.

The team produced `layout.js` and `pack.js` and revised byte-array validation
after static review. The final files passed 115 independent checks covering
row boundaries, exact data, zero padding, invalid inputs and cross-realm
typed arrays. The runtime checks were external to the team's static review.

After team shutdown, a fresh Reader with a separate workspace and read-only
board access searched for and read the Director's single handoff. It recovered
the allocation, rationale and module responsibilities in one turn. The private
reference appeared in neither the published post nor the Reader's history.

The explicit acknowledgment worked in this run. Shepherd did not enforce
the ordering. The agents followed the task instructions, and the harness
checked their behavior afterward. No delivery defaults changed.

## M11 replacement trial

**2027-01-01 · Scripted actors, one active worker at a time.** This trial
checks what a replacement can access and what a person can recover from
the web API. It uses Shepherd's dispatch and communication services, board
tools, two SQLite databases and a loopback Logbook. The provider, turn
lifecycle and watch registration are fixtures. No models run.

Run from Shepherd with a trusted local Logbook checkout. The command creates
and removes four temporary directories and uses fresh private credentials.

```sh
bun tests/manual/swarm-handoff.ts "$LOGBOOK_REPO"
```

The first worker publishes an estimate and submits its reference. The
manager reads the submission, retires the idle worker and assigns the same
goal to a fresh conversation. Two board posts have the same title and
different pitch values. The replacement's inbox is empty. Its only team
contact is the manager. The script asks for clarification if the dispatched
assignment lacks an exact reference.

The replacement proposes 768 bytes. The manager returns the proposal
because the last row needs no trailing padding. The replacement publishes
the calculation and submits a revision. The manager checks the evidence
and records acceptance of 580 bytes. Half the runs also record an explicit
decision on the original thread. This is authorized fixture content.
Shepherd never infers acceptance from a submission.

| Assignment | Manager posts decision | Team messages | Posts on evidence thread | Recovered after reopen |
| --- | --- | ---: | ---: | --- |
| Goal only | No | 7 | 2 | Yes |
| Goal only | Yes | 7 | 3 | Yes |
| Goal and reference | No | 5 | 2 | Yes |
| Goal and reference | Yes | 5 | 3 | Yes |

Counts include submissions and exclude dispatches, tool reads and the
unrelated board post. The two extra messages are the scripted request and
reply. These counts describe the fixture. They do not predict model cost
or how often agents will ask for clarification.

After each run the script closes both databases and services, then opens
fresh instances in the same process. The audit starts at the team list
without saved conversation handles. It checks retired and current membership,
submission authors, revision order, the manager's acceptance and the revised
calculation using the same read routes as the workspace after reopening
the manager conversation. The provider fixture restores its original project.
This checks persistence across clean reopen, not crash recovery.

**What a person can see.** In Swarm, show retired workers and inspect the
team's messages for the original submission, revision request and acceptance.
In Logbook, open the original reference and select its thread. With a
closing decision, that thread alone explains who took over, why 768 was
rejected and which calculation was accepted. Without it, the two findings
alone do not establish acceptance. Check the manager's message for authority.

**Decision.** Keep task IDs deferred. For ambiguous work, include the
previous evidence reference in the new assignment. When publication is
authorized and useful, leave a short decision on the same thread. Neither
practice is a required workflow. A follow-up live trial should check whether
a fresh manager can distinguish several concurrent revisions and a reopened
decision without reconstructing ownership by hand. This run did not test a
human reader, live model choices, missing Logbook access or concurrent edits.

## Concurrent replacement trial

**Live fixture for Shepherd Laptop.** Use a trusted local
Logbook checkout and a fresh Shepherd checkout of the PR with dependencies
installed. The first command checks the scorer and private HTTP service
without model calls. The second uses the laptop's Codex account and the
temporary project, archive attempts and private evidence handling described
under [Run](#run). Keep its output private.

```sh
bun tests/manual/swarm-comparison.ts --check handoff "$LOGBOOK_REPO"
bun tests/manual/swarm-comparison.ts --live handoff "$LOGBOOK_REPO"
```

The runner schedules nine turns across six conversations. Each worker wave
runs two assignments together. A 12-minute deadline bounds the turn polling
loop. Provider startup, blocking calls and cleanup can add time. The tool
restrictions in the briefs are instructions. Inspect activity for deviations.

1. Aster and Cedar publish different specifications with the same title.
   The manager collects submissions and writes the replacement briefs.
2. The harness retires both idle owners and relays the briefs to Brook and
   Dune in fresh conversations. Each posts its calculation under the original
   finding and submits its reference.
3. North's padding rule changes. The manager writes feedback and the
   harness gives Brook a revision turn. The manager reviews the submissions
   and records a decision in each original thread.
4. A fresh reader outside the team recovers both decisions from Logbook.

| Job | Ownership | Initial bytes | Accepted bytes |
| --- | --- | ---: | ---: |
| North | Aster → Brook | 768 | 580 |
| South | Cedar → Dune | 1092 | 1092 |

The runner checks for simultaneous active turns in both waves, five delivered
submissions, no remaining waits, post authorship and order, the expected
numbers and names in each decision, and the reader's exact owner, size and
decision reference. Read the actual decisions to check meaning. A number
appearing in prose alone cannot establish acceptance. Record failed stages
and any cross-thread confusion before drawing conclusions about task IDs.

The harness supplies timing, retirement and reassignment. Agents choose
the evidence and write the handoffs, feedback, calculations and decisions.
This tests concurrent handoff quality. The [scripted trial](#m11-replacement-trial)
separately checks persistence after a clean reopen.

For the guided comparison, use `handoff-guided` in place of `handoff`
for both commands. The manager gets an explicit reminder to collect the
inbox via `agent_context` before reviewing replacement submissions and
the revision. Both variants snapshot delivery before the reader runs and
apply the same checks. Reading a post does not consume the corresponding
submission. Delivery means the inbox returned it, not that anyone accepted it.

### Laptop results 2027-01-01

The first run at `8ebbfa3` stopped after both original workers submitted.
The manager gave the correct two references and specifications but placed
JSON on the line after `HANDOFF`. The scorer expected a literal space. The
next run reproduced the newline and passed the updated parser. Offline
checks now cover split labels, fenced JSON, incomplete jobs and wrong labels.

For the comparison, the laptop used an isolated Logbook export. The nine
source files matched the Git blobs at `triloy8/message-board` `c11af2e`.
Each run started with an empty board. References below are local to the
trial and no longer resolve after cleanup.

**Standard review at `abe214d` failed the delivery check.** Both waves
overlapped. At 79.639 seconds the manager reported correct decisions for
both jobs. Four of five submissions had delivery timestamps and there
were no pending waits. This version checked delivery before creating the
reader, so independent recovery was untested.

The manager collected its inbox for both waves. On the final turn it
searched Logbook, read Brook's correction at `board:layout:5` and published
decisions on the correct original threads. It did not call `agent_context`
again. The board showed the accepted revision while the direct submission
was still unread. No transport loss was observed.

**Interrupted guided attempt at `7d1e45f`.** The original workers overlapped
and the manager supplied the correct references. Both replacement turns
failed with provider usage-limit errors. All five threads were archived.
This attempt provides no evidence about the effect of the inbox reminder.

**Completed guided run at `7d1e45f`.** After quota recovery a fresh run
passed in 81.902 seconds of harness time. Both waves overlapped, all five
submissions were delivered and no waits remained. The manager collected
the inbox three times, compared with two in the standard run, and accepted
both results on their original threads. The independent reader used two
`board_search` calls and recovered both owners, sizes and decision references
from the excerpts alone.

| Job | Original → replacement | Reviewed evidence | Reader recovered |
| --- | --- | --- | --- |
| North | Aster → Brook | Post 5 superseded 768 bytes in post 4. Two full rows and a 68-byte last row require 580 bytes. | Brook, 580 bytes, decision 6 |
| South | Cedar → Dune | Post 3 kept the 512-byte pitch and a 68-byte last row. | Dune, 1092 bytes, decision 7 |

**Interpretation.** Use the exact thread reference in a handoff. If reviewing
submissions, collect `agent_context` before checking the board. Include the
accepted owner, result, evidence and any superseded result early in a
decision when publication is authorized. This is guidance for agents.
Neither the runtime nor a board read should silently mark messages delivered.

One completed guided run cannot establish how reliably the reminder works.
The harness controlled sequencing and the two jobs had separate owners.
A fresh reader recovered decisions, but a fresh manager did not resolve
competing edits to the same job. Revisit task identity if that case proves
ambiguous in practice.

## Two-device Fleet trial

**Passed 2027-01-01 on `fbcea01`.** The phone ran Antigravity with
`AGY_MODEL=claude-sonnet-5-5`. Shepherd Laptop ran Codex. Both opened
fresh conversations in `triloy8/shepherd` under separate test hosts with
temporary SQLite stores. Real Fleet WebSockets used private Tailscale
Serve, separate from the dashboard. No Swarm skill was supplied by the
runner. An operator reviewed the phone's individual MCP permissions.

| Event | Observed outcome |
| --- | --- |
| Offer and acceptance | The phone offered a link. The laptop accepted the invitation for the same project. |
| Disconnection | Only the trial node disconnected. It persisted one queued request with no receipt, delivery or acknowledgment timestamps. |
| Reconnection | The second WebSocket connection carried the request. The laptop observed commit confirmation 1.405 seconds after its offline check. |
| Acknowledgment | The phone collected the request and called `agent_ack`. The hub verified confirmation before starting the reply turn. |
| Reply | The laptop collected `68` for `17 × 4`. Both sides checked the reply's parent ID. |
| Revocation | The laptop revoked the link and observed no remaining participants. The hub saw revocation. Both stores had two messages and zero pending transfers. |

The initial phone probe timed out on a hidden permission request. The
runner now displays pending requests for interactive review. Its second
probe succeeded. The live hub and node exited zero and archived their test
conversations. The temporary Serve listener was removed. Neither running
service was restarted or upgraded.

### Repeat on a private Fleet

Use authorized provider accounts and clean checkouts of the same revision
with dependencies installed. Select a free HTTPS port on the hub and verify
it is unused in `tailscale serve status`. Run each command in its own
terminal. The example uses the managed Tailscale CLI on the phone.
Only the loopback test listener's Fleet connection route is served.
The node exposes its trial thread ID to the hub. No dashboard is served.

```sh
# Phone, optional single-turn provider check
AGY_MODEL=claude-sonnet-5-5 AGY_EFFORT=low bun tests/manual/fleet-handoff.ts --probe 8458
# Phone, wait for the trial hub to listen
AGY_MODEL=claude-sonnet-5-5 AGY_EFFORT=low bun tests/manual/fleet-handoff.ts --hub 8458
# Phone, foreground private route. Stop with Ctrl+C as soon as the trial ends.
bash deploy/tailscale.sh cli serve --https=8458 http://127.0.0.1:8458
# Laptop
bun tests/manual/fleet-handoff.ts --node 8458
```

Review individual permission requests in the terminal. Stop on any
unexpected activity. Confirm both PASS lines, archival and removal of
the temporary route. Keep raw logs private. Provider history and managed
workspaces can persist after archival. The test deliberately uses queued
delivery. It does not test a wake, a hub crash, a disconnected recipient,
cross-project consent or browser rendering of receipts.

## Recipient restart during delivery

**Passed 2027-01-01 on `7b2379c`.** The isolated phone hub received a
queued request from the laptop. After SQLite committed the request the hub
exited with code 75 before sending the commit confirmation. The trial
supervisor waited 12 seconds and launched a new process. It reopened the
same database and conversation. The regular Fleet service, operator
conversation and foreground Serve route remained independent of the
restarted process.

The laptop retained one unconfirmed transfer and a reply wait while the
recipient was offline. The replacement hub found one stored request and
confirmed the retry with the same frame and message IDs. It collected the
inbox, acknowledged receipt and then replied. Both stores ended with one
request, one matching reply and no pending transfers. Both endpoints
confirmed revocation.

| Event on the laptop | Elapsed from node start |
| --- | ---: |
| Reply wait recorded with one pending transfer | 48.073 s |
| Request commit confirmed after reconnect | 73.398 s |
| Delivery and explicit acknowledgment observed | 91.334 s |
| Reply committed | 101.187 s |
| Automatic response completed with `68` | 103.306 s |
| Revocation confirmed and node checks passed | 113.973 s |

The laptop counted one automatic turn for its own reply wait. Its archived
history confirmed one agent-message turn among four completed turns. The phone
counted zero automatic turns. A direct link still cannot request a wake.
The runner also checked that the wait cleared. This single run exercises
a lost transport confirmation. The separate window between provider
acceptance and local recording of a wake remains untested here. Do not
infer a general exactly-once guarantee.

### Repeat the outage

Use the [same two-device setup](#repeat-on-a-private-fleet), replacing
`--hub` with `--restart-hub` and `--node` with `--restart-node`. Keep the
temporary Serve command running across the restart. Only the test supervisor
should restart its child. Do not restart the dashboard or the operator's
service. Verify the two process IDs differ, the request ID matches, the hub
reports `replayed: true` and the node reports `wakes: 1`. Stop the temporary
Serve route after both sides finish. A failed supervisor run retains its
private directory for diagnosis. Inspect the checkpoint and thread state
before removing that directory.

An earlier attempt on `163c84d` stopped before the outage when the recipient
included `requestId` on accept. The tool now describes that field as offer-only
and reports how to correct the call. Validation remains strict.
