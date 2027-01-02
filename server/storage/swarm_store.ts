import { alarmSchema, quotaAlarmSchema, SqliteAlarms } from "./conversation_alarms.js";
import { SqliteBoardWatches, watchSchema } from "./board_watches.js";
import { Database } from "bun:sqlite";
import { linkSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isSwarmGroup, type SwarmGroup } from "../../shared/protocol/swarm.js";
import type { SwarmStore } from "../ports/swarm_store.js";
import { SqliteAgentCommunicationStore } from "./agent_communication_store.js";
import { legacyState, syncDirectory } from "./swarm_migration.js";

const applicationId = 0x53485044; // SHPD
const receipts = `
  ALTER TABLE messages ADD COLUMN acknowledged_at TEXT;
  CREATE INDEX requests ON messages(recipient, seq) WHERE json_extract(payload,'$.kind') = 'request';
  CREATE INDEX obligations ON messages(recipient, seq)
    WHERE acknowledged_at IS NULL AND json_extract(payload,'$.acknowledgment') = 'required';
  PRAGMA user_version = 2;
`;
const mailSchema = `
  ALTER TABLE messages ADD COLUMN received_at TEXT;
  CREATE TABLE outbox (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    link_id TEXT NOT NULL REFERENCES links(id),
    source TEXT NOT NULL,
    destination TEXT NOT NULL,
    payload TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  CREATE INDEX mail_due ON outbox(source, retry_at);
  CREATE INDEX mail_order ON outbox(link_id, seq);
  PRAGMA user_version = 5;
`;
const communicationSchema = `
  CREATE TABLE links (
    id TEXT PRIMARY KEY CHECK(id GLOB 'link:*'),
    senderProject TEXT NOT NULL,
    recipientProject TEXT NOT NULL,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL CHECK(recipient <> sender),
    requestId TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','active','revoked')),
    UNIQUE(sender, requestId)
  ) STRICT;
  CREATE UNIQUE INDEX live_pair ON links(min(sender,recipient), max(sender,recipient)) WHERE status <> 'revoked';
  CREATE INDEX incoming_links ON links(recipient, status);
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY,
    payload TEXT NOT NULL,
    delivered_at TEXT,
    id TEXT GENERATED ALWAYS AS (json_extract(payload,'$.id')) STORED UNIQUE NOT NULL,
    group_id TEXT GENERATED ALWAYS AS (json_extract(payload,'$.groupId')) STORED NOT NULL,
    team_id TEXT GENERATED ALWAYS AS (CASE WHEN group_id NOT GLOB 'link:*' THEN group_id END) REFERENCES teams(id),
    link_id TEXT GENERATED ALWAYS AS (CASE WHEN group_id GLOB 'link:*' THEN group_id END) REFERENCES links(id),
    sender TEXT GENERATED ALWAYS AS (json_extract(payload,'$.from')) STORED NOT NULL,
    recipient TEXT GENERATED ALWAYS AS (json_extract(payload,'$.to')) STORED NOT NULL,
    request_id TEXT GENERATED ALWAYS AS (json_extract(payload,'$.requestId')) STORED NOT NULL,
    reply_to TEXT GENERATED ALWAYS AS (json_extract(payload,'$.replyTo')) STORED REFERENCES messages(id),
    delivery TEXT GENERATED ALWAYS AS (json_extract(payload,'$.delivery')) STORED NOT NULL,
    UNIQUE(sender, request_id)
  ) STRICT;
  CREATE INDEX recent ON messages(group_id, seq);
  CREATE INDEX replies ON messages(reply_to, seq) WHERE reply_to IS NOT NULL;
  CREATE INDEX inbox ON messages(recipient, seq, group_id, sender) WHERE delivered_at IS NULL;
  CREATE INDEX pending ON messages(seq, delivery, reply_to, id, group_id, sender, recipient)
    WHERE delivered_at IS NULL AND (delivery IN ('wake','urgent') OR reply_to IS NOT NULL);
  CREATE TABLE waits (
    payload TEXT NOT NULL,
    thread TEXT GENERATED ALWAYS AS (json_extract(payload,'$.threadId')) STORED UNIQUE NOT NULL,
    group_id TEXT GENERATED ALWAYS AS (json_extract(payload,'$.groupId')) STORED NOT NULL,
    team_id TEXT GENERATED ALWAYS AS (CASE WHEN group_id NOT GLOB 'link:*' THEN group_id END) REFERENCES teams(id),
    link_id TEXT GENERATED ALWAYS AS (CASE WHEN group_id GLOB 'link:*' THEN group_id END) REFERENCES links(id),
    request TEXT GENERATED ALWAYS AS (json_extract(payload,'$.messageId')) STORED REFERENCES messages(id)
  ) STRICT;
  ${receipts}
  ${mailSchema}
  ${watchSchema}
`;

// Both message and wait rows now reference either a team or a direct link.
const upgradeRoutes = `
  ALTER TABLE waits RENAME TO old_waits;
  ALTER TABLE messages RENAME TO old_messages;
  DROP INDEX recent;
  DROP INDEX replies;
  -- Keep self-referential foreign key checks indexed while dropping the old rows.
  CREATE INDEX old_reply_refs ON old_messages(reply_to);
  DROP INDEX inbox;
  DROP INDEX pending;
  DROP INDEX requests;
  DROP INDEX obligations;
  ${communicationSchema}
  INSERT INTO messages(seq, payload, delivered_at, acknowledged_at)
    SELECT seq, payload, delivered_at, acknowledged_at FROM old_messages ORDER BY seq;
  INSERT INTO waits(payload) SELECT payload FROM old_waits ORDER BY rowid;
  DROP TABLE old_waits;
  DROP TABLE old_messages;
`;

const schema = `
  CREATE TABLE teams (
    payload TEXT NOT NULL,
    id TEXT GENERATED ALWAYS AS (json_extract(payload,'$.id')) STORED UNIQUE NOT NULL,
    revision INTEGER GENERATED ALWAYS AS (json_extract(payload,'$.revision')) STORED NOT NULL
  ) STRICT;
  ${communicationSchema}
  ${alarmSchema}
  ${quotaAlarmSchema}
  PRAGMA application_id = ${applicationId};
`;

function groupRecord(row: { payload: string }): SwarmGroup {
  const value: unknown = JSON.parse(row.payload);
  if (!isSwarmGroup(value)) throw Error("Invalid swarm record.");
  return value;
}

function groups(db: Database) {
  return db.query<{ payload: string }, []>("SELECT payload FROM teams ORDER BY id").all()
    .map(groupRecord).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function initialize(db: Database, source?: ReturnType<typeof legacyState>) {
  db.run("PRAGMA foreign_keys = ON");
  db.transaction(() => {
    db.exec(schema);
    if (!source) return;
    const communication = new SqliteAgentCommunicationStore(db);
    for (const team of source.groups) db.run("INSERT INTO teams(payload) VALUES (?)", [JSON.stringify(team)]);
    for (const message of source.communication.messages) communication.insert(message);
    for (const wait of source.communication.waits) communication.setWait(wait);
    source.verify(groups(db), communication.read());
    if (db.query<{ integrity_check: string }, []>("PRAGMA integrity_check").get()?.integrity_check !== "ok" ||
        db.query("PRAGMA foreign_key_check").get()) throw Error("Swarm database integrity check failed.");
  })();
}

function open(directory: string | null) {
  if (directory === null) {
    const db = new Database(":memory:");
    initialize(db);
    return db;
  }
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const path = join(directory, "shepherd.db");
  const marker = join(directory, ".sqlite-initialized");
  const initialized = lstatSync(marker, { throwIfNoEntry: false });
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    if (initialized || ["-wal", "-shm", "-journal"].some(suffix => lstatSync(path + suffix, { throwIfNoEntry: false }))) {
      throw Error("Missing shepherd.db after initialization. Restore the database before starting Shepherd.");
    }
    const source = legacyState(directory);
    // Publish only a closed, committed database. A concurrent creator cannot be overwritten.
    const staging = mkdtempSync(join(directory, ".sqlite-import-"));
    try {
      const file = join(staging, "shepherd.db");
      writeFileSync(file, "", { mode: 0o600, flag: "wx" });
      const temp = new Database(file, { readwrite: true });
      try { initialize(temp, source); } finally { temp.close(); }
      linkSync(file, path);
      syncDirectory(directory);
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }
  if (!lstatSync(path).isFile()) throw Error("Expected a regular swarm database.");
  const db = new Database(path, { readwrite: true });
  try {
    const version = db.query<{ user_version: number }, []>("PRAGMA user_version").get()?.user_version;
    if (version === undefined || version < 1 || version > 8) throw Error(`Unsupported swarm database version ${version}.`);
    if (db.query<{ application_id: number }, []>("PRAGMA application_id").get()?.application_id !== applicationId) {
      throw Error("Unrecognized swarm database.");
    }
    db.exec("PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2500; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;");
    if (version !== 8) db.transaction(() => {
      const current = db.query<{ user_version: number }, []>("PRAGMA user_version").get()!.user_version;
      if (current === 1) db.exec(receipts);
      if (current === 1 || current === 2) db.exec(upgradeRoutes);
      if (current === 3) db.exec(`
        ALTER TABLE links RENAME COLUMN project TO senderProject;
        ALTER TABLE links ADD COLUMN recipientProject TEXT NOT NULL DEFAULT '';
        UPDATE links SET recipientProject = senderProject;
        PRAGMA user_version = 4;
      `);
      if (current === 3 || current === 4) db.exec(mailSchema);
      if (current >= 3 && current <= 5) db.exec(watchSchema);
      if (current < 7) db.exec(alarmSchema);
      if (current < 8) db.exec(quotaAlarmSchema);
      if (db.query("PRAGMA foreign_key_check").get()) throw Error("Invalid communication routes.");
    }).immediate();
    if (!initialized) {
      writeFileSync(marker, "shepherd.db\n", { mode: 0o600, flag: "wx", flush: true });
      syncDirectory(directory);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** Team revision covers the entire bounded roster including dispatch receipts. */
export class SqliteSwarmStore implements SwarmStore {
  readonly alarms: SqliteAlarms;
  readonly watches: SqliteBoardWatches;
  readonly communication: SqliteAgentCommunicationStore;
  private readonly db: Database;

  constructor(directory: string | null) {
    this.db = open(directory);
    this.alarms = new SqliteAlarms(this.db);
    this.watches = new SqliteBoardWatches(this.db);
    this.communication = new SqliteAgentCommunicationStore(this.db);
  }

  close() { this.db.close(); }
  list() { return groups(this.db); }

  read(id: string) {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw Error("Invalid swarm identity.");
    const row = this.db.query<{ payload: string }, [string]>("SELECT payload FROM teams WHERE id = ?").get(id);
    return row ? groupRecord(row) : null;
  }

  save(group: SwarmGroup, expectedRevision: number | null) {
    if (!isSwarmGroup(group)) throw Error("Invalid swarm record.");
    const payload = JSON.stringify(group);
    const result = expectedRevision === null
      ? this.db.run("INSERT INTO teams(payload) VALUES (?) ON CONFLICT(id) DO NOTHING", [payload])
      : this.db.run("UPDATE teams SET payload = ? WHERE id = ? AND revision = ?", [payload, group.id, expectedRevision]);
    if (result.changes !== 1) throw Error("Swarm storage revision conflict.");
  }
}
