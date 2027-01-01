# M6 · Local storage for coordination

**Next implementation milestone · planned 2027-01-01.** Start here after
the [roadmap](swarm-communication.md#implementation-roadmap). The current
web surface still uses JSON. This guide describes the planned migration. No database or conversion
command ships with this document.

## Why start here

Today each team has one JSON file. All messages and waits share another
snapshot. A single receipt rewrites the communication history. Each rename
replaces one file atomically, but membership, inbox and wake changes can span
files. A crash can leave those changes out of step.

Use one private SQLite database per Shepherd installation through
[Bun's built-in driver](https://bun.sh/docs/runtime/sqlite). No database
service, ORM or shared network file is needed. The proposed location is
`shepherd.db` under the existing absolute `SHEPHERD_SWARM_STATE_DIR`
(default `~/.shepherd/swarm-groups`). Keep provider histories, reasoning,
credentials, skill content, Logbook posts and artifacts in their own stores.
A conversation ID in a record identifies a participant for that exchange.
There is no independent agent registry.

## First changeset

1. Capture the existing behavior in temporary fixture tests. Include a closed
   team, a retired member, a sub-manager, a pending dispatch, a sent dispatch,
   an unread message, a delivered reply and both kinds of wait.
2. Define narrow operations for membership changes, dispatch receipts, inbox
   reads, delivery and wait resolution in the storage ports. Preserve revision
   checks and ordering. Exercise them against a temporary on-disk database
   that can be closed and reopened. Avoid loading all messages to deliver one.
3. Build the SQLite adapter and one-time importer. Compare the imported
   fixture with the old reader before changing startup. Keep the public
   M1 tools, web responses and visibility rules stable through this milestone.
4. Switch the web composition for hub and node together once recovery tests
   pass. Keep JSON reading confined to migration. Remove the old runtime
   writer. No dual writes, fallback reader or compatibility layer.

| Current seam | What to inspect |
| --- | --- |
| [SwarmStore](../server/ports/swarm_store.ts) and [AgentCommunicationStore](../server/ports/agent_communication_store.ts) | Revision checks and the whole-snapshot API to replace |
| [Group files](../server/storage/swarm_store.ts) and [communication snapshot](../server/storage/agent_communication_store.ts) | Input validation, filenames and existing sort order |
| [Membership](../server/core/surface/swarm_service.ts), [dispatch](../server/core/surface/swarm_manager_service.ts) and [delivery](../server/core/surface/agent_communication.ts) | Authority, state transitions and recovery |
| [Web configuration](../server/adapters/web/server.ts) and [composition](../server/surface_definitions.ts) | Directory selection, adapter creation and database lifetime |

Keep Bun imports in storage and wiring in composition. Follow the
[architecture boundaries](architecture.md#layers). Check server TypeScript
and the compiled binary path early, since the current server uses Node types.

## Data and transaction boundaries

These are logical records. Choose table names and indexes with the first
queries. Add a schema version from the first migration.

| Record | Invariant |
| --- | --- |
| Team and membership | Preserve group ID, revision, owner, role, assignment, lifecycle and retirement history. Reject stale writes. |
| Dispatch | Preserve the worker, retry key, pending or sent state and exact turn ID when known. A pending send may already have reached the provider. |
| Message | Preserve ID, route, body, kind, requested delivery, order, timestamps and reply link. A retry from the same sender with the same key returns the original result. Reject changed content. |
| Delivery receipt and wait | Preserve the recipient, delivery time, wait condition and matching request. Resolve a wait only for the right participant and condition. |
| Pending work | A committed delivery that still needs a provider turn must be discoverable after restart. A pending row or a query over durable state can provide this. |

For a matching reply, commit the message and enough information to resume
the waiter together. Once the recipient collects it or the provider accepts
the wake, commit the receipt and matching wait resolution together. Preserve
the immediate answer when the reply arrived before the wait.

Keep transactions short and synchronous. Send network requests and start
model turns outside them. A provider can accept a turn before Shepherd saves
the receipt. Reconcile available provider evidence before retrying uncertain
work and surface ambiguity. SQLite alone cannot guarantee exactly one model
turn. Evaluate WAL on local storage with a bounded busy timeout. Include
journal files in the private storage boundary and use a consistent backup
method. See [SQLite WAL](https://sqlite.org/wal.html).

## Cutover and recovery criteria

- Stop writers before inventory. Identify all team files and
  `agent-communication/snapshot.json` in the configured directory. Exclude
  standalone helper manifests. Record counts and revisions without logging
  message bodies. Create and verify a restorable private backup first.
- Validate source records and relationships before cutover. Report malformed
  files, conflicting IDs or missing references with enough context to repair
  them. Preserve originals. Never silently reset a corrupt store to empty.
- Import in a transaction, verify integrity, counts, IDs, reply chains,
  statuses and ordering, then record migration completion. A second startup
  must neither duplicate nor reimport records. Distinguish a fresh install,
  interrupted migration and unsupported newer schema.
- Exercise failure before commit and after commit but before startup finishes.
  Before new writes, rollback can restore the old binary and verified backup.
  After new writes, preserve the current database and reconcile newer records
  before any rollback. Never silently discard them. Deleting backups or
  converting a live host is outside this documentation change.
- Verify that ordinary chat creates no team, closed teams cannot deliver,
  retries preserve IDs, a queued reply can resume its waiter and simultaneous
  child recovery and escalation survive restart. Measure how much history a
  single inbox read and receipt touch as the fixture grows.

Start with these existing checks and add importer and crash fixtures alongside
them. Run the full build and suite sequentially on the laptop.

```sh
bun test tests/agent_communication_store.test.ts tests/agent_communication.test.ts tests/web_teams.test.ts
bun test tests/architecture_boundaries.test.ts tests/architecture_layers.test.ts
bun run check
bun run test
```

Leave new routing grants, acknowledgment tools, subscriptions and task tables
to their owning milestones. Decide retention and deduplication lifetimes
before pruning any messages. No retention period is agreed yet.
