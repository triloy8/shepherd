import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationAlarms } from "../server/core/surface/conversation_alarms.js";
import { SqliteSwarmStore } from "../server/storage/swarm_store.js";
import type { JsonValue } from "../shared/protocol/dynamic_tools.js";

const cleanup: Array<() => void> = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });

const args = { dueAt: "2027-02-01T04:00:00Z", requestId: "once", note: "Check progress" };
const due = Date.parse(args.dueAt);
function fixture(dir: string | null = null) {
  const db = new SqliteSwarmStore(dir);
  const owner = { project: "repo", provider: "local", activeTurnId: "active" as string | null, busy: false };
  const prompts: string[] = [];
  let now = due - 100_000;
  const options = {
    store: db.alarms, timeoutMs: 1000, now: () => now, owner: () => owner, stopping: () => false,
    open: async () => {},
    submit: async (id: string, prompt: string) => { prompts.push(id + prompt); return { turnId: "accepted" }; },
  };
  const alarms = new ConversationAlarms(options);
  const stop = () => { alarms.stop(); db.close(); };
  cleanup.push(stop);
  const call = (tool: string, data: JsonValue = {}, threadId = "self") =>
    alarms.handle({ tool, arguments: data, threadId, turnId: "active", callId: "c", namespace: "shepherd" });
  const schedule = () => {
    const row = call("agent_schedule", args);
    if (Array.isArray(row)) throw Error("Expected one receipt");
    return row;
  };
  return { db, alarms, owner, prompts, options, call, schedule,
    advance: (time = due) => { now = time; owner.activeTurnId = null; } };
}

test("own conversation only, stable retries, strict UTC and no replay after cancellation", async () => {
  const h = fixture();
  const receipt = h.schedule();
  expect(h.schedule()).toEqual(receipt);
  expect(h.call("agent_schedules", {}, "another")).toEqual([]);
  expect(() => h.call("agent_cancel_schedule", { id: receipt.id }, "another")).toThrow();
  for (const data of [{ note: "changed" }, { threadId: "another" }, { dueAt: "2027-02-31T00:00:00Z" },
    { dueAt: "2027-02-01T04:00:00" }, { dueAt: "2026-01-01T00:00:00Z", requestId: "past" }]) {
    expect(() => h.call("agent_schedule", { ...args, ...data })).toThrow();
  }
  for (let i = 0; i < 2; i++) expect(h.call("agent_cancel_schedule", { id: receipt.id })).toMatchObject({ status: "cancelled" });
  h.advance();
  expect(() => h.schedule()).toThrow();
  await h.alarms.runDue();
  expect(h.prompts).toEqual([]);
  h.owner.activeTurnId = "active";
  expect(h.schedule().status).toBe("cancelled");
});

test("v6 migration, overdue recovery and accepted dispatch survive reopening", async () => {
  const dir = mkdtempSync(join(tmpdir(), "alarm-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  new SqliteSwarmStore(dir).close();
  const raw = new Database(join(dir, "shepherd.db"));
  raw.exec("DROP TABLE conversation_alarms; PRAGMA user_version=6;");
  raw.close();
  const first = fixture(dir);
  const receipt = first.schedule();
  cleanup.pop()!();
  const h = fixture(dir);
  h.advance(due + 500);
  await Promise.all([h.alarms.runDue(), h.alarms.runDue()]);
  expect(h.prompts).toHaveLength(1);
  expect(h.prompts[0]).toContain(args.note);
  cleanup.pop()!();
  const last = fixture(dir);
  last.advance(due + 600);
  await last.alarms.runDue();
  expect(last.prompts).toEqual([]);
  expect(last.db.alarms.cancel("self", receipt.id)).toMatchObject({ status: "fired", turnId: "accepted" });
});

test("busy and approval waits defer while cancellation wins during reopen", async () => {
  const h = fixture();
  const { id } = h.schedule();
  h.advance();
  h.owner.busy = true;
  await h.alarms.runDue();
  expect(h.db.alarms.next()?.nextCheck).toBe(due + 30_000);
  h.advance(due + 30_000);
  h.owner.busy = false;
  h.options.open = async () => { h.db.alarms.cancel("self", id); };
  await h.alarms.runDue();
  expect(h.prompts).toEqual([]);
  expect(h.db.alarms.next()).toBeNull();
});

test("authority changes and repeated open failures stop without spending a turn", async () => {
  for (const failure of ["provider", "project", "unavailable"]) {
    const h = fixture();
    h.schedule();
    if (failure === "unavailable") h.options.open = async () => { throw Error("offline"); };
    else if (failure === "project") h.owner.project = "changed";
    else h.owner.provider = "changed";
    for (let i = 0; i < 5; i++) {
      h.advance(due + i * 300_000);
      await h.alarms.runDue();
    }
    expect(h.db.alarms.list("self")[0].status).toBe("review");
    expect(h.prompts).toEqual([]);
  }
});

test("uncertain acceptance and interrupted claims never auto-replay", async () => {
  const h = fixture();
  h.schedule();
  h.advance();
  h.options.submit = async () => { throw Error("lost receipt"); };
  await h.alarms.runDue();
  expect(h.db.alarms.list("self")[0].status).toBe("review");
  expect(h.db.alarms.next()).toBeNull();
  const other = fixture();
  const { id } = other.schedule();
  expect(other.db.alarms.claim(id, due)).toBe(true);
  expect(other.db.alarms.claim(id, due)).toBe(false);
  other.advance();
  await other.alarms.runDue();
  expect(other.prompts).toEqual([]);
  expect(other.db.alarms.cancel("self", id).status).toBe("dispatching");
});

test("shutdown while opening leaves the alarm pending and archive cancels it", async () => {
  const h = fixture();
  h.schedule();
  h.advance();
  h.options.open = async () => { h.alarms.stop(); };
  await h.alarms.runDue();
  expect(h.db.alarms.next()?.status).toBe("pending");
  h.db.alarms.cancelAll("self");
  expect(h.db.alarms.list("self")[0].status).toBe("cancelled");
  expect(h.prompts).toEqual([]);
});

test("a hung submission becomes uncertain and releases the scheduler", async () => {
  const h = fixture();
  h.schedule();
  h.advance();
  h.options.timeoutMs = 10;
  h.options.submit = () => new Promise(() => {});
  await h.alarms.runDue();
  expect(h.db.alarms.list("self")[0].status).toBe("review");
  expect(h.db.alarms.next()).toBeNull();
});
