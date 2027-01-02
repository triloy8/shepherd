import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCommunication, AgentMessage } from "../shared/protocol/agent_communication.js";
import type { SwarmGroup } from "../shared/protocol/swarm.js";
import { SqliteSwarmStore } from "../server/storage/swarm_store.js";

const directories: string[] = [];
function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "agent-communication-"));
  directories.push(directory);
  return directory;
}
afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const now = "2026-01-01T10:00:00.000Z";
function team(id = "team", managerThreadId = "manager"): SwarmGroup {
  return {
    version: 1, revision: 3, name: "Team", project: "owner/repo", strategy: "", lifecycle: "active",
    createdAt: now, updatedAt: now, id, managerThreadId, members: [
      { threadId: "a", name: "A", iconSeed: "a", assignment: "check", joinedAt: now,
        dispatches: [{ key: "first", status: "sent", turnId: "turn" }, { key: "other", status: "pending", turnId: null }] },
      { threadId: "b", name: "B", iconSeed: "b", assignment: "", joinedAt: now, role: "manager" },
      { threadId: "c", name: "C", iconSeed: "c", assignment: "", joinedAt: now, retiredAt: now },
    ],
  };
}
function snapshot(): AgentCommunication {
  return {
    messages: [
      { id: "m1", groupId: "team", from: "a", to: "b", kind: "request", body: "status?\n📩",
        delivery: "queued", createdAt: now, requestId: "r1", deliveredAt: now },
      { id: "m2", groupId: "team", from: "b", to: "a", kind: "reply", body: "done",
        delivery: "queued", createdAt: now, requestId: "r2", replyTo: "m1" },
    ],
    waits: [
      { threadId: "a", groupId: "team", until: "reply", messageId: "m1", createdAt: now },
      { threadId: "b", groupId: "child", until: "children", createdAt: now },
    ],
  };
}
function fixture() {
  const dir = temporaryDirectory();
  const teams = [team(), { ...team("child", "b"), members: [] },
    { ...team("closed", "manager"), lifecycle: "closed", members: [] }];
  for (const t of teams) writeFileSync(join(dir, t.id + ".json"), JSON.stringify(t));
  const path = join(dir, "agent-communication/snapshot.json");
  mkdirSync(join(dir, "agent-communication"));
  writeFileSync(path, JSON.stringify(snapshot()));
  return { dir, path, db: join(dir, "shepherd.db"), teams };
}

test("import backs up team and communication state, survives restart and never rereads JSON", () => {
  const { dir, path, db, teams } = fixture();
  const store = new SqliteSwarmStore(dir);
  const backup = join(dir, readdirSync(dir).find(n => n.startsWith("pre-sqlite-"))!);
  expect(statSync(backup).mode & 0o077).toBe(0);
  expect(statSync(db).mode & 0o077).toBe(0);
  for (const t of teams) {
    expect(store.read(t.id)).toEqual(t);
    expect(JSON.parse(readFileSync(join(backup, t.id + ".json"), "utf8"))).toEqual(t);
  }
  expect(readFileSync(join(backup, "agent-communication/snapshot.json"))).toEqual(readFileSync(path));
  expect(store.communication.read()).toEqual(snapshot());
  store.close();
  // Simulate exit after database publication but before writing the external marker.
  rmSync(join(dir, ".sqlite-initialized"));
  writeFileSync(path, "invalid stale snapshot");
  const next = new SqliteSwarmStore(dir);
  expect(next.communication.wakeCandidates("a")).toEqual([{ id: "m2", groupId: "team", from: "b", to: "a" }]);
  next.communication.delivered([snapshot().messages[1]], now);
  next.close();
  const last = new SqliteSwarmStore(dir);
  expect(last.communication.waits()).toEqual([snapshot().waits[1]]);
  expect(last.communication.wakeCandidates()).toEqual([]);
  expect(last.communication.message("m2")?.deliveredAt).toBe(now);
  last.close();
  const restored = new SqliteSwarmStore(backup);
  expect(restored.communication.read()).toEqual(snapshot());
  expect(restored.read("team")).toEqual(team());
  restored.close();
});

test("reject malformed communication or missing relationships without publishing or modifying originals", () => {
  const { dir, db, path } = fixture();
  const { messages, waits } = snapshot();
  for (const raw of ["{", "null", ...[
    {}, { messages, waits: [null] }, { messages: [null], waits },
    { messages: [...messages, messages[0]], waits },
    { messages: [...messages, { ...messages[0], id: "dup" }], waits },
    { messages, waits: [...waits, waits[0]] },
    ...[{ id: "" }, { from: "a\n" }, { to: 42 }, { groupId: "unknown" }, { body: " " },
      { kind: "other" }, { delivery: "other" }, { createdAt: "invalid" }, { requestId: null },
      { replyTo: "missing" }, { deliveredAt: false }, { from: "outsider" }, { to: "c" }]
      .map(fields => ({ messages: [messages[0], { ...messages[1], ...fields }], waits })),
    ...[{ threadId: "b" }, { groupId: 0 }, { until: "other" }, { messageId: "lost" }, { createdAt: null }]
      .map(fields => ({ messages, waits: [{ ...waits[0], ...fields }] })),
  ].map(v => JSON.stringify(v))]) {
    writeFileSync(path, raw);
    expect(() => new SqliteSwarmStore(dir)).toThrow();
    expect(statSync(db, { throwIfNoEntry: false })).toBeUndefined();
    expect(readFileSync(path, "utf8")).toBe(raw);
  }
  writeFileSync(path, JSON.stringify(snapshot()));
  writeFileSync(join(dir, "other.json"), JSON.stringify(team()));
  expect(() => new SqliteSwarmStore(dir)).toThrow("other.json");
});

test("abandoned staging is ignored, existing unknown or corrupt databases never fall back to JSON", () => {
  const { dir, db } = fixture();
  mkdirSync(join(dir, ".sqlite-import-interrupted"));
  new SqliteSwarmStore(dir).close();
  const raw = new Database(db);
  raw.run("PRAGMA user_version=999");
  raw.close();
  expect(() => new SqliteSwarmStore(dir)).toThrow("version 999");
  writeFileSync(db, "corrupt");
  expect(() => new SqliteSwarmStore(dir)).toThrow();
  expect(readFileSync(db, "utf8")).toBe("corrupt");
});

test("a failed receipt transaction preserves delivery and wait together", () => {
  const { dir, db } = fixture();
  const store = new SqliteSwarmStore(dir);
  const fault = new Database(db);
  fault.exec("CREATE TRIGGER fail BEFORE DELETE ON waits BEGIN SELECT RAISE(ABORT, 'fixture failure'); END");
  expect(() => store.communication.delivered([snapshot().messages[1]], now)).toThrow("fixture failure");
  expect(store.communication.read()).toEqual(snapshot());
  fault.close();
  store.close();
});

test("inbox and recent history have independent windows and do not load unrelated bodies", () => {
  const { dir, db } = fixture();
  const store = new SqliteSwarmStore(dir);
  const comm = store.communication;
  const message: AgentMessage = { ...snapshot().messages[0], deliveredAt: undefined };
  for (let i = 0; i < 130; i++) {
    comm.append({ ...message, id: "n" + i, requestId: "k" + i, from: i < 5 ? "c" : "a" });
  }
  expect(comm.snapshot("team").messages.map(m => m.id)).toEqual(Array.from({ length: 100 }, (_, i) => "n" + (i + 30)));
  const routes = [{ groupId: "team", sender: "a" }];
  const page = comm.inbox("b", routes);
  expect(page.remaining).toBe(105);
  expect(page.inbox[0].id).toBe("n5");
  expect(page.inbox).toHaveLength(20);
  comm.delivered(page.inbox, now);
  expect(comm.inbox("b", routes).inbox[0].id).toBe("n25");
  expect(comm.sent("a", "k5")?.deliveredAt).toBe(now);
  expect(comm.reply("m1")?.id).toBe("m2");
  const raw = new Database(db);
  const plan = raw.query("EXPLAIN QUERY PLAN SELECT payload FROM messages WHERE recipient=? AND delivered_at IS NULL ORDER BY seq LIMIT 20").all("b");
  expect(JSON.stringify(plan)).toContain("inbox");
  raw.close();
  store.close();
});

test("missing database after cutover never resurrects stale messages or pending dispatches", () => {
  const { dir, db } = fixture();
  new SqliteSwarmStore(dir).close();
  rmSync(db);
  expect(() => new SqliteSwarmStore(dir)).toThrow("Missing shepherd.db");
  expect(statSync(db, { throwIfNoEntry: false })).toBeUndefined();
});

test("revision conflicts and sender-scoped retries survive independent database handles", () => {
  const { dir } = fixture();
  const first = new SqliteSwarmStore(dir), second = new SqliteSwarmStore(dir);
  try {
    const orig = first.read("team")!;
    expect(() => first.save(orig, null)).toThrow("revision conflict");
    first.save({ ...orig, name: "Winner", revision: 4 }, 3);
    expect(() => second.save({ ...orig, name: "Stale", revision: 4 }, 3)).toThrow("revision conflict");
    expect(second.read("team")?.name).toBe("Winner");
    expect(() => second.communication.append({ ...snapshot().messages[0], id: "another" })).toThrow();
    expect(second.communication.sent("a", "r1")).toEqual(snapshot().messages[0]);
    expect(second.communication.read()).toEqual(snapshot());
  } finally { first.close(); second.close(); }
});

test("a stale child recovery cannot clear a newer wait and failed submissions leave it intact", () => {
  const { dir } = fixture();
  const db = new SqliteSwarmStore(dir);
  try {
    const old = snapshot().waits[1];
    const current = { ...old, createdAt: "2026-01-03T00:00:00Z" };
    db.communication.setWait(current);
    db.communication.delivered([], now, old);
    expect(db.communication.wait("b")).toEqual(current);
    const submit: AgentMessage = { id: "m2", groupId: "team", from: "b", to: "manager", kind: "submit",
      delivery: "silent", createdAt: now, requestId: "submit", body: "result" };
    expect(() => db.communication.append(submit)).toThrow();
    expect(db.communication.wait("b")).toEqual(current);
    db.communication.append({ ...submit, id: "m3" });
    expect(db.communication.wait("b")).toBeUndefined();
  } finally { db.close(); }
});

test("invalid team ownership fails before conversion and leaves the original roster intact", () => {
  const { dir, db } = fixture();
  for (const extra of [
    { ...team("conflict", "manager"), members: [] },
    { ...team("conflict", "a"), members: [] },
    team("conflict", "unrelated"),
  ]) {
    writeFileSync(join(dir, "conflict.json"), JSON.stringify(extra));
    expect(() => new SqliteSwarmStore(dir)).toThrow();
    expect(statSync(db, { throwIfNoEntry: false })).toBeUndefined();
    expect(JSON.parse(readFileSync(join(dir, "team.json"), "utf8"))).toEqual(team());
  }
});

test("version one upgrades in place and ready receipt waits survive reopening", () => {
  const { dir, db } = fixture();
  new SqliteSwarmStore(dir).close();
  const raw = new Database(db);
  raw.exec("DROP TABLE conversation_alarms; DROP TABLE board_notices; DROP TABLE board_watches; DROP TABLE outbox; DROP TABLE links; DROP INDEX requests; DROP INDEX obligations; ALTER TABLE messages DROP COLUMN acknowledged_at; PRAGMA user_version=1;");
  raw.close();
  const upgraded = new SqliteSwarmStore(dir);
  expect(upgraded.communication.read()).toEqual(snapshot());
  const message = { ...snapshot().messages[0]!, id: "new", requestId: "new", acknowledgment: "required" as const };
  upgraded.communication.append(message);
  const wait = { ...snapshot().waits[0]!, until: "acknowledgment" as const, messageId: message.id };
  upgraded.communication.setWait(wait);
  upgraded.communication.acknowledge(message.id, now);
  upgraded.close();
  const reopened = new SqliteSwarmStore(dir);
  expect(reopened.communication.readyAcknowledgments()).toEqual([wait]);
  expect(reopened.communication.message(message.id)?.acknowledgedAt).toBe(now);
  reopened.close();
});

test("link consent, messages and revocation survive restart separately from team membership", () => {
  const dir = temporaryDirectory();
  const first = new SqliteSwarmStore(dir);
  const link = first.communication.offer({ id: "link:test", senderProject: "owner/repo", recipientProject: "other/repo", sender: "a", recipient: "b",
    requestId: "invite", status: "pending" });
  first.close();
  const second = new SqliteSwarmStore(dir);
  expect(second.communication.links("b")).toEqual([link]);
  second.communication.updateLink(link.id, "active");
  second.communication.append({ ...snapshot().messages[0]!, groupId: link.id });
  second.communication.setWait({ ...snapshot().waits[0]!, groupId: link.id });
  second.close();
  const third = new SqliteSwarmStore(dir);
  expect(third.list()).toEqual([]);
  expect(third.communication.links("a")[0]?.status).toBe("active");
  expect(third.communication.message("m1")?.groupId).toBe(link.id);
  third.communication.updateLink(link.id, "revoked");
  third.close();
  const last = new SqliteSwarmStore(dir);
  expect(last.communication.wait("a")).toBeUndefined();
  expect(last.communication.links("a")).toEqual([]);
  expect(last.communication.offer(link).status).toBe("revoked");
  last.close();
});

test("version three upgrades both endpoints of existing links without broadening consent", () => {
  const dir = temporaryDirectory();
  const first = new SqliteSwarmStore(dir);
  const link = first.communication.offer({ id: "link:prior", sender: "a", recipient: "b", requestId: "old",
    senderProject: "owner/repo", recipientProject: "owner/repo", status: "pending" });
  first.communication.updateLink(link.id, "active");
  first.communication.append({ ...snapshot().messages[0]!, groupId: link.id });
  first.close();
  const db = new Database(join(dir, "shepherd.db"));
  db.exec(`DROP TABLE conversation_alarms; DROP TABLE board_notices; DROP TABLE board_watches; DROP TABLE outbox; ALTER TABLE messages DROP COLUMN received_at;
    ALTER TABLE links DROP COLUMN recipientProject;
    ALTER TABLE links RENAME COLUMN senderProject TO project;
    PRAGMA user_version=3;`);
  db.close();
  const upgraded = new SqliteSwarmStore(dir);
  expect(upgraded.communication.links("b")).toEqual([{ ...link, status: "active" }]);
  expect(upgraded.communication.message("m1")?.groupId).toBe(link.id);
  expect(() => upgraded.communication.offer({ ...link, recipientProject: "other/project" })).toThrow("Conflicting");
  upgraded.close();
});

test("v5 upgrade preserves board cursor and pending references together across restart and stale replay", () => {
  const dir = temporaryDirectory();
  new SqliteSwarmStore(dir).close();
  const db = new Database(join(dir, "shepherd.db"));
  db.exec("DROP TABLE conversation_alarms; DROP TABLE board_notices; DROP TABLE board_watches; PRAGMA user_version=5;");
  db.close();
  const first = new SqliteSwarmStore(dir);
  first.watches.add("scope", { mode: "notify" }, 7);
  const change = { id: first.watches.list("scope")[0].id, from: 7, to: 11, posts: [9] };
  first.watches.advance("scope", [change]);
  first.close();
  const second = new SqliteSwarmStore(dir);
  expect(second.watches.list("scope")[0].cursor).toBe(11);
  expect(second.watches.pending("scope", "notify", 20)).toEqual([9]);
  second.watches.clear("scope", "notify", 9);
  second.watches.advance("scope", [change]);
  expect(second.watches.pending("scope", "notify", 20)).toEqual([]);
  second.close();
});
