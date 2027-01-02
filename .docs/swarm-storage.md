# M6 · Local storage for coordination

**Implemented on the draft branch · 2027-01-01.** The web surface uses
one local `shepherd.db` per installation. This page describes what happens
on the first start of that version. Publishing a PR does not migrate a host.
See the [roadmap](swarm-communication.md#implementation-roadmap) and
[web team behavior](web-teams.md#native-communication-trial).

## Before first start

The directory is the existing absolute `SHEPHERD_SWARM_STATE_DIR`, default
`~/.shepherd/swarm-groups`. Check the effective directory on each device
independently. Keep it private, outside workspaces, on a local filesystem
supporting SQLite WAL, directory sync and hard links. Allow space for the
original files, a backup, a staged database and journal files. Use the same
service user. The built-in [Bun SQLite driver](https://bun.sh/docs/runtime/sqlite)
requires no separate server.

1. Stop other writers using this directory, including old Shepherd versions.
   Do not share it between devices. The first web start performs the conversion.
   Configuration validation alone never opens the store.
2. Before a live rollout, rehearse on a private copy. Inventory group IDs,
   revisions, pending dispatches, waits and messages without logging bodies.
   Check the source files against the target installation. Standalone helper
   manifests belong in their own directory.
3. Start only the intended build. Verify the roster, retired workers, dispatch
   receipts and waits before accepting new work. A host may automatically
   resume a pending wake during startup. Account for these writes before
   deciding whether a rollback is safe.

## First open and recovery

- With no database, the [importer](../server/storage/swarm_migration.ts) reads
  top-level group files and `agent-communication/snapshot.json` if present.
  It validates ownership, manager relationships, sender retry keys, dispatch
  status, routes, replies and wait targets. Closed groups and retired members
  remain valid history. Invalid input stops startup. Repair the identified
  source in a private copy before retrying.
- When legacy files exist, the importer makes a private `pre-sqlite-*`
  directory with byte-verified copies in the original layout. It leaves the
  originals untouched. A fresh directory starts with an empty database.
- The [store](../server/storage/swarm_store.ts) creates a staging database
  under `.sqlite-import-*`, imports in one transaction, checks SQLite
  integrity and foreign keys, and compares all exported records with the
  source. Only a closed database is linked into place. Publication refuses
  to overwrite an existing destination.
- A crash before publication can leave staging files or an extra backup.
  Restart with the same validated inputs. Once published, the database owns
  the state even if the process died before creating `.sqlite-initialized`.
  Later opens check the application ID and schema version. The marker guards
  against silently importing stale JSON if the database goes missing.
- Unknown versions, missing databases after initialization and damaged stores
  require investigation. Preserve the entire directory. Never remove the
  marker to force an import. No dual writes or runtime JSON fallback exist.

**Rollback before any new writes.** Stop the host. Preserve the entire current
directory. Restore the verified pre-migration files into a separate empty
private directory and point the old build at that directory. Check IDs,
counts and receipt states against the preflight inventory. Do not mix the
two layouts or let both builds write to the same directory.

**Rollback after writes or if uncertain.** The old snapshot is stale. Keep
the stopped database and its companion files together, including any WAL.
Use a consistent SQLite backup or a complete offline copy. Reconcile newer
dispatches and provider turns before rollback. No reverse importer is provided.
Replaying an old pending dispatch can repeat real work.

## M7 upgrade

The first M7 open of a recognized version 1 database adds a nullable
`acknowledged_at` column and indexes for outstanding requests and receipts
in one transaction. Schema version 2 preserves existing waits and delivery
timestamps. Older binaries reject this version. Back up the stopped database
before upgrading.

## M8a upgrade

Opening version 1 or 2 upgrades in one transaction. Version 3 introduced a links table and rebuilt messages and
waits with foreign keys to the appropriate team or link. Allow disk space
for the old and new tables, indexes and WAL during conversion. Keep the
stopped backup for rollback. M7 binaries cannot open the upgraded file.

Each unordered pair can have one pending or active link. A revoked row
preserves the original offer key so replay cannot grant access. A fresh
offer needs a new key and fresh consent. Revocation removes only waits
using the revoked route. Message history remains on the host.

## M8b upgrade

Opening a version 3 database
renames the original link project to `senderProject` and copies its value
into `recipientProject` for every existing link in one transaction. All
previous invitations, active links and revocations retain their same-project
scope and IDs.

## M8c upgrade

M8c introduced version 5. Versions 1 and 2
rebuild communication tables directly. Versions 3 and 4 add a nullable
`received_at` on messages and an indexed outbox in the upgrade transaction.
Back up each stopped host separately. See the M10 upgrade below.

A local send and its outbound frame commit together. The destination commits
before responding. Recording confirmation removes the corresponding outbox
row and stamps the outgoing message in one transaction. Retry deadlines and
attempt counts survive restart. Pending frames can contain message bodies.
Keep database backups private. Moving a database between devices is
unsupported. Remote endpoint keys and outbound frames bind the original
device identity.

## Storage boundaries

| Record | Behavior |
| --- | --- |
| Team | One bounded JSON payload per team with indexed ID and a revision checked in the SQL write. Membership, retirement, roles and dispatch receipts change together. |
| Message | One immutable payload per message plus separate delivery and acknowledgment timestamps. Sequence preserves order. Sender and request ID uniquely identify retries. Indexes support reply lookup, recent history and pending delivery. |
| Wait | One current wait per conversation linked to its group and, for replies or receipts, the original message. A submission and removal of the sender's wait commit together. |
| Pending work | A pending wake is derived from undelivered rows and matching waits. A matching reply can resume a waiter even when queued. Startup reconciles child waits. |

The [communication adapter](../server/storage/agent_communication_store.ts)
limits visible inbox pages to 20 messages and group snapshots to the latest
100. Older requests remain individually addressable. Delivery receipts and
matching wait removal commit together. The provider call happens outside
the transaction. A crash between provider acceptance and a local receipt can
still replay a wake. Delivery does not establish explicit acknowledgment.

The database uses [WAL](https://sqlite.org/wal.html), full synchronization,
foreign keys and a 2.5-second busy timeout. Keep synchronous operations short.
Full export is used for migration verification and isolated trials. Provider
histories, reasoning, credentials, skill content, Logbook posts and artifacts
stay outside this store. No persistent agent registry, pruning, task tables
or cross-device replication were added.

## Code and verification

- [Storage ports](../server/ports/swarm_store.ts) and [communication operations](../server/ports/agent_communication_store.ts)
  keep SQLite out of core. See [architecture boundaries](architecture.md#layers).
- [Membership](../server/core/surface/swarm_service.ts), [dispatch](../server/core/surface/swarm_manager_service.ts)
  and [delivery](../server/core/surface/agent_communication.ts) own authorization and behavior.
- [Web configuration](../server/adapters/web/server.ts) and [composition](../server/surface_definitions.ts)
  supply the store for standalone web, hub and node and close it on shutdown.
- [Migration fixtures](../tests/agent_communication_store.test.ts) exercise
  backup recovery, restart, duplicate keys, invalid references, receipt failure
  and independent inbox and history windows. Use temporary directories.

```sh
bun install --frozen-lockfile
bun test tests/agent_communication_store.test.ts tests/agent_communication.test.ts tests/web_teams.test.ts
bun test tests/architecture_boundaries.test.ts tests/architecture_layers.test.ts
bun run check
bun run test
```

A [required receipt](swarm-delivery.md) uses the first confirmation time.
A linked reply and its confirmation commit together. A satisfied receipt
wait stays recoverable until a wake succeeds or the sender collects the
result. No separate acknowledgment message is created.

## M10 upgrade

Fresh stores, imports and upgrades from versions 1 through 5 now use version
6, even if Logbook is disabled. Older binaries reject the new version.
Restore a pre-upgrade backup to roll back. The two new tables hold local
subscriptions (`board_watches`) and pending post IDs (`board_notices`).
Scope includes the configured origin, board, project and conversation.
Remapping leaves old subscriptions inactive until the same scope returns.
Unfollowing cascades to that subscription's notices. There is no automatic
expiry. No post text, tokens or global agent directory are stored here.

A transaction advances each cursor only from its expected value and inserts
the corresponding IDs. Concurrent stale readers cannot recreate consumed
notices. See [delivery limits](project-board.md#follow-new-posts).

## Conversation alarms · schema 8

The first open upgrades v6 through v7 (the local `conversation_alarms`
table and due-time index) to v8 (optional minimum remaining percentage and
quota deferral count) in the existing migration transaction. Existing v7
alarms remain time-only. Provider reports are never stored in the table.
Earlier binaries cannot open v8. Back up the entire stopped directory before upgrading. Rehearse
on a copy with provider dispatch isolated. A host restart can run overdue
alarms, including after a long offline period.

The owning host stores the conversation, provider, project, reminder,
retry key, UTC times, state and dispatch receipt. Pending alarms are the
only rows eligible for automatic dispatch. A conditional SQL update claims
a due row after reopening the conversation and checking authority. A crash
after the claim can leave a dispatching row. Inspect provider history before
rescheduling. Replaying a database backup can repeat already accepted work.

There is no automatic expiration or pruning yet. Notes persist in the
database and can appear in provider history. Keep secrets out of notes.
See [conversation alarms](web-teams.md#conversation-alarms).
