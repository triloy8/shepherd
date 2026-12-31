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
