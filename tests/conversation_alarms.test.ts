import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationAlarms } from "../server/core/surface/conversation_alarms.js";
import { SqliteSwarmStore } from "../server/storage/swarm_store.js";
import type { JsonValue } from "../shared/protocol/dynamic_tools.js";
import type { ProviderAccountLimits } from "../shared/protocol/account_limits.js";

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
    readAllowance: async (_provider: string): Promise<ProviderAccountLimits> => { throw Error("No report"); },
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

const conditional = { ...args, minRemainingPercent: 20 };

function usage(at: number, short = 80, weekly = 70): ProviderAccountLimits {
  const now = at / 1000;
  return {
    provider: "local", source: "provider", availability: "available", checkedAt: now,
    stale: false, ordinaryUsageAllowed: true, extraUsage: null, message: null,
    account: { plan: null, authentication: "subscription", signedIn: true },
    resets: { availableCount: 1, credits: [] },
    windows: [short, weekly].map((usedPercent, index) => ({
      id: String(index), groupId: null, label: "Window", subtitle: null, durationMinutes: index ? 10080 : 300,
      usedPercent, status: null, observedAt: now, stale: false, resetsAt: now + (index ? 7200 : 3600),
    })),
  };
}

test("conditional receipts require a valid and stable reserve, plain alarms never fetch quota", async () => {
  const h = fixture();
  for (const minimum of [0, -1, 101, 1.5, "20", null]) {
    expect(() => h.call("agent_schedule", { ...args, minRemainingPercent: minimum })).toThrow();
  }
  h.schedule();
  expect(() => h.call("agent_schedule", conditional)).toThrow();
  let reads = 0;
  h.options.readAllowance = async () => { reads++; return usage(due); };
  h.advance();
  await h.alarms.runDue();
  expect(reads).toBe(0);
  expect(h.prompts).toHaveLength(1);
});

test("both windows block until the later reset, then restart rechecks and admits the exact threshold", async () => {
  const dir = mkdtempSync(join(tmpdir(), "quota-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const h = fixture(dir);
  const receipt = h.call("agent_schedule", conditional);
  expect(h.call("agent_schedule", conditional)).toEqual(receipt);
  h.options.readAllowance = async provider => {
    expect(provider).toBe("local");
    return usage(due, 90, 81);
  };
  h.advance();
  await h.alarms.runDue();
  const next = due + 7_200_000;
  expect(h.db.alarms.next()).toMatchObject({ nextCheck: next, quotaDeferrals: 1, minRemainingPercent: 20 });
  expect(h.prompts).toHaveLength(0);
  cleanup.pop()!();
  const resumed = fixture(dir);
  let reads = 0;
  resumed.options.readAllowance = async () => { reads++; return usage(next); };
  resumed.advance(next - 1);
  await resumed.alarms.runDue();
  expect(reads).toBe(0);
  resumed.advance(next);
  await resumed.alarms.runDue();
  expect(reads).toBe(1);
  expect(resumed.prompts).toHaveLength(1);
  expect(resumed.db.alarms.list("self")[0].status).toBe("fired");
});

test("unknown, stale, limited, overage or unrelated reports cannot authorize a wake", async () => {
  const cases: Array<(r: ProviderAccountLimits) => void> = [
    r => { r.source = "events"; }, r => { r.stale = true; }, r => { r.checkedAt = null; },
    r => { r.windows = []; }, r => { r.provider = "different"; }, r => { r.account.signedIn = false; },
    r => { r.ordinaryUsageAllowed = null; }, r => { r.ordinaryUsageAllowed = false; },
    r => { r.windows[1].status = "limited"; }, r => { r.windows[1].usedPercent = null; },
    r => { r.windows[1].stale = true; }, r => { r.windows[1].resetsAt = due / 1000; },
    r => { r.windows[1].observedAt -= 1; }, r => { r.windows[1].usedPercent = NaN; },
    r => { r.extraUsage = { enabled: true, unlimited: null, balanceLabel: null, usedPercent: null,
      active: true, status: null, observedAt: due / 1000, stale: false }; },
  ];
  for (const change of cases) {
    const h = fixture();
    h.call("agent_schedule", conditional);
    const report = usage(due);
    change(report);
    h.options.readAllowance = async () => report;
    h.advance();
    await h.alarms.runDue();
    expect(h.prompts).toEqual([]);
    expect(h.db.alarms.next()?.quotaDeferrals).toBe(1);
  }
});

test("unavailable allowance backs off and eventually stops with no model calls", async () => {
  const h = fixture();
  h.call("agent_schedule", conditional);
  let time = due;
  for (const minutes of [1, 2, 4, 8]) {
    h.advance(time);
    await h.alarms.runDue();
    time += minutes * 60_000;
    expect(h.db.alarms.next()?.nextCheck).toBe(time);
  }
  h.advance(time);
  await h.alarms.runDue();
  expect(h.db.alarms.list("self")[0]).toMatchObject({ status: "review", nextCheck: null });
  expect(h.prompts).toEqual([]);
});

test("cancellation, manual turn, provider change and shutdown during refresh prevent dispatch", async () => {
  for (const event of ["cancel", "manual", "provider", "stop"]) {
    const h = fixture();
    h.call("agent_schedule", conditional);
    h.options.readAllowance = async () => {
      if (event === "cancel") h.db.alarms.cancel("self", h.db.alarms.next()!.id);
      if (event === "manual") h.owner.activeTurnId = "human";
      if (event === "provider") h.owner.provider = "other";
      if (event === "stop") h.alarms.stop();
      return usage(due);
    };
    h.advance();
    await h.alarms.runDue();
    expect(h.prompts).toEqual([]);
    expect(h.db.alarms.list("self")[0].status).toBe(event === "provider" ? "review" : event === "cancel" ? "cancelled" : "pending");
  }
});

test("v7 pending time-only alarms upgrade without changing the wake", async () => {
  const dir = mkdtempSync(join(tmpdir(), "v7-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const h = fixture(dir);
  const { id } = h.schedule();
  cleanup.pop()!();
  const raw = new Database(join(dir, "shepherd.db"));
  raw.exec(`ALTER TABLE conversation_alarms DROP COLUMN minRemainingPercent;
    ALTER TABLE conversation_alarms DROP COLUMN quotaDeferrals;
    PRAGMA user_version=7;`);
  raw.close();
  const upgraded = fixture(dir);
  expect(upgraded.db.alarms.next()).toMatchObject({ id, minRemainingPercent: null, quotaDeferrals: 0 });
  upgraded.advance();
  await upgraded.alarms.runDue();
  expect(upgraded.prompts).toHaveLength(1);
});

test("inspection keeps every unresolved wake and returns the actual outcome if cancellation loses", () => {
  const h = fixture();
  const original = h.schedule();
  for (let i = 0; i < 15; i++) {
    const row = h.call("agent_schedule", { ...args, requestId: "alarm-" + i });
    if (Array.isArray(row)) throw Error("Expected one receipt");
    h.alarms.cancel("self", row.id);
  }
  expect(h.db.alarms.claim(original.id, due)).toBe(true);
  expect(h.alarms.cancel("self", original.id)?.status).toBe("dispatching");
  const history = h.alarms.inspect("self");
  expect(history).toHaveLength(11);
  expect(history[0]).toMatchObject({ status: "dispatching", id: original.id });
  expect(history[1].requestId).toBe("alarm-14");
  expect(h.alarms.inspect("another")).toEqual([]);
});
