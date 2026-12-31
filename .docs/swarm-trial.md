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
