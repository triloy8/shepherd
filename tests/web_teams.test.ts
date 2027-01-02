import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SqliteSwarmStore } from "../server/storage/swarm_store.js";
import { SwarmService } from "../server/core/surface/swarm_service.js";
import { WebChatApi } from "../server/adapters/web/api.js";
import { createWebChatAdapter, createWebSurface } from "../server/adapters/web/server.js";
import { webHarness } from "./helpers/web_harness.js";
import type { SwarmGroup } from "../shared/protocol/swarm.js";
import type { HistoryTurn, ListModelsRequest, ListThreadTurnsRequest, ListThreadTurnsResponse, ModelSummary } from "../shared/protocol/requests.js";

const stores = new Set<SqliteSwarmStore>();
afterEach(() => {
  for (const store of stores) store.close();
  stores.clear();
});
function memoryStore() {
  const store = new SqliteSwarmStore(null);
  stores.add(store);
  return store;
}
function harness(store = memoryStore(), manager = false, deviceId?: string) {
  let handler: import("../server/ports/swarm_runtime.js").SwarmManagerHandler | undefined;
  let watchFails = false;
  let connected = false;
  const h = webHarness();
  const readState = h.context.ingress.getThreadState.bind(h.context.ingress);
  h.context.ingress.getThreadState = id => { if (!h.active.has(id)) throw new Error("Thread unavailable"); return readState(id); };
  Object.assign(h.application.conversation, {
    readThread: async (id: string) => { if (!h.active.has(id)) throw new Error("Thread not found"); return { thread: { id } }; },
    getThreadState: (id: string) => { if (!h.active.has(id)) throw new Error("Thread unavailable"); return h.context.ingress.getThreadState(id); },
  });
  if (manager) h.context.swarmManager = {
    connect: fn => { handler = fn; connected = true; return () => { connected = false; }; },
    watch: async (_params, _group, threads) => { h.calls.push(`watch:${threads.map(t => t.threadId).join(",")}`); return { success: !watchFails, contentItems: [{ type: "text", text: watchFails ? "watch unavailable" : "watching" }] }; },
  };
  const api = new WebChatApi(h.context, { ...h.config, deviceId }, store);
  const request = (path: string, method = "GET", data?: unknown, headers: Record<string, string> = {}) => api.fetch(new Request(`http://127.0.0.1/api${path}`, {
    method, headers: { ...(data === undefined ? {} : { "content-type": "application/json" }), ...headers }, ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  }));
  const create = async () => {
    const response = await request("/swarms", "POST", { name: "Inbox", project: "owner/repo", strategy: "split" });
    expect(response.status).toBe(201); return (await response.json()).group as SwarmGroup;
  };
  const dispose = () => { api.dispose(); h.api.dispose(); };
  return { ...h, api, request, create, dispose, store,
    connected: () => connected, failWatch: (value: boolean) => { watchFails = value; },
    manage: (threadId: string, tool: string, args: import("../shared/protocol/dynamic_tools.js").JsonValue = {}, turnId = "manager-turn") => handler!({ threadId, turnId, callId: crypto.randomUUID(), namespace: "shepherd", tool, arguments: args }),
  };
}

test("group creation and membership are explicit and never start turns", async () => {
  const h = harness();
  try {
    let group = await h.create();
    expect(group.members).toEqual([]);
    const add = await h.request(`/swarms/${group.id}/members`, "POST", { revision: 1, name: "Solu", assignment: "Review layout" });
    expect(add.status).toBe(201); group = (await add.json()).group;
    expect(group.members[0]?.iconSeed).toBe(group.members[0]?.threadId);
    expect(h.calls.filter(c => c.startsWith("submit:"))).toEqual([]);
    const snapshot = await (await h.request(`/swarms/${group.id}`)).json();
    expect(snapshot.group.members[0].name).toBe("Solu");
    expect(snapshot.manager.conversation.threadId).toBe(group.managerThreadId);
    expect(snapshot.workers[0].conversation.threadId).toBe(group.members[0]!.threadId);
    const opened = await h.request(`/swarms/${group.id}/open`, "POST", { threadId: group.members[0]!.threadId });
    expect(opened.status).toBe(200);
    expect(h.calls.filter(c => c.startsWith("submit:"))).toEqual([]);
    expect((await h.request(`/swarms/${group.id}/open`, "POST", { threadId: "unrelated" })).status).toBe(404);
  } finally { h.dispose(); }
});

test("revision, name, lifecycle and workspace checks precede worker provisioning", async () => {
  const h = harness();
  try {
    let group = await h.create();
    const add = await h.request(`/swarms/${group.id}/members`, "POST", { revision: 1, name: "Solu" }); group = (await add.json()).group;
    const creates = h.calls.filter(c => c === "create").length;
    const stale = await h.request(`/swarms/${group.id}/members`, "POST", { revision: 1, name: "Nala" });
    expect(stale.status).toBe(409); expect((await stale.json()).error.code).toBe("swarm_changed");
    expect((await h.request(`/swarms/${group.id}/members`, "POST", { revision: 2, name: "solu" })).status).toBe(409);
    expect((await h.request(`/swarms/${group.id}/close`, "POST", { revision: 2 })).status).toBe(200);
    const closed = await h.request(`/swarms/${group.id}/members`, "POST", { revision: 3, name: "Nala" });
    expect((await closed.json()).error.code).toBe("swarm_closed");
    expect(h.calls.filter(c => c === "create").length).toBe(creates);
    const local = await (await h.request("/swarms", "POST", { name: "Local", project: "/local/project" })).json();
    const shared = await h.request(`/swarms/${local.group.id}/members`, "POST", { revision: 1, name: "Worker" });
    expect(shared.status).toBe(409); expect((await shared.json()).error.code).toBe("isolated_workspace_required");
  } finally { h.dispose(); }
});

test("interrupt reports each worker's outcome and does not close the group or stop its manager", async () => {
  const h = harness();
  try {
    let group = await h.create();
    for (const name of ["Working", "Failing", "Idle", "Unavailable"]) group = (await (await h.request(`/swarms/${group.id}/members`, "POST", { revision: group.revision, name })).json()).group;
    h.active.set(group.managerThreadId, "manager-turn");
    h.active.set(group.members[0]!.threadId, "worker-turn"); h.active.set(group.members[1]!.threadId, "failed-interrupt");
    h.active.delete(group.members[3]!.threadId);
    h.application.conversation.interruptTurn = async id => { if (id === group.members[1]!.threadId) throw new Error("provider failure"); h.active.set(id, null); };
    const results = await (await h.request(`/swarms/${group.id}/interrupt`, "POST", { revision: group.revision })).json();
    expect(results.results.map((r: { outcome: string }) => r.outcome)).toEqual(["interrupted", "failed", "idle", "unavailable"]);
    expect(h.active.get(group.managerThreadId)).toBe("manager-turn");
    expect(h.api.groups.read(group.id).lifecycle).toBe("active");
    const snapshot = await (await h.request(`/swarms/${group.id}`)).json();
    expect(snapshot.workers[3].state).toBe("unknown");
  } finally { h.dispose(); }
});

test("swarm routes share origin, body and quiescing protection with browser conversations", async () => {
  const h = harness();
  try {
    expect((await h.request("/swarms", "POST", { name: "Bad", project: "~" }, { origin: "https://evil.test" })).status).toBe(403);
    expect(h.calls.filter(c => c === "create")).toEqual([]);
    expect((await h.request("/swarms", "POST", { name: "Bad", project: "~", unknown: true })).status).toBe(400);
    expect((await h.request("/swarms", "POST", { name: "Bad", project: "~" }, { "content-type": "text/plain" })).status).toBe(415);
    expect((await h.request("/swarms", "GET", undefined, { origin: "https://ui.example.test" })).headers.get("access-control-allow-origin")).toBe("https://ui.example.test");
    h.abort.abort(); expect((await h.request("/swarms")).status).toBe(503);
  } finally { h.dispose(); }
});

test("durable group membership survives adapter recreation without restoring bindings or starting turns", async () => {
  const directory = mkdtempSync(join(tmpdir(), "shepherd-swarm-store-"));
  const h = harness(new SqliteSwarmStore(directory));
  try {
    const group = await h.create();
    await h.request(`/swarms/${group.id}/members`, "POST", { revision: 1, name: "Solu" });
    h.api.dispose();
    h.store.close();
    const next = harness(new SqliteSwarmStore(directory));
    try {
      expect(next.api.groups.list()[0]!.members[0]!.name).toBe("Solu");
      expect(next.bindings.size).toBe(0);
      const snapshot = await (await next.request(`/swarms/${group.id}`)).json();
      expect(snapshot.manager.conversation).toBeNull(); expect(snapshot.manager.state).toBe("unknown");
      expect(next.calls.filter(c => c.startsWith("submit:"))).toEqual([]);
    } finally { next.dispose(); next.store.close(); }
    const store = new SqliteSwarmStore(directory), saved = store.read(group.id)!;
    expect(() => store.save({ ...saved, name: "Stale overwrite" }, 1)).toThrow("revision conflict");
    expect(() => store.save({ ...saved, version: 999 } as unknown as SwarmGroup, saved.revision)).toThrow("Invalid swarm record");
    expect(() => store.read("../other")).toThrow("Invalid swarm identity");
    store.close();
  } finally { h.dispose(); h.store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("service rejects duplicate active ownership and concurrent changes", async () => {
  const h = harness();
  try {
    const first = await h.create();
    const service = new SwarmService(h.store, h.api.browser.application.conversation);
    await expect(service.create({ name: "Duplicate", project: "owner/repo", managerThreadId: first.managerThreadId, strategy: "" })).rejects.toThrow("already belongs");
    let release!: () => void;
    h.api.browser.application.conversation.readThread = () => new Promise(resolve => { release = () => resolve({ thread: { id: "worker" } }); });
    const pending = service.addMember(first.id, 1, { threadId: "worker", name: "Solu", assignment: "" });
    await expect(service.close(first.id, 1)).rejects.toThrow("in progress");
    release();
    expect((await pending).members[0]!.threadId).toBe("worker");
  } finally { h.dispose(); }
});

test("rename owns revision checks and serializes provider and record updates", async () => {
  const h = harness();
  try {
    const group = await h.create();
    let started!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { started = resolve; });
    const renamed: string[] = [];
    h.api.browser.application.conversation.setThreadName = async (_threadId, { name }) => {
      renamed.push(name); started();
      await new Promise<void>(resolve => { release = resolve; });
      return { ok: true };
    };
    const first = h.request(`/swarms/${group.id}/rename`, "POST", { revision: 1, name: "First title" });
    await entered;
    const competing = await h.request(`/swarms/${group.id}/rename`, "POST", { revision: 1, name: "Stale title" });
    expect(competing.status).toBe(409);
    expect((await competing.json()).error.code).toBe("swarm_busy");
    await expect(h.api.groups.close(group.id, 1)).rejects.toThrow("in progress");
    release();
    expect((await first).status).toBe(200);
    const stale = await h.request(`/swarms/${group.id}/rename`, "POST", { revision: 1, name: "Stale title" });
    expect((await stale.json()).error.code).toBe("swarm_changed");
    expect(renamed).toEqual(["First title"]);
    expect(h.api.groups.read(group.id)).toMatchObject({ name: "First title", revision: 2 });
    h.api.browser.application.conversation.setThreadName = async () => { throw new Error("provider unavailable"); };
    await expect(h.api.groups.rename(group.id, "Failed title", 2)).rejects.toThrow("provider unavailable");
    expect(h.api.groups.read(group.id)).toMatchObject({ name: "First title", revision: 2 });
    // A failed provider operation must release the mutation guard.
    await h.api.groups.close(group.id, 2);
  } finally { h.dispose(); }
});

test("renaming a saved manager after restart attaches it without starting a turn", async () => {
  const store = memoryStore(), first = harness(store);
  let group: SwarmGroup;
  try { group = await first.create(); } finally { first.dispose(); }
  const resumed = harness(store);
  try {
    const names: string[] = [];
    resumed.api.browser.application.conversation.setThreadName = async (threadId, { name }) => {
      if (!resumed.active.has(threadId)) throw new Error("thread not loaded");
      names.push(name); return { ok: true };
    };
    const response = await resumed.request(`/swarms/${group.id}/rename`, "POST", { revision: group.revision, name: "Resumed title" });
    expect(response.status).toBe(200);
    expect(names).toEqual(["Resumed title"]);
    expect(resumed.api.groups.read(group.id)).toMatchObject({ name: "Resumed title", revision: 2 });
    expect(resumed.calls.filter(call => call === "resume")).toHaveLength(1);
    expect(resumed.calls.some(call => call.startsWith("submit:"))).toBe(false);
  } finally { resumed.dispose(); }
});

test("web serves chat, teams and events through one listener", async () => {
  const h = harness();
  const assets = async () => new Map([["/index.html", { body: new TextEncoder().encode("web screen"), contentType: "text/html" }]]);
  const web = createWebChatAdapter(h.context, { ...h.config, port: 0 }, h.store, undefined, assets);
  try {
    await web.start();
    expect(await (await fetch(web.url()!)).text()).toBe("web screen");
    expect((await fetch(`${web.url()}/api/health`, { headers: { origin: "https://evil.test" } })).status).toBe(403);
    const created = await (await fetch(`${web.url()}/api/swarms`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Team", project: "owner/repo" }) })).json();
    const handles = (await (await fetch(`${web.url()}/api/conversations`)).json()).conversations;
    expect(handles.map((c: { threadId: string }) => c.threadId)).toContain(created.group.managerThreadId);
    const abort = new AbortController();
    const feed = await fetch(`${web.url()}/api/swarms/events`, { signal: abort.signal });
    expect(feed.headers.get("content-type")).toBe("text/event-stream");
    const reader = feed.body!.getReader(); expect(new TextDecoder().decode((await reader.read()).value)).toContain(": connected");
    await reader.cancel(); abort.abort();
  } finally { await web.stop(); h.dispose(); }
});

test("web configuration validates the shared listener and team storage path", () => {
  const definition = createWebSurface(() => memoryStore());
  expect(() => definition.configure({ SHEPHERD_WEB_PORT: "bad" })).toThrow("SHEPHERD_WEB_PORT");
  expect(() => definition.configure({ SHEPHERD_WEB_ORIGINS: "http://public.test" })).toThrow("SHEPHERD_WEB_ORIGINS");
  expect(() => definition.configure({ SHEPHERD_SWARM_STATE_DIR: "relative" })).toThrow("absolute");
  expect(() => definition.configure({})).not.toThrow();
});

test("observations keep active turns, pending decisions and terminal history distinct", async () => {
  const h = harness();
  try {
    const group = await h.create();
    const response = await h.request(`/swarms/${group.id}/members`, "POST", { revision: 1, name: "Solu", assignment: "First line\nSecond line" });
    expect(response.status).toBe(201);
    const worker = (await response.json()).group.members[0].threadId;
    const getState = h.context.ingress.getThreadState.bind(h.context.ingress);
    h.context.ingress.getThreadState = id => ({ ...getState(id), backgroundTaskCount: id === worker ? 2 : 0 });
    h.application.conversation.listThreadTurns = async () => ({ data: [{ id: "finished", status: "completed", completedAt: 1704067200, items: [] }], nextCursor: null, backwardsCursor: null });
    let snapshot = await (await h.request(`/swarms/${group.id}`)).json();
    expect(snapshot.workers[0].state).toBe("completed");
    expect(snapshot.workers[0].lastActivityAt).toBe("2024-01-01T00:00:00.000Z");
    expect(snapshot.workers[0].backgroundTaskCount).toBe(2);
    h.active.set(worker, "next-turn");
    snapshot = await (await h.request(`/swarms/${group.id}`)).json();
    expect(snapshot.workers[0].state).toBe("running");
    h.context.approvals.listApprovals = () => [{ status: "pending" }] as never;
    snapshot = await (await h.request(`/swarms/${group.id}`)).json();
    expect(snapshot.workers[0].state).toBe("needs-attention");
    expect(snapshot.workers[0].activeTurnId).toBe("next-turn");
    expect(snapshot.group.lifecycle).toBe("active");
  } finally { h.dispose(); }
});

test("aggregate feed invalidates membership and lifecycle without one subscription per worker", async () => {
  const h = harness();
  const abort = new AbortController();
  try {
    const group = await h.create();
    const response = await h.api.fetch(new Request("http://127.0.0.1/api/swarms/events", { signal: abort.signal }));
    const reader = response.body!.getReader();
    await reader.read(); // connection greeting
    await reader.read(); // initial group creation replay
    await h.request(`/swarms/${group.id}/members`, "POST", { revision: 1, name: "Solu" });
    const event = new TextDecoder().decode((await reader.read()).value);
    expect(event).toContain("event: swarm"); expect(event).toContain(group.id);
    await reader.cancel();
  } finally { abort.abort(); h.dispose(); }
});

test("a missing web UI build fails before binding a listener", async () => {
  const h = harness();
  let bound = false;
  const adapter = createWebChatAdapter(h.context, h.config, h.store, () => { bound = true; throw new Error("Unexpected listener"); }, async () => new Map());
  try {
    await expect(adapter.start()).rejects.toThrow("Browser UI entry is missing");
    expect(bound).toBe(false);
  } finally { await adapter.stop(); h.dispose(); }
});


test("new conversation needs only a project; manager authority comes from caller identity and active turn", async () => {
  const h = harness(memoryStore(), true);
  try {
    const response = await h.request("/swarms", "POST", { project: "owner/repo" });
    expect(response.status).toBe(201);
    const group = (await response.json()).group;
    expect(group.name).toBe("New conversation");
    expect(h.calls.filter(c => c.startsWith("submit:"))).toEqual([]);
    await expect(h.manage(group.managerThreadId, "swarm_status")).rejects.toThrow("active manager");
    h.active.set(group.managerThreadId, "manager-turn");
    await expect(h.manage(group.managerThreadId, "swarm_status", {}, "stale-turn")).rejects.toThrow("active manager");
    h.active.set("unrelated", "manager-turn");
    await expect(h.manage("unrelated", "swarm_status")).rejects.toThrow("active manager");
    await expect(h.manage(group.managerThreadId, "swarm_status", { groupId: "forged" })).rejects.toThrow("Unexpected");
    expect((await h.manage(group.managerThreadId, "swarm_status") as { group: SwarmGroup }).group.id).toBe(group.id);
  } finally { h.dispose(); }
  expect(h.connected()).toBe(false);
});

test("delegation watches before sending, appears in saved roster, and deduplicates retries", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create(); h.active.set(group.managerThreadId, "manager-turn");
    const submit = h.context.ingress.submitTurn;
    h.context.ingress.submitTurn = (threadId, request) => {
      expect(request.source).toBe("swarm_assignment");
      expect(request).not.toHaveProperty("model");
      return submit(threadId, request);
    };
    const args = { name: "Solu", assignment: "Review layout.\nRun checks.", requestId: "layout-1" };
    const result = await h.manage(group.managerThreadId, "swarm_delegate", args) as { threadId: string };
    expect(h.calls.findIndex(c => c.startsWith("watch:"))).toBeLessThan(h.calls.indexOf(`submit:${result.threadId}`));
    expect(h.api.groups.read(group.id).members[0]).toMatchObject({ threadId: result.threadId, name: "Solu", dispatches: [{ key: "layout-1", status: "sent", turnId: "turn-1" }] });
    expect(await h.manage(group.managerThreadId, "swarm_delegate", args)).toMatchObject({ duplicate: true, status: "sent" });
    expect(h.calls.filter(c => c.startsWith("submit:"))).toEqual([`submit:${result.threadId}`]);
    await expect(h.manage(result.threadId, "swarm_status", {}, "turn-1")).rejects.toThrow("active manager");
    await expect(h.manage(group.managerThreadId, "swarm_delegate", { ...args, name: "Another" })).rejects.toThrow("requestId already");
    await expect(h.manage(group.managerThreadId, "swarm_send", { threadId: result.threadId, message: "Follow up", requestId: "layout-2" })).rejects.toThrow("Worker is active");
    await h.manage(group.managerThreadId, "swarm_interrupt", { threadId: result.threadId });
    expect(await h.manage(group.managerThreadId, "swarm_send", { threadId: result.threadId, message: "Follow up", requestId: "layout-2" })).toMatchObject({ status: "sent" });
    expect(h.api.groups.read(group.id).lifecycle).toBe("active");
  } finally { h.dispose(); }
});

test("a selected model runs the first Swarm assignment without a setup turn", async () => {
  const h = harness(memoryStore(), true);
  try {
    const parent = await (await h.request("/conversations", "POST", { project: "owner/repo" })).json();
    h.active.set(parent.threadId, "manager-turn");
    const provider = h.application.conversation.listProviders()[0]!;
    const capabilities = { ...provider.capabilities, modelCatalogScope: "provider" as const };
    const luna: ModelSummary = { id: "gpt-6-luna", displayName: "Luna", description: "", hidden: true, isDefault: false,
      inputModalities: ["text"], supportedEfforts: null, defaultEffort: null };
    const catalogs: ListModelsRequest[] = [];
    Object.assign(h.application.conversation, {
      listProviders: () => [{ ...provider, capabilities }, { ...provider, id: "other", isDefault: false, capabilities },
        { ...provider, id: "fixed", isDefault: false, capabilities: { ...capabilities, modelSelection: false } }],
      async listModels(query: ListModelsRequest) {
        catalogs.push(query);
        if (!query.cursor) return { data: [], nextCursor: "next" };
        return { data: query.provider === provider.id ? [luna, { ...luna, id: "image-only", inputModalities: ["image"] }] : [], nextCursor: null };
      },
    });
    const args = { name: "Luna", assignment: "Read README.md", requestId: "readme", model: luna.id };
    await expect(h.manage(parent.threadId, "swarm_delegate", { ...args, provider: "other" })).rejects.toThrow('unavailable for provider "other"');
    await expect(h.manage(parent.threadId, "swarm_delegate", { ...args, provider: "fixed" })).rejects.toThrow("does not support modelSelection");
    await expect(h.manage(parent.threadId, "swarm_delegate", { ...args, model: "image-only" })).rejects.toThrow("does not support text inputs");
    expect(h.store.list()).toEqual([]);
    expect(h.calls.filter(call => call === "create")).toHaveLength(1);

    const submit = h.context.ingress.submitTurn;
    h.context.ingress.submitTurn = (threadId, request) => {
      expect(h.calls).toContain(`watch:${threadId}`);
      expect(h.instructions.get(threadId)).toContain("You are a worker delegated");
      expect(request).toEqual({ input: [{ type: "text", text: args.assignment }], model: luna.id, source: "swarm_assignment" });
      return submit(threadId, request);
    };
    const worker = await h.manage(parent.threadId, "swarm_delegate", args) as { threadId: string; turnId: string };
    expect(catalogs.at(-1)).toMatchObject({ provider: provider.id, cursor: "next", includeHidden: true });
    expect(catalogs.at(-1)?.threadId).toBeUndefined();
    const count = catalogs.length;
    expect(await h.manage(parent.threadId, "swarm_delegate", { ...args, model: "different-model" })).toMatchObject({ duplicate: true, turnId: worker.turnId });
    expect(catalogs).toHaveLength(count);
    expect(h.calls.filter(call => call.startsWith("submit:"))).toEqual([`submit:${worker.threadId}`]);
    await expect(h.manage(parent.threadId, "swarm_delegate", { ...args, requestId: "new" })).rejects.toThrow("first Swarm assignment");
  } finally { h.dispose(); }
});

test("a conversation-scoped model catalog is checked before adding or starting a worker", async () => {
  const h = harness(memoryStore(), true);
  try {
    const parent = await (await h.request("/conversations", "POST", { project: "owner/repo" })).json();
    h.active.set(parent.threadId, "manager-turn");
    const scopes: string[] = [];
    Object.assign(h.application.conversation, {
      async listModels(query: ListModelsRequest) {
        expect(query.provider).toBe("fixture");
        expect(query.threadId).toBeDefined();
        scopes.push(query.threadId!);
        return { data: [], nextCursor: null };
      },
    });
    await expect(h.manage(parent.threadId, "swarm_delegate", { name: "Worker", assignment: "Inspect", requestId: "inspect", provider: "fixture", model: "missing" })).rejects.toThrow('unavailable for provider "fixture"');
    expect(scopes).toHaveLength(1);
    expect(scopes[0]).not.toBe(parent.threadId);
    expect(h.store.list()).toEqual([]);
    expect(h.calls.some(call => call.startsWith("submit:") || call.startsWith("watch:"))).toBe(false);
    const handles = (await (await h.request("/conversations")).json()).conversations;
    expect(handles.map((handle: { threadId: string }) => handle.threadId)).toEqual([parent.threadId]);
  } finally { h.dispose(); }
});

test("watch failure leaves a recoverable unsent worker; ambiguous delivery remains pending across recreation", async () => {
  const store = memoryStore(), h = harness(store, true);
  const group = await h.create(); h.active.set(group.managerThreadId, "manager-turn");
  const args = { name: "Solu", assignment: "Review", requestId: "review-1" };
  try {
    h.failWatch(true);
    await expect(h.manage(group.managerThreadId, "swarm_delegate", args)).rejects.toThrow("watch unavailable");
    expect(h.api.groups.read(group.id).members).toHaveLength(1);
    expect(h.calls.some(c => c.startsWith("submit:"))).toBe(false);
    h.failWatch(false);
    h.context.ingress.submitTurn = async () => { throw new Error("connection lost after acceptance"); };
    await expect(h.manage(group.managerThreadId, "swarm_delegate", args)).rejects.toThrow("connection lost");
    expect(h.api.groups.read(group.id).members[0]!.dispatches![0]!.status).toBe("pending");
  } finally { h.dispose(); }
  const next = harness(store, true);
  try {
    await next.request(`/swarms/${group.id}/open`, "POST", { threadId: group.managerThreadId });
    next.active.set(group.managerThreadId, "manager-turn");
    expect(await next.manage(group.managerThreadId, "swarm_delegate", args)).toMatchObject({ status: "pending", duplicate: true });
    expect(next.calls.some(c => c.startsWith("submit:"))).toBe(false);
    await next.manage(group.managerThreadId, "swarm_status");
    expect(next.calls.some(c => c.startsWith("watch:"))).toBe(true);
    expect(next.calls.some(c => c === "resume")).toBe(true);
  } finally { next.dispose(); }
});

test("reports, decisions, and interrupts are restricted to the manager's actual workers", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create(); h.active.set(group.managerThreadId, "manager-turn");
    const result = await h.manage(group.managerThreadId, "swarm_delegate", { name: "Solu", assignment: "Review", requestId: "review-1" }) as { threadId: string };
    const report = await h.manage(group.managerThreadId, "swarm_report", { threadId: result.threadId }) as { dispatches: unknown[]; history: string };
    expect(report.dispatches).toHaveLength(1); expect(report.history).toContain("data");
    for (const tool of ["swarm_report", "swarm_interrupt", "swarm_decide", "swarm_send"]) await expect(h.manage(group.managerThreadId, tool, { threadId: group.managerThreadId })).rejects.toThrow("not in this manager");
    await expect(h.manage(group.managerThreadId, "swarm_decide", { threadId: result.threadId, approvalId: "invented", decision: "approve" })).rejects.toThrow("current pending");
    const approval = h.approvals.create({ approvalId: "permission-1", kind: "permission", activity: { kind: "command", command: "bun test", cwd: null, result: null }, reason: null, choices: [{ value: "allow-once", label: "Allow", intent: "allow" }] }, { threadId: result.threadId, sessionId: "session" });
    await expect(h.manage(group.managerThreadId, "swarm_decide", { threadId: result.threadId, approvalId: approval.approvalId, decision: "invented" })).rejects.toThrow("offered");
    expect(await h.manage(group.managerThreadId, "swarm_decide", { threadId: result.threadId, approvalId: approval.approvalId, decision: "allow-once" })).toEqual({ applied: true });
    const current = h.api.groups.read(group.id); await h.api.groups.close(group.id, current.revision);
    expect(await h.manage(group.managerThreadId, "swarm_status")).toMatchObject({ group: null, workers: [] });
  } finally { h.dispose(); }
});

test("a turn-specific report finds the matching dispatch, reply, and pending decisions", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create();
    const manager = group.managerThreadId;
    h.active.set(manager, "manager-turn");
    const { threadId, turnId } = await h.manage(manager, "swarm_delegate", { name: "Luna", assignment: "Review", requestId: "review" }) as { threadId: string; turnId: string };
    h.active.set(threadId, null);
    const followUp = "follow-up-turn";
    h.context.ingress.submitTurn = async id => { h.active.set(id, followUp); return { ok: true, turnId: followUp }; };
    await h.manage(manager, "swarm_send", { threadId, message: "Check the fix", requestId: "check" });
    const first: HistoryTurn = { id: turnId, status: "completed", error: null, itemsView: "summary", startedAt: null, completedAt: null, durationMs: null, items: [
      { id: "progress", type: "assistant_message", phase: "interim", text: "Reviewing" },
      { id: "answer", type: "assistant_message", phase: "final", text: "Review complete" },
      { id: "subagent", type: "assistant_message", parentItemId: "delegate", phase: "final", text: "Subagent reply" },
    ] };
    const next: HistoryTurn = { ...first, id: followUp, status: "in_progress", items: [
      { id: "partial", type: "assistant_message", text: "Still checking" },
    ] };
    Object.assign(h.application.conversation, {
      async listThreadTurns(id: string, request: ListThreadTurnsRequest): Promise<ListThreadTurnsResponse> {
        expect(id).toBe(threadId);
        expect(request.itemsView).toBe("summary");
        return request.cursor === "older" ? { data: [first], nextCursor: null, backwardsCursor: null }
          : { data: [next], nextCursor: "older", backwardsCursor: null };
      },
    });
    const approval = h.approvals.create({ approvalId: "native-permission", kind: "permission", activity: { kind: "command", command: "bun test", cwd: null, result: null }, reason: null,
      choices: [{ value: "allow-once", label: "Allow", intent: "allow" }] }, { threadId, sessionId: "session", turnId: followUp });

    expect(await h.manage(manager, "swarm_report", { threadId, turnId })).toMatchObject({
      turnId, status: "completed", dispatch: { key: "review", status: "sent", turnId }, finalReply: "Review complete", approvals: [],
    });
    expect(await h.manage(manager, "swarm_report", { threadId, turnId: followUp })).toMatchObject({
      turnId: followUp, status: "in_progress", dispatch: { key: "check", status: "sent", turnId: followUp }, finalReply: null,
      approvals: [{ approvalId: approval.approvalId }],
    });
    expect(await h.manage(manager, "swarm_report", { threadId, turnId: "absent" })).toMatchObject({ status: null, dispatch: null, finalReply: null, approvals: [] });
    await expect(h.manage(manager, "swarm_report", { threadId, turnId, cursor: "older" })).rejects.toThrow("either a turnId or a history cursor");
  } finally { h.dispose(); }
});

test("the roster shows the latest dispatch's task and status independently of other worker turns", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create();
    const manager = group.managerThreadId;
    h.active.set(manager, "manager-turn");
    const { threadId, turnId: first } = await h.manage(manager, "swarm_delegate", { name: "Luna", assignment: "Original task", requestId: "first" }) as { threadId: string; turnId: string };
    h.active.set(threadId, null);
    const followUp = "follow-up";
    h.context.ingress.submitTurn = async id => { h.active.set(id, followUp); return { ok: true, turnId: followUp }; };
    await h.manage(manager, "swarm_send", { threadId, message: "Latest task", requestId: "second" });
    const turn = (id: string, text: string, status: HistoryTurn["status"]): HistoryTurn => ({
      id, status, error: null, itemsView: "summary", startedAt: null, completedAt: null, durationMs: null,
      items: [{ id, type: "user_message", content: [{ type: "text", text }] }],
    });
    const earlier = turn(first, "Original task", "completed");
    const newest = turn(followUp, "Latest task", "in_progress");
    let historyReads = 0;
    Object.assign(h.application.conversation, {
      async listThreadTurns(id: string, request: ListThreadTurnsRequest): Promise<ListThreadTurnsResponse> {
        if (id === threadId && request.itemsView === "summary") historyReads += 1;
        return { data: id === threadId ? [turn("unrelated", "Unrelated text", "completed"), newest, earlier] : [], nextCursor: null, backwardsCursor: null };
      },
    });
    const snapshot = async () => (await h.request(`/swarms/${group.id}`)).json();
    const before = await snapshot();
    expect(before.group.members[0].assignment).toBe("Original task");
    expect(before.workers[0].latestDispatch).toEqual({ turnId: followUp, task: "Latest task", state: "running" });
    expect((await snapshot()).workers[0].latestDispatch.state).toBe("running");
    expect(historyReads).toBe(1);

    const permission = {
      approvalId: "permission", kind: "permission" as const,
      activity: { kind: "command" as const, command: "bun test", cwd: null, result: null }, reason: null,
      choices: [{ value: "allow-once", label: "Allow", intent: "allow" as const }],
    };
    h.approvals.create(permission, { threadId, sessionId: "session", turnId: first });
    expect((await snapshot()).workers[0].latestDispatch.state).toBe("running");
    const currentApproval = h.approvals.create({ ...permission, approvalId: "current-permission" }, { threadId, sessionId: "session", turnId: followUp });
    expect((await snapshot()).workers[0].latestDispatch.state).toBe("needs-attention");
    h.approvals.markExpired(threadId, currentApproval.approvalId);

    h.active.set(threadId, null);
    h.publish(before.workers[0].conversation.id, { id: "completion", type: "turn.completed", threadId, sessionId: "session", ts: new Date().toISOString(), payload: { turnId: followUp } });
    expect((await snapshot()).workers[0].latestDispatch).toMatchObject({ state: "completed", task: "Latest task" });
    expect(historyReads).toBe(2);
    newest.status = "completed";
    h.active.set(threadId, "background-turn");
    h.publish(before.workers[0].conversation.id, { id: "background", type: "turn.started", threadId, sessionId: "session", ts: new Date().toISOString(), payload: { turnId: "background-turn", trigger: "background" } });
    expect((await snapshot()).workers[0]).toMatchObject({ activeTurnId: "background-turn", latestDispatch: { turnId: followUp, state: "completed" } });

    h.active.set(threadId, null);
    h.context.ingress.submitTurn = async () => { throw new Error("delivery uncertain"); };
    await expect(h.manage(manager, "swarm_send", { threadId, message: "New task", requestId: "third" })).rejects.toThrow("delivery uncertain");
    expect((await snapshot()).workers[0].latestDispatch).toEqual({ turnId: null, task: null, state: "delivery-unconfirmed" });
  } finally { h.dispose(); }
});


test("interrupting the manager during provisioning prevents assignment dispatch", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create(); h.active.set(group.managerThreadId, "manager-turn");
    const create = h.api.browser.create.bind(h.api.browser);
    h.api.browser.create = async (...args) => { const worker = await create(...args); h.active.set(group.managerThreadId, null); return worker; };
    await expect(h.manage(group.managerThreadId, "swarm_delegate", { name: "Solu", assignment: "Review", requestId: "review-1" })).rejects.toThrow("manager turn ended");
    expect(h.api.groups.read(group.id).members).toEqual([]);
    expect(h.calls.some(c => c.startsWith("submit:"))).toBe(false);
    expect(h.api.browser.listConversations()).toHaveLength(1);
  } finally { h.dispose(); }
});

test("manager cancellation after recording a pending receipt prevents submission", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create(); h.active.set(group.managerThreadId, "manager-turn");
    const dispatch = h.api.groups.dispatch.bind(h.api.groups);
    h.api.groups.dispatch = async (...args) => {
      const result = await dispatch(...args);
      if (args[2].status === "pending") h.active.set(group.managerThreadId, null);
      return result;
    };
    await expect(h.manage(group.managerThreadId, "swarm_delegate", { name: "Solu", assignment: "Review", requestId: "cancelled-1" })).rejects.toThrow("manager turn ended");
    expect(h.calls.some(c => c.startsWith("submit:"))).toBe(false);
    const saved = h.api.groups.read(group.id);
    expect(saved.members[0]!.dispatches).toEqual([{ key: "cancelled-1", status: "pending", turnId: null }]);
    h.active.set(group.managerThreadId, "manager-turn");
    expect(await h.manage(group.managerThreadId, "swarm_delegate", { name: "Solu", assignment: "Review", requestId: "cancelled-1" })).toMatchObject({ duplicate: true, status: "pending" });
    expect(h.calls.some(c => c.startsWith("submit:"))).toBe(false);
  } finally { h.dispose(); }
});

test("ordinary chats have zero workers without allocating groups; first delegation creates one team", async () => {
  const h = harness(memoryStore(), true);
  try {
    const parent = await (await h.request("/conversations", "POST", { project: "owner/repo" })).json();
    h.active.set(parent.threadId, "manager-turn");
    for (let i = 0; i < 3; i++) expect(await h.manage(parent.threadId, "swarm_status")).toMatchObject({ group: null, workers: [] });
    expect(h.store.list()).toHaveLength(0);
    await expect(h.manage(parent.threadId, "swarm_delegate", { name: "Bad", assignment: "", requestId: "bad" })).rejects.toThrow("Invalid assignment");
    expect(h.store.list()).toHaveLength(0);
    const assignment = { name: "Research", assignment: "Inspect the implementation", requestId: "first" };
    const worker = await h.manage(parent.threadId, "swarm_delegate", assignment) as { threadId: string };
    expect(h.store.list()).toHaveLength(1);
    expect(h.store.list()[0]!.managerThreadId).toBe(parent.threadId);
    expect(await h.manage(parent.threadId, "swarm_delegate", assignment)).toMatchObject({ duplicate: true, threadId: worker.threadId });
    const handles = (await (await h.request("/conversations")).json()).conversations;
    expect(handles.map((c: { threadId: string }) => c.threadId)).toEqual([parent.threadId]);
    const resumed = await (await h.request("/conversations", "POST", { threadId: parent.threadId })).json();
    expect(resumed.id).toBe(parent.id);
    const group = h.store.list()[0]!;
    const inspected = await (await h.request(`/swarms/${group.id}/open`, "POST", { threadId: worker.threadId })).json();
    expect(inspected.threadId).toBe(worker.threadId);
    expect((await h.request(`/conversations/${inspected.id}/messages`, "POST", { text: "bypass" })).status).toBe(403);
    expect((await h.request("/conversations", "POST", { threadId: worker.threadId })).status).toBe(403);
    h.active.set(worker.threadId, "manager-turn");
    await expect(h.manage(worker.threadId, "swarm_status")).rejects.toThrow("active manager");
    await h.api.groups.close(group.id, group.revision);
    await expect(h.manage(worker.threadId, "swarm_delegate", assignment)).rejects.toThrow("active manager");
    expect((await h.request("/swarms", "POST", { managerThreadId: worker.threadId })).status).toBe(403);
  } finally { h.dispose(); }
});

test("resuming a repo conversation with recovered identity permits lazy delegation", async () => {
  const h = harness(memoryStore(), true);
  try {
    const parent = await (await h.request("/conversations", "POST", { project: "owner/repo" })).json();
    await h.request(`/conversations/${parent.id}`, "DELETE");
    // The core restores the verified origin as repository identity while retaining the checkout cwd.
    h.application.getSurfaceProject = () => "owner/repo";
    const resumed = await (await h.request("/conversations", "POST", { threadId: parent.threadId })).json();
    expect(resumed.project).toBe("owner/repo");
    h.active.set(parent.threadId, "manager-turn");
    const worker = await h.manage(parent.threadId, "swarm_delegate", { name: "Review", assignment: "Inspect", requestId: "resume-1" }) as { threadId: string };
    expect(h.store.list()[0]).toMatchObject({ project: "owner/repo", managerThreadId: parent.threadId });
    expect(h.calls).toContain(`submit:${worker.threadId}`);
  } finally { h.dispose(); }
});

test("ordinary local chats remain usable without allocating an unusable team", async () => {
  const h = harness(memoryStore(), true);
  try {
    const parent = await (await h.request("/conversations", "POST", { project: "/local/project" })).json();
    h.active.set(parent.threadId, "manager-turn");
    expect(await h.manage(parent.threadId, "swarm_status")).toMatchObject({ group: null });
    await expect(h.manage(parent.threadId, "swarm_delegate", { name: "Worker", assignment: "Inspect", requestId: "local" })).rejects.toThrow("owner/repo");
    expect(h.store.list()).toHaveLength(0);
  } finally { h.dispose(); }
});

test("saved workers stay hidden in paginated active and archived listings after restart", async () => {
  const store = memoryStore();
  const first = harness(store, true);
  const group = await first.create();
  first.active.set(group.managerThreadId, "manager-turn");
  const worker = await first.manage(group.managerThreadId, "swarm_delegate", { name: "Review", assignment: "Inspect", requestId: "saved" }) as { threadId: string };
  first.dispose();
  const resumed = harness(store, true);
  try {
    resumed.application.conversation.listStoredThreads = async () => ({ threads: [{ threadId: group.managerThreadId }, { threadId: worker.threadId }], nextCursor: "next-page" }) as never;
    for (const suffix of ["", "?archived=true"]) {
      const page = await (await resumed.request(`/threads${suffix}`)).json();
      expect(page.threads.map((t: { threadId: string }) => t.threadId)).toEqual([group.managerThreadId]);
      expect(page.nextCursor).toBe("next-page");
    }
    resumed.active.set(group.managerThreadId, "manager-turn"); resumed.active.set(worker.threadId, null);
    await resumed.request("/conversations", "POST", { threadId: group.managerThreadId });
    resumed.active.set(group.managerThreadId, "manager-turn");
    expect(await resumed.manage(group.managerThreadId, "swarm_status")).toMatchObject({ group: { id: group.id } });
    expect(resumed.calls.some(c => c === `watch:${worker.threadId}`)).toBe(true);
    expect(resumed.calls.some(c => c.startsWith("submit:"))).toBe(false);
  } finally { resumed.dispose(); }
});

test("accepted worker send records its sent receipt if the team closes before submission resolves", async () => {
  const h = harness(undefined, true);
  try {
    const group = await h.create();
    h.active.set(group.managerThreadId, "manager-turn");
    const worker = await h.manage(group.managerThreadId, "swarm_delegate", {
      name: "Solu", assignment: "Review", requestId: "initial-assignment",
    }) as { threadId: string };
    h.active.set(worker.threadId, null);

    let submitted!: () => void;
    let finish!: (result: { turnId: string }) => void;
    const submissionStarted = new Promise<void>(resolve => { submitted = resolve; });
    h.context.ingress.submitTurn = async () => {
      submitted();
      return await new Promise(resolve => { finish = resolve; });
    };

    const sending = h.manage(group.managerThreadId, "swarm_send", {
      threadId: worker.threadId, message: "Follow up", requestId: "close-race",
    });
    await submissionStarted;
    const current = h.api.groups.read(group.id);
    await h.api.groups.close(group.id, current.revision);
    finish({ turnId: "accepted-worker-turn" });

    await expect(sending).resolves.toMatchObject({ status: "sent", turnId: "accepted-worker-turn" });
    expect(h.api.groups.read(group.id).members[0]!.dispatches?.find(d => d.key === "close-race"))
      .toEqual({ key: "close-race", status: "sent", turnId: "accepted-worker-turn" });
  } finally { h.dispose(); }
});

test("closed teams only allow pending dispatch finalization and exact sent retries", async () => {
  const h = harness();
  try {
    let group = await h.create();
    group = (await (await h.request(`/swarms/${group.id}/members`, "POST", { revision: group.revision, name: "Solu" })).json()).group;
    const workerId = group.members[0]!.threadId;
    group = await h.api.groups.dispatch(group.id, workerId, { key: "in-flight", status: "pending", turnId: null });
    group = await h.api.groups.close(group.id, group.revision);

    group = await h.api.groups.dispatch(group.id, workerId, { key: "in-flight", status: "sent", turnId: "accepted-turn" });
    expect(group.lifecycle).toBe("closed");
    expect(group.members[0]!.dispatches).toContainEqual({ key: "in-flight", status: "sent", turnId: "accepted-turn" });
    const revisionAfterFinalize = group.revision;

    const duplicate = await h.api.groups.dispatch(group.id, workerId, { key: "in-flight", status: "sent", turnId: "accepted-turn" });
    expect(duplicate.revision).toBe(revisionAfterFinalize);
    await expect(h.api.groups.dispatch(group.id, workerId, { key: "fresh", status: "pending", turnId: null })).rejects.toThrow("closed");
    await expect(h.api.groups.dispatch(group.id, workerId, { key: "fresh-sent", status: "sent", turnId: "invented-turn" })).rejects.toThrow("pending assignment");
    await expect(h.api.groups.dispatch(group.id, workerId, { key: "in-flight", status: "sent", turnId: "rewritten-turn" })).rejects.toThrow("pending assignment");
    await expect(h.api.groups.dispatch(group.id, workerId, { key: "in-flight", status: "pending", turnId: null })).rejects.toThrow("closed");
  } finally { h.dispose(); }
});

test("worker stays hidden and read-only while membership persistence is delayed", async () => {
  const h = harness(memoryStore());
  try {
    const group = await h.create();
    const add = h.api.groups.addMember.bind(h.api.groups);
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    let created!: { id: string; threadId: string };
    const create = h.api.browser.create.bind(h.api.browser);
    h.api.browser.create = async (...args: Parameters<typeof h.api.browser.create>) => {
      created = await create(...args);
      return created;
    };
    h.api.groups.addMember = async (...args: Parameters<typeof h.api.groups.addMember>) => {
      entered();
      await gate;
      return add(...args);
    };
    const membership = h.request(`/swarms/${group.id}/members`, "POST", { revision: group.revision, name: "Solu", assignment: "Review" });
    await started;
    expect(created).toBeDefined();
    expect(h.instructions.get(created.threadId)).toContain("worker delegated");
    const conversations = (await (await h.request("/conversations")).json()).conversations as Array<{ id: string; threadId: string }>;
    expect(conversations.some(c => c.threadId === created.threadId)).toBe(false);
    expect((await h.request("/conversations", "POST", { threadId: created.threadId })).status).toBe(403);
    expect((await h.request(`/conversations/${created.id}/messages`, "POST", { text: "bypass" })).status).toBe(403);
    release();
    await membership;
  } finally { h.dispose(); }
});

test("native delegation keeps a newly-created worker reserved until membership is saved", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create();
    h.active.set(group.managerThreadId, "manager-turn");
    let created!: { id: string; threadId: string };
    const create = h.api.browser.create.bind(h.api.browser);
    h.api.browser.create = async (...args: Parameters<typeof h.api.browser.create>) => {
      created = await create(...args);
      return created;
    };
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const add = h.api.groups.addMember.bind(h.api.groups);
    h.api.groups.addMember = async (...args: Parameters<typeof h.api.groups.addMember>) => {
      entered(); await gate; return add(...args);
    };
    const delegation = h.manage(group.managerThreadId, "swarm_delegate", { name: "Native", assignment: "Inspect", requestId: "native-race" });
    await started;
    expect(created).toBeDefined();
    expect(h.instructions.get(created.threadId)).toContain("worker delegated");
    expect((await (await h.request("/conversations")).json()).conversations.some((c: { threadId: string }) => c.threadId === created.threadId)).toBe(false);
    expect((await h.request("/conversations", "POST", { threadId: created.threadId })).status).toBe(403);
    release();
    await delegation;
  } finally { h.dispose(); }
});

test("attaching an existing idle conversation applies worker instructions to its open handle", async () => {
  const h = harness(memoryStore());
  try {
    const group = await h.create();
    const existing = await (await h.request("/conversations", "POST", { project: "~" })).json();
    const attached = await h.request(`/swarms/${group.id}/members`, "POST", {
      revision: group.revision, name: "Existing", assignment: "Inspect", threadId: existing.threadId,
    });
    expect(attached.status).toBe(201);
    expect(h.instructions.get(existing.threadId)).toContain("worker delegated");
    expect((await h.request(`/conversations/${existing.id}/messages`, "POST", { text: "direct" })).status).toBe(403);
  } finally { h.dispose(); }
});

test("attaching a stored conversation checks activity after it resumes", async () => {
  const h = harness(memoryStore());
  try {
    const group = await h.create();
    const attached = await h.request(`/swarms/${group.id}/members`, "POST", {
      revision: group.revision, name: "Stored", assignment: "Inspect", threadId: "stored",
    });
    expect(attached.status).toBe(201);
    expect(h.instructions.get("stored")).toContain("worker delegated");
  } finally { h.dispose(); }
});

test("worker attachment rejects active conversations and restores manager instructions after persistence failure", async () => {
  const h = harness(memoryStore());
  try {
    const group = await h.create();
    const active = await (await h.request("/conversations", "POST", { project: "~" })).json();
    h.active.set(active.threadId, "turn-1");
    const blocked = await h.request(`/swarms/${group.id}/members`, "POST", {
      revision: group.revision, name: "Busy", assignment: "Wait", threadId: active.threadId,
    });
    expect(blocked.status).toBe(409);
    expect((await (await h.request(`/swarms/${group.id}`)).json()).group.members).toHaveLength(0);

    const failed = await (await h.request("/conversations", "POST", { project: "~" })).json();
    const originalAdd = h.api.groups.addMember.bind(h.api.groups);
    h.api.groups.addMember = async () => { throw new Error("store unavailable"); };
    const response = await h.request(`/swarms/${group.id}/members`, "POST", {
      revision: group.revision, name: "Failed", assignment: "Restore", threadId: failed.threadId,
    });
    expect(response.status).toBe(502);
    expect(h.instructions.get(failed.threadId)).toContain("manage a team");
    h.api.groups.addMember = originalAdd;
    expect((await h.request(`/conversations/${failed.id}/messages`, "POST", { text: "manager" })).status).toBe(200);
  } finally { h.dispose(); }
});

test("existing worker attachment stays hidden and read-only while instructions and membership are in flight", async () => {
  const h = harness(memoryStore());
  try {
    const group = await h.create();
    const existing = await (await h.request("/conversations", "POST", { project: "~" })).json();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const update = h.application.updateSurfaceInstructions;
    h.application.updateSurfaceInstructions = async (...args: Parameters<typeof update>) => {
      entered(); await gate; return update(...args);
    };
    const attaching = h.request(`/swarms/${group.id}/members`, "POST", {
      revision: group.revision, name: "Pending", assignment: "Inspect", threadId: existing.threadId,
    });
    await started;
    expect((await (await h.request("/conversations")).json()).conversations.some((c: { threadId: string }) => c.threadId === existing.threadId)).toBe(false);
    expect((await h.request(`/conversations/${existing.id}/messages`, "POST", { text: "bypass" })).status).toBe(403);
    release();
    expect((await attaching).status).toBe(201);
  } finally { h.dispose(); }
});

test("concurrent HTTP attachment rejects the second reservation without restoring the first role", async () => {
  const h = harness(memoryStore());
  try {
    const group = await h.create();
    const existing = await (await h.request("/conversations", "POST", { project: "~" })).json();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const update = h.application.updateSurfaceInstructions;
    h.application.updateSurfaceInstructions = async (...args: Parameters<typeof update>) => { entered(); await gate; return update(...args); };
    const first = h.request(`/swarms/${group.id}/members`, "POST", { revision: group.revision, name: "First", assignment: "Inspect", threadId: existing.threadId });
    await started;
    const second = await h.request(`/swarms/${group.id}/members`, "POST", { revision: group.revision, name: "Second", assignment: "Inspect", threadId: existing.threadId });
    expect(second.status).toBe(409);
    expect((await second.json()).error.code).toBe("worker_attach_in_progress");
    expect(h.instructions.get(existing.threadId)).toContain("manage a team");
    release();
    expect((await first).status).toBe(201);
    expect(h.instructions.get(existing.threadId)).toContain("worker delegated");
  } finally { h.dispose(); }
});

test("already-owned attachment rejects before changing the worker role", async () => {
  const h = harness(memoryStore());
  try {
    const first = await h.create();
    const second = await h.create();
    const existing = await (await h.request("/conversations", "POST", { project: "~" })).json();
    const attached = await h.request(`/swarms/${first.id}/members`, "POST", { revision: first.revision, name: "Owned", assignment: "Inspect", threadId: existing.threadId });
    expect(attached.status).toBe(201);
    const duplicate = await h.request(`/swarms/${second.id}/members`, "POST", { revision: second.revision, name: "Duplicate", assignment: "Inspect", threadId: existing.threadId });
    expect(duplicate.status).toBe(409);
    expect((await duplicate.json()).error.code).toBe("thread_in_swarm");
    expect(h.instructions.get(existing.threadId)).toContain("worker delegated");
  } finally { h.dispose(); }
});

test("failed role restoration keeps an attached handle quarantined", async () => {
  const h = harness(memoryStore());
  try {
    const group = await h.create();
    const existing = await (await h.request("/conversations", "POST", { project: "~" })).json();
    const update = h.application.updateSurfaceInstructions;
    let updates = 0;
    h.application.updateSurfaceInstructions = async (...args: Parameters<typeof update>) => {
      if (++updates === 2) throw new Error("provider unavailable");
      return update(...args);
    };
    h.api.groups.addMember = async () => { throw new Error("store unavailable"); };
    const response = await h.request(`/swarms/${group.id}/members`, "POST", { revision: group.revision, name: "Quarantined", assignment: "Inspect", threadId: existing.threadId });
    expect(response.status).toBe(502);
    expect(h.instructions.get(existing.threadId)).toContain("worker delegated");
    expect((await (await h.request("/conversations")).json()).conversations.some((conversation: { threadId: string }) => conversation.threadId === existing.threadId)).toBe(false);
    expect((await h.request(`/conversations/${existing.id}/messages`, "POST", { text: "must remain blocked" })).status).toBe(403);
  } finally { h.dispose(); }
});

test("delayed direct mutation rechecks worker authorization after attachment reserves the thread", async () => {
  const h = harness(memoryStore());
  try {
    const group = await h.create();
    const existing = await (await h.request("/conversations", "POST", { project: "~" })).json();
    let releaseBody!: () => void;
    let bodyStarted!: () => void;
    const bodyGate = new Promise<void>(resolve => { releaseBody = resolve; });
    const bodyRead = new Promise<void>(resolve => { bodyStarted = resolve; });
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        bodyStarted();
        await bodyGate;
        controller.enqueue(new TextEncoder().encode(JSON.stringify({ name: "late rename" })));
        controller.close();
      },
    });
    const direct = h.api.fetch(new Request(`http://127.0.0.1/api/conversations/${existing.id}/rename`, {
      method: "POST", headers: { "content-type": "application/json" }, body: stream, duplex: "half",
    } as RequestInit & { duplex: "half" }));
    await bodyRead;
    const attached = await h.request(`/swarms/${group.id}/members`, "POST", { revision: group.revision, name: "Late", assignment: "Inspect", threadId: existing.threadId });
    expect(attached.status).toBe(201);
    releaseBody();
    const rejected = await direct;
    expect(rejected.status).toBe(403);
    expect((await rejected.json()).error.code).toBe("worker_read_only");
    const restore = await h.request(`/threads/${encodeURIComponent(existing.threadId)}/unarchive`, "POST", {});
    expect(restore.status).toBe(403);
    expect((await restore.json()).error.code).toBe("worker_read_only");
  } finally { h.dispose(); }
});

test("a pending ordinary open is upgraded to worker instructions before attachment persists", async () => {
  const h = harness(memoryStore());
  try {
    const group = await h.create();
    let release!: () => void;
    let entered!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const started = new Promise<void>(resolve => { entered = resolve; });
    const switchThread = h.application.switchSurfaceThread;
    h.application.switchSurfaceThread = async (...args: Parameters<typeof switchThread>) => { entered(); await gate; return switchThread(...args); };
    const ordinary = h.request("/conversations", "POST", { threadId: "stored" });
    await started;
    const attaching = h.request(`/swarms/${group.id}/members`, "POST", { revision: group.revision, name: "Stored", assignment: "Inspect", threadId: "stored" });
    release();
    expect((await ordinary).status).toBe(201);
    expect((await attaching).status).toBe(201);
    expect(h.instructions.get("stored")).toContain("worker delegated");
  } finally { h.dispose(); }
});

test("retiring an idle worker excludes it from future watches and blocks follow-up sends while preserving reports", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create();
    h.active.set(group.managerThreadId, "manager-turn");
    const w1 = await h.manage(group.managerThreadId, "swarm_delegate", { name: "Wave1", assignment: "First", requestId: "r1" }) as { threadId: string };
    // Active worker cannot be retired
    await expect(h.manage(group.managerThreadId, "swarm_retire", { threadId: w1.threadId })).rejects.toThrow("Worker is active");

    // Idle worker can be retired
    h.active.set(w1.threadId, null);
    expect(await h.manage(group.managerThreadId, "swarm_retire", { threadId: w1.threadId })).toEqual({ threadId: w1.threadId, retired: true });
    expect(h.api.groups.read(group.id).members[0]?.retiredAt).toBeDefined();

    // Follow-up send is rejected, but swarm_report still works
    await expect(h.manage(group.managerThreadId, "swarm_send", { threadId: w1.threadId, message: "Again", requestId: "r2" })).rejects.toThrow("retired");
    const report = await h.manage(group.managerThreadId, "swarm_report", { threadId: w1.threadId }) as { threadId: string };
    expect(report.threadId).toBe(w1.threadId);

    // Delegating a new worker watches only non-retired workers
    const w2 = await h.manage(group.managerThreadId, "swarm_delegate", { name: "Wave2", assignment: "Second", requestId: "r3" }) as { threadId: string };
    const watchCalls = h.calls.filter(c => c.startsWith("watch:"));
    expect(watchCalls.at(-1)).toBe(`watch:${w2.threadId}`);
  } finally { h.dispose(); }
});

test("top-level director can delegate a sub-manager that delegates leaf workers, but sub-managers cannot nest managers", async () => {
  const store = memoryStore();
  const h = harness(store, true);
  try {
    const director = await (await h.request("/conversations", "POST", { project: "triloy8/chrome" })).json();
    h.active.set(director.threadId, "manager-turn");

    // Invalid role is rejected
    await expect(h.manage(director.threadId, "swarm_delegate", {
      name: "Bad", assignment: "Nope", requestId: "bad-role", role: "director",
    })).rejects.toThrow("Invalid role");

    // Director delegates a role="manager" sub-manager
    const sub = await h.manage(director.threadId, "swarm_delegate", {
      name: "M35", assignment: "Own M3.5", requestId: "m35-1", role: "manager",
    }) as { threadId: string; turnId: string };

    // Sub-manager gets sub-manager instructions, is hidden from top-level list, and persists role="manager"
    expect(h.instructions.get(sub.threadId)).toContain("delegated manager");
    expect((await (await h.request("/conversations")).json()).conversations.map((c: { threadId: string }) => c.threadId)).not.toContain(sub.threadId);
    const parentGroup = h.api.groups.list().find(g => g.managerThreadId === director.threadId)!;
    expect(parentGroup.members[0]?.role).toBe("manager");

    // Retrying with a different role is rejected
    await expect(h.manage(director.threadId, "swarm_delegate", {
      name: "M35", assignment: "Own M3.5", requestId: "m35-2", role: "worker",
    })).rejects.toThrow("different role");

    // Sub-manager delegates leaf workers during its active turn
    h.active.set(sub.threadId, "manager-turn");
    const leaf = await h.manage(sub.threadId, "swarm_delegate", {
      name: "Impl", assignment: "Implement op", requestId: "leaf-1",
    }) as { threadId: string; turnId: string };
    expect(h.instructions.get(leaf.threadId)).toContain("worker delegated");
    const childGroup = h.api.groups.list().find(g => g.managerThreadId === sub.threadId)!;
    expect(childGroup.members).toHaveLength(1);
    expect(childGroup.members[0]?.role).toBeUndefined();

    // Sub-manager cannot delegate another role="manager"
    await expect(h.manage(sub.threadId, "swarm_delegate", {
      name: "Nested", assignment: "Not allowed", requestId: "nested-1", role: "manager",
    })).rejects.toThrow("Only top-level conversations can delegate managers");

    // Leaf worker still cannot delegate or manage teams
    h.active.set(leaf.threadId, "manager-turn");
    await expect(h.manage(leaf.threadId, "swarm_delegate", {
      name: "Grandchild", assignment: "No", requestId: "gc-1",
    })).rejects.toThrow("active manager turn");

    // Director cannot retire sub-manager while its leaf worker is still active
    h.active.set(sub.threadId, null);
    await expect(h.manage(director.threadId, "swarm_retire", { threadId: sub.threadId }))
      .rejects.toThrow("Manager still has active workers");

    // Once leaf worker is idle, retiring sub-manager retires its child workers and closes its child group
    h.active.set(leaf.threadId, null);
    expect(await h.manage(director.threadId, "swarm_retire", { threadId: sub.threadId }))
      .toEqual({ threadId: sub.threadId, retired: true });
    const closedChild = h.api.groups.read(childGroup.id);
    expect(closedChild.lifecycle).toBe("closed");
    expect(closedChild.members[0]?.retiredAt).toBeDefined();
    expect(h.api.groups.read(parentGroup.id).members[0]?.retiredAt).toBeDefined();

    // Retired sub-manager can no longer manage teams
    h.active.set(sub.threadId, "manager-turn");
    await expect(h.manage(sub.threadId, "swarm_delegate", {
      name: "LateLeaf", assignment: "Too late", requestId: "late-1",
    })).rejects.toThrow("active manager turn");
  } finally { h.dispose(); }
});

test("web actions are revision, manager, member and current turn scoped and leave workers hidden", async () => {
  const h = harness();
  try {
    const initial = await h.create();
    const response = await h.request(`/swarms/${initial.id}/members`, "POST", { revision: 1, name: "Solu" });
    const { group } = await response.json() as { group: SwarmGroup };
    const threadId = group.members[0]!.threadId;
    const action = (name: string, data = {}) => h.request(`/swarms/${group.id}/worker-${name}`, "POST", {
      managerThreadId: group.managerThreadId, revision: group.revision, threadId, ...data,
    });
    h.active.set(threadId, "now");
    expect((await action("interrupt", { turnId: "then" })).status).toBe(409);
    expect((await action("interrupt", { turnId: "now", revision: 1 })).status).toBe(409);
    expect((await action("interrupt", { turnId: "now", managerThreadId: "other" })).status).toBe(404);
    expect((await action("interrupt", { turnId: "now", threadId: group.managerThreadId })).status).toBe(404);
    expect((await action("retire")).status).toBe(409);
    expect(h.active.get(threadId)).toBe("now");
    expect((await action("interrupt", { turnId: "now" })).status).toBe(200);
    expect(h.active.get(threadId)).toBeNull();
    const { approvalId } = h.approvals.create({ approvalId: "review", kind: "permission", activity: { kind: "command", command: "bun test", cwd: null, result: null }, reason: null, choices: [{ value: "deny", label: "Deny", intent: "deny" }] }, { threadId, sessionId: "session" });
    expect((await action("retire")).status).toBe(409);
    expect((await action("decide", { approvalId, decision: "approve" })).status).toBe(409);
    expect((await action("decide", { approvalId, decision: "deny" })).status).toBe(200);
    expect((await action("decide", { approvalId, decision: "deny" })).status).toBe(409);
    expect((await action("retire")).status).toBe(200);
    expect((await action("retire", { revision: group.revision + 1 })).status).toBe(409);
    const worker = h.api.browser.listConversations().find(c => c.threadId === threadId)!;
    expect((await h.request(`/conversations/${worker.id}/messages`, "POST", { text: "direct" })).status).toBe(403);
    expect((await (await h.request("/conversations")).json()).conversations.map((c: {threadId:string}) => c.threadId)).not.toContain(threadId);
  } finally { h.dispose(); }
});

test("web provisioning honors provider, role, nested manager limits and authority", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create();
    const add = (g: SwarmGroup, role: string, provider = "fixture") => h.request(`/swarms/${g.id}/members`, "POST", {
      revision: g.revision, role, provider, name: "Layout", assignment: "Check responsive behavior.",
    });
    expect((await add(group, "manager", "missing")).status).toBe(400);
    expect((await add(group, "director")).status).toBe(400);
    const result = await add(group, "manager");
    expect(result.status).toBe(201);
    const { group: parent } = await result.json() as { group: SwarmGroup };
    const sub = parent.members[0]!;
    expect(sub.role).toBe("manager");
    expect(h.instructions.get(sub.threadId)).toContain("delegated manager");
    expect(h.calls.some(c => c.startsWith("submit:"))).toBe(false);
    const child = await h.api.groups.create({ managerThreadId: sub.threadId, name: "Child", project: "owner/repo", strategy: "" });
    expect((await add(child, "manager")).status).toBe(403);
    const response = await add(child, "worker");
    expect(response.status).toBe(201);
    const { group: updated } = await response.json() as { group: SwarmGroup };
    const threadId = updated.members[0]!.threadId;
    const retire = (g: SwarmGroup) => h.request(`/swarms/${g.id}/worker-retire`, "POST", {
      threadId, managerThreadId: g.managerThreadId, revision: g.revision,
    });
    expect((await retire(parent)).status).toBe(404);
    h.active.set(sub.threadId, "manager-turn");
    h.active.set(threadId, "turn-1");
    const send = (requestId: string) => h.manage(threadId, "agent_request", { to: { deviceId: "local", threadId: sub.threadId }, body: "Question", requestId }, "turn-1");
    await send("before");
    await h.api.groups.close(parent.id, parent.revision);
    await expect(send("after")).rejects.toThrow("participant");
    await expect(h.manage(sub.threadId, "agent_request", { to: { deviceId: "local", threadId: threadId }, body: "Question", requestId: "reverse" })).rejects.toThrow("participant");
    expect(await h.manage(sub.threadId, "agent_context")).toMatchObject({ participants: [], inbox: [] });
    const restarted = harness(h.store, true);
    try {
      await Bun.sleep(0);
      expect(restarted.calls).not.toContain("submit:" + sub.threadId);
    } finally { restarted.dispose(); }
    expect((await retire(updated)).status).toBe(409);
    expect((await add(updated, "worker")).status).toBe(403);
    expect(h.api.groups.read(child.id).members[0]!.retiredAt).toBeUndefined();
  } finally { h.dispose(); }
});

test("peers request, wait and reply through the web bridge without manager authority or duplicate wakes", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create();
    h.active.set(group.managerThreadId, "manager-turn");
    const delegate = async (name: string) => (await h.manage(group.managerThreadId, "swarm_delegate", {
      name, requestId: name, assignment: "Check alignment.",
    }) as { threadId: string }).threadId;
    const a = await delegate("a"), b = await delegate("b");
    const read = async () => (await (await h.request("/swarms/" + group.id)).json()).communication;
    const args = { to: { deviceId: "local", threadId: b }, body: "Which alignment?", requestId: "ask" };
    await expect(h.manage(a, "agent_request", args, "stale")).rejects.toThrow("active");
    await expect(h.manage(a, "agent_request", { ...args, to: { deviceId: "local", threadId: "other" } }, "turn-1")).rejects.toThrow("participant");
    const request = await h.manage(a, "agent_request", args, "turn-1") as { messageId: string };
    expect(await h.manage(a, "agent_request", args, "turn-1")).toEqual(request);
    await expect(h.manage(a, "agent_request", { ...args, body: "Different" }, "turn-1")).rejects.toThrow("requestId");
    expect(await h.manage(a, "agent_wait", { until: "reply", messageId: request.messageId }, "turn-1")).toMatchObject({ waiting: true });
    expect((await read()).waits).toHaveLength(1);
    expect(await h.manage(b, "agent_context", {}, "turn-1")).toMatchObject({ inbox: [{ from: a, body: args.body }] });
    expect(await h.manage(b, "agent_context", {}, "turn-1")).toMatchObject({ inbox: [] });
    h.active.set(a, null);
    const submit = h.context.ingress.submitTurn;
    const deliveries: string[] = [];
    h.context.ingress.submitTurn = async (id, req) => {
      deliveries.push(JSON.stringify([id, req.source, req.input]));
      return submit(id, req);
    };
    const reply = { replyTo: request.messageId, body: "16 bytes", requestId: "answer", delivery: "queued" };
    await h.manage(b, "agent_reply", reply, "turn-1");
    await h.manage(b, "agent_reply", reply, "turn-1");
    await Bun.sleep(0);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toContain("agent_message");
    expect(deliveries[0]).toContain("16 bytes");
    expect((await read()).waits).toEqual([]);
    expect((await read()).messages).toHaveLength(2);
    await h.manage(a, "swarm_submit", { requestId: "done", body: "Checked" }, "turn-1");
    expect(await h.manage(group.managerThreadId, "agent_context")).toMatchObject({ inbox: [{ kind: "submit", from: a }] });
    expect(deliveries).toHaveLength(1);
  } finally { h.dispose(); }
});

test("restart reconciles a persisted child wait once and delivers pending direct messages", async () => {
  const directory = mkdtempSync(join(tmpdir(), "web-agent-recovery-"));
  const start = () => harness(new SqliteSwarmStore(directory), true);
  let h = start();
  try {
    const group = await h.create();
    const parent = group.managerThreadId;
    h.active.set(parent, "manager-turn");
    const { threadId } = await h.manage(parent, "swarm_delegate", { name: "worker", assignment: "Inspect", requestId: "one" }) as { threadId: string };
    await h.manage(parent, "agent_request", { to: { deviceId: "local", threadId: threadId }, requestId: "details", body: "Which test?" });
    expect(await h.manage(parent, "agent_wait", { until: "children" })).toMatchObject({ waiting: true });
    expect(h.store.communication.read().messages[0].deliveredAt).toBeUndefined();
    h.dispose(); h.store.close();
    h = start();
    await Bun.sleep(0);
    expect(h.calls.filter(c => c.startsWith("submit:"))).toEqual(["submit:" + threadId, "submit:" + parent]);
    expect(h.store.communication.read().messages[0].deliveredAt).toBeString();
    expect(h.store.communication.read().waits).toEqual([]);
    h.dispose(); h.store.close();
    h = start();
    await Bun.sleep(0);
    expect(h.calls.filter(c => c.startsWith("submit:"))).toEqual([]);
  } finally { h.dispose(); h.store.close(); rmSync(directory, { recursive: true, force: true }); }
});

test("a child wait on a web-created worker requires a working watch and rechecks after binding", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create();
    const response = await h.request(`/swarms/${group.id}/members`, "POST", {
      name: "Scout", revision: group.revision, assignment: "Check input.",
    });
    const child = (await response.json()).group.members[0].threadId;
    h.active.set(group.managerThreadId, "manager-turn");
    await h.manage(group.managerThreadId, "agent_request", { to: { deviceId: "local", threadId: child }, body: "Ready?", requestId: "ready" });
    await Bun.sleep(0);
    expect(h.active.get(child)).toBe("turn-1");
    const wait = () => h.manage(group.managerThreadId, "agent_wait", { until: "children" });
    h.failWatch(true);
    await expect(wait()).rejects.toThrow("watch unavailable");
    expect(h.store.communication.read().waits).toEqual([]);
    h.failWatch(false);
    expect(await wait()).toMatchObject({ waiting: true });
    const bridge = h.context.swarmManager!;
    const watch = bridge.watch;
    bridge.watch = async (...args) => {
      h.active.set(child, null);
      return watch(...args);
    };
    expect(await wait()).toEqual({ waiting: false });
    expect(h.store.communication.read().waits).toEqual([]);
  } finally { h.dispose(); }
});

test("restart delivers watch reconciliation together with a manager escalation", async () => {
  const store = memoryStore();
  let h = harness(store, true);
  try {
    const { managerThreadId: manager } = await h.create();
    h.active.set(manager, "manager-turn");
    const { threadId } = await h.manage(manager, "swarm_delegate", { name: "worker", assignment: "Inspect", requestId: "one" }) as { threadId: string };
    await h.manage(manager, "agent_wait", { until: "children" });
    await h.manage(threadId, "swarm_escalate", { requestId: "urgent", body: "Missing input" }, "turn-1");
    h.dispose();
    h = harness(store, true);
    const submit = h.context.ingress.submitTurn;
    const prompts: string[] = [];
    h.context.ingress.submitTurn = (id, req) => {
      prompts.push(JSON.stringify(req.input));
      return submit(id, req);
    };
    await Bun.sleep(0);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Missing input");
    expect(prompts[0]).toContain("swarm_status");
    expect(store.communication.read().waits).toEqual([]);
  } finally { h.dispose(); }
});

test("the web bridge wakes a receipt waiter without treating acknowledgment as a reply", async () => {
  const h = harness(memoryStore(), true);
  try {
    const group = await h.create();
    const parent = group.managerThreadId;
    h.active.set(parent, "manager-turn");
    const worker = await h.manage(parent, "swarm_delegate", {
      name: "worker", requestId: "worker", assignment: "Check alignment.",
    }) as { threadId: string };
    const { messageId } = await h.manage(parent, "agent_request", {
      to: { deviceId: "local", threadId: worker.threadId }, acknowledgment: "required",
      body: "Which alignment?", delivery: "queued", requestId: "ask",
    }) as { messageId: string };
    await h.manage(parent, "agent_wait", { until: "acknowledgment", messageId });
    h.active.set(parent, null);
    const submit = h.context.ingress.submitTurn;
    const prompts: string[] = [];
    h.context.ingress.submitTurn = async (id, req) => {
      prompts.push(JSON.stringify(req.input));
      return submit(id, req);
    };
    const call = (tool: string, args = {}) => h.manage(worker.threadId, tool, args, "turn-1");
    await call("agent_context");
    await call("agent_ack", { messageId });
    await call("agent_ack", { messageId });
    await Bun.sleep(0);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Receipt confirmed for message " + messageId);
    expect(await call("agent_context")).toMatchObject({ pendingAcknowledgments: [], outstandingRequests: [{ messageId }] });
    await call("agent_reply", { replyTo: messageId, body: "No", requestId: "deny", delivery: "queued" });
    expect(await call("agent_context")).toMatchObject({ outstandingRequests: [] });
    expect(prompts).toHaveLength(1);
  } finally { h.dispose(); }
});

test("solo links require mutual consent, stay private and cannot revive queued work after revoke", async () => {
  const h = harness(memoryStore(), true);
  try {
    const solo = async (project = "owner/repo") => {
      const { threadId } = await (await h.request("/conversations", "POST", { project })).json();
      h.active.set(threadId, "manager-turn");
      return threadId as string;
    };
    const a = await solo(), b = await solo(), c = await solo(), other = await solo("other/repo");
    const address = (threadId: string) => ({ deviceId: "local", threadId });
    const offer = { action: "offer", to: address(b), requestId: "contact" };
    const send = { to: address(b), body: "Which test?", requestId: "question", acknowledgment: "required" };
    const context = (id: string) => h.manage(id, "agent_context", {});
    expect(await context(a)).toMatchObject({ participants: [], links: [] });
    for (const to of [address(other), address(a), address("unknown"), { deviceId: "remote", threadId: b }]) {
      await expect(h.manage(a, "agent_link", { ...offer, to })).rejects.toThrow();
    }
    await expect(h.manage(a, "agent_link", offer, "stale")).rejects.toThrow("active");
    const pending = await h.manage(a, "agent_link", offer) as { linkId: string };
    expect(await h.manage(a, "agent_link", offer)).toEqual(pending);
    const accept = { action: "accept", linkId: pending.linkId };
    const revoke = { ...accept, action: "revoke" };
    expect(await context(b)).toMatchObject({ participants: [], links: [{ status: "pending", incoming: true, address: address(a) }] });
    expect(await context(c)).toMatchObject({ participants: [], links: [] });
    await expect(h.manage(a, "agent_request", send)).rejects.toThrow("participant");
    await expect(h.manage(a, "agent_link", accept)).rejects.toThrow();
    await expect(h.manage(c, "agent_link", revoke)).rejects.toThrow();
    await expect(h.manage(c, "agent_link", accept)).rejects.toThrow();
    expect(await h.manage(b, "agent_link", accept)).toMatchObject({ status: "active" });
    expect(await context(a)).toMatchObject({ participants: [{ relation: "linked", address: address(b) }] });
    await expect(h.manage(b, "swarm_submit", { body: "test", requestId: "test" })).rejects.toThrow("parent");
    await expect(h.manage(a, "agent_request", { ...send, delivery: "wake" })).rejects.toThrow("queued");
    const { messageId } = await h.manage(a, "agent_request", send) as { messageId: string };
    expect(h.store.communication.message(messageId)?.delivery).toBe("queued");
    await h.manage(a, "agent_wait", { until: "acknowledgment", messageId });
    await h.manage(b, "agent_link", revoke);
    expect(h.store.communication.wait(a)).toBeUndefined();
    expect(await h.manage(a, "agent_link", offer)).toMatchObject({ status: "revoked" });
    await expect(h.manage(b, "agent_link", accept)).rejects.toThrow();
    expect(await h.manage(a, "agent_wait", { until: "acknowledgment", messageId })).toMatchObject({ unavailable: "Access revoked" });
    const next = await h.manage(a, "agent_link", { ...offer, requestId: "again" }) as { linkId: string };
    await h.manage(b, "agent_link", { ...accept, linkId: next.linkId });
    expect(await context(b)).toMatchObject({ inbox: [], outstandingRequests: [] });
    await expect(h.manage(b, "agent_ack", { messageId })).rejects.toThrow();
    await expect(h.manage(b, "agent_reply", { replyTo: messageId, body: "old", requestId: "old" })).rejects.toThrow();
    expect(h.store.list()).toEqual([]);
  } finally { h.dispose(); }
});

test("cross-team links resume explicit waiters without exposing direct exchanges in either team", async () => {
  const h = harness(memoryStore(), true);
  try {
    const first = await h.create(), second = await h.create();
    const a = first.managerThreadId, b = second.managerThreadId;
    h.active.set(a, "manager-turn");
    h.active.set(b, "manager-turn");
    const to = { deviceId: "local", threadId: b };
    const { linkId } = await h.manage(a, "agent_link", { action: "offer", to, requestId: "link" }) as { linkId: string };
    await h.manage(b, "agent_link", { action: "accept", linkId });
    const { messageId } = await h.manage(a, "agent_request", { to, body: "Private", requestId: "ask" }) as { messageId: string };
    await h.manage(a, "agent_wait", { until: "reply", messageId });
    expect(await h.manage(b, "agent_context", {})).toMatchObject({ inbox: [{ id: messageId }] });
    const submit = h.context.ingress.submitTurn;
    const prompts: string[] = [];
    h.context.ingress.submitTurn = async (id, req) => {
      prompts.push(JSON.stringify(req.input));
      return submit(id, req);
    };
    h.active.set(a, null);
    await h.manage(b, "agent_reply", { replyTo: messageId, body: "Confirmed", requestId: "reply" });
    await Bun.sleep(0);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Confirmed");
    for (const team of [first, second]) expect(h.store.communication.snapshot(team.id)).toEqual({ messages: [], waits: [] });
    expect(h.store.communication.wait(a)).toBeUndefined();
  } finally { h.dispose(); }
});

test("cross-project links require the exact peer repository on both sides and confer no wake rights", async () => {
  const h = harness(memoryStore(), true);
  try {
    const open = async (project: string) => {
      const { threadId } = await (await h.request("/conversations", "POST", { project })).json();
      h.active.set(threadId, "manager-turn");
      return threadId as string;
    };
    const a = await open("owner/client"), b = await open("other/server");
    const to = { deviceId: "local", threadId: b };
    const offer = { action: "offer", to, requestId: "api" };
    const context = (id: string) => h.manage(id, "agent_context", {});
    await expect(h.manage(a, "agent_link", offer)).rejects.toThrow("peerProject");
    await expect(h.manage(a, "agent_link", { ...offer, peerProject: "other/*" })).rejects.toThrow("peerProject");
    const path = await open("/other/path");
    await expect(h.manage(a, "agent_link", { ...offer, to: { ...to, threadId: path }, peerProject: "/other/path" })).rejects.toThrow();
    expect(await context(b)).toMatchObject({ project: "other/server", links: [] });
    const args = { ...offer, peerProject: "other/server" };
    const invitation = await h.manage(a, "agent_link", args) as { linkId: string };
    expect(await h.manage(a, "agent_link", args)).toEqual(invitation);
    const { linkId } = invitation;
    const accept = { action: "accept", linkId };
    expect(await context(b)).toMatchObject({ participants: [], links: [
      { linkId, incoming: true, peerProject: "owner/client", crossProject: true, status: "pending" },
    ] });
    await expect(h.manage(b, "agent_link", accept)).rejects.toThrow("peerProject");
    await expect(h.manage(b, "agent_link", { ...accept, peerProject: "other/server" })).rejects.toThrow("peerProject");
    const request = { to, body: "Which API?", requestId: "ask", acknowledgment: "required" };
    await expect(h.manage(a, "agent_request", request)).rejects.toThrow("participant");
    await h.manage(b, "agent_link", { ...accept, peerProject: "owner/client" });
    expect(await context(a)).toMatchObject({ project: "owner/client", links: [
      { linkId, incoming: false, peerProject: "other/server", crossProject: true, status: "active" },
    ] });
    await expect(h.manage(a, "agent_request", { ...request, delivery: "urgent" })).rejects.toThrow("queued");
    const { messageId } = await h.manage(a, "agent_request", request) as { messageId: string };
    expect(await context(b)).toMatchObject({ inbox: [{ id: messageId, delivery: "queued" }] });
    await h.manage(b, "agent_ack", { messageId });
    expect(await h.manage(a, "agent_wait", { until: "acknowledgment", messageId })).toMatchObject({ waiting: false, acknowledgedAt: expect.any(String) });
    await h.manage(b, "agent_link", { action: "revoke", linkId });
    await expect(h.manage(b, "agent_reply", { replyTo: messageId, body: "late", requestId: "late" })).rejects.toThrow();
    expect(await context(a)).toMatchObject({ participants: [], links: [] });
  } finally { h.dispose(); }
});

test("two Fleet web bridges recover a dropped relay confirmation without duplicate inbox delivery", async () => {
  const a = harness(memoryStore(), true, "hub"), b = harness(memoryStore(), true, "node");
  try {
    const open = async (h: typeof a) => {
      const { threadId } = await (await h.request("/conversations", "POST", { project: "owner/repo" })).json();
      h.active.set(threadId, "manager-turn");
      return threadId as string;
    };
    const from = await open(a), to = await open(b);
    expect(from).toBe(to);
    const address = { deviceId: "node", threadId: to };
    let relay = true;
    const connect = () => {
      a.api.connectMail(frame => queueMicrotask(() => { if (relay) b.api.receiveMail(frame); }));
      b.api.connectMail(frame => queueMicrotask(() => { if (relay) a.api.receiveMail(frame); }));
    };
    connect();
    const { linkId } = await a.manage(from, "agent_link", { action: "offer", to: address, requestId: "offer" }) as { linkId: string };
    await Bun.sleep(5);
    await b.manage(to, "agent_link", { action: "accept", linkId });
    await Bun.sleep(5);
    b.api.connectMail(() => { relay = false; });
    const { messageId } = await a.manage(from, "agent_request", { to: address, body: "Which test?", requestId: "request" }) as { messageId: string };
    await Bun.sleep(5);
    expect(relay).toBe(false);
    expect(await a.manage(from, "agent_context", {})).toMatchObject({ links: [{ pendingTransfers: 1 }] });
    expect(await b.manage(to, "agent_context", {})).toMatchObject({ inbox: [{ id: messageId }] });
    await a.manage(from, "agent_wait", { until: "reply", messageId });
    a.active.set(from, null);
    await b.manage(to, "agent_reply", { replyTo: messageId, body: "Test A", requestId: "reply" });
    relay = true;
    connect();
    for (let i = 0; i < 100 && (a.store.communication.wait(from) || !a.store.communication.message(messageId)?.receivedAt); i++) {
      await Bun.sleep(25);
    }
    expect(a.store.communication.message(messageId)?.receivedAt).toBeTruthy();
    expect(a.store.communication.message(messageId)?.deliveredAt).toBeTruthy();
    expect(a.store.communication.wait(from)).toBeUndefined();
    expect(a.calls.filter(c => c === "submit:" + from)).toHaveLength(1);
    expect(await b.manage(to, "agent_context", {})).toMatchObject({ inbox: [] });
    expect(b.store.communication.read().messages).toHaveLength(2);
  } finally { a.dispose(); b.dispose(); }
});

test("the direct link inspector enforces conversation scope and never collects an inbox or changes waits", async () => {
  const h = harness(memoryStore(), true);
  try {
    const open = async () => {
      const row = await (await h.request("/conversations", "POST", { project: "owner/repo" })).json();
      h.active.set(row.threadId, "manager-turn");
      return row;
    };
    const a = await open(), b = await open(), stranger = await open();
    const to = { deviceId: "local", threadId: b.threadId };
    const { linkId } = await h.manage(a.threadId, "agent_link", { action: "offer", to, requestId: "invite" }) as { linkId: string };
    const path = (id: string) => "/conversations/" + id + "/links";
    const read = (id: string) => h.request(path(id) + "?link=" + encodeURIComponent(linkId));
    expect((await read(b.id)).status).toBe(404);
    await h.manage(b.threadId, "agent_link", { action: "accept", linkId });
    const { messageId } = await h.manage(a.threadId, "agent_request", { to, requestId: "ask", body: "Private", acknowledgment: "required" }) as { messageId: string };
    await h.manage(a.threadId, "agent_wait", { until: "reply", messageId });
    const before = h.store.communication.read();
    const calls = h.calls.slice();
    expect(await (await h.request(path(b.id))).json()).toMatchObject({ links: [{ linkId, status: "active", peer: { threadId: a.threadId } }] });
    expect(await (await read(b.id)).json()).toMatchObject({ messages: [{ id: messageId, from: "peer", to: "self", replies: 0 }] });
    expect(await (await read(a.id)).json()).toMatchObject({ messages: [{ id: messageId, from: "self", to: "peer" }], waits: [{ threadId: "self" }] });
    expect((await read(stranger.id)).status).toBe(404);
    expect(h.calls).toEqual(calls);
    expect(h.store.communication.read()).toEqual(before);
    await h.manage(a.threadId, "agent_link", { action: "revoke", linkId });
    expect((await read(b.id)).status).toBe(404);
  } finally { h.dispose(); }
});

test("team history pages by append order, filters both directions and follows old requests without marking delivery", async () => {
  const h = harness(memoryStore(), true);
  try {
    const team = await h.create(), other = await h.create();
    const manager = team.managerThreadId;
    h.active.set(manager, "manager-turn");
    const add = async (name: string) => (await h.manage(manager, "swarm_delegate", { name, requestId: name, assignment: "check" }) as { threadId: string }).threadId;
    const a = await add("A"), b = await add("B");
    const to = { deviceId: "local", threadId: b };
    const { messageId } = await h.manage(a, "agent_request", { to, delivery: "queued", requestId: "ask", body: "Deploy?" }, "turn-1") as { messageId: string };
    for (let i = 0; i < 102; i++) await h.manage(a, "agent_message", { to, requestId: String(i), body: "update" }, "turn-1");
    await h.manage(b, "agent_reply", { replyTo: messageId, requestId: "answer", body: "No", delivery: "queued" }, "turn-1");
    await h.manage(manager, "agent_message", { to, requestId: "separate", body: "different exchange" });
    const original = h.store.communication.read();
    const url = "/swarms/" + team.id + "/messages?";
    const filter = "a=" + b + "&b=" + a;
    const recent = await (await h.request(url + filter)).json();
    expect(recent.messages).toHaveLength(100);
    expect(recent.messages.at(-1).body).toBe("No");
    expect(recent.before).toBe(recent.messages[0].id);
    const older = await (await h.request(url + filter + "&before=" + recent.before)).json();
    expect(older.messages).toHaveLength(4);
    expect(older.messages[0]).toMatchObject({ id: messageId, replies: 1 });
    expect(older.before).toBeUndefined();
    const thread = await (await h.request(url + "request=" + messageId)).json();
    expect(thread.request.body).toBe("Deploy?");
    expect(thread.messages.map((m: { body: string }) => m.body)).toEqual(["No"]);
    expect(await (await h.request("/swarms/" + other.id + "/messages?request=" + messageId)).json()).toEqual({ teamContact: true, messages: [], waits: [] });
    expect(h.store.communication.read()).toEqual(original);
  } finally { h.dispose(); }
});

test("a solo web conversation arms a one-shot wake without creating a team", async () => {
  const h = harness(memoryStore(), true);
  try {
    const { threadId } = await (await h.request("/conversations", "POST", { project: "owner/repo" })).json();
    h.active.set(threadId, "manager-turn");
    const dueAt = new Date(Date.now() + 200).toISOString();
    await h.manage(threadId, "agent_schedule", { dueAt, requestId: "solo" });
    expect(await h.manage(threadId, "agent_schedules")).toMatchObject([{ status: "pending" }]);
    h.active.set(threadId, null);
    for (let i = 0; i < 100 && !h.active.get(threadId); i++) await Bun.sleep(10);
    expect(h.store.alarms.list(threadId)[0]).toMatchObject({ status: "fired", turnId: "turn-1" });
    expect(h.calls.filter(c => c === "submit:" + threadId)).toHaveLength(1);
    expect(h.store.list()).toEqual([]);
  } finally { h.dispose(); }
});

test("web quota alarms force a provider refresh before any submission", async () => {
  const h = harness(memoryStore(), true);
  try {
    const { threadId } = await (await h.request("/conversations", "POST", { project: "owner/repo" })).json();
    const reads: unknown[] = [];
    h.application.conversation.readAccount = async (provider, refresh) => {
      reads.push([provider, refresh]);
      throw Error("offline");
    };
    h.active.set(threadId, "manager-turn");
    await h.manage(threadId, "agent_schedule", {
      dueAt: new Date(Date.now() + 200).toISOString(), requestId: "conditional", minRemainingPercent: 15,
    });
    h.active.set(threadId, null);
    for (let i = 0; i < 100 && !reads.length; i++) await Bun.sleep(10);
    expect(reads).toEqual([["fixture", true]]);
    expect(h.store.alarms.next()).toMatchObject({ status: "pending", quotaDeferrals: 1 });
    expect(h.calls.filter(c => c.startsWith("submit:"))).toEqual([]);
  } finally { h.dispose(); }
});

test("schedule inspection and cancellation are scoped to a live web handle and never start turns", async () => {
  const h = harness(memoryStore(), true);
  try {
    const create = async () => (await h.request("/conversations", "POST", { project: "owner/repo" })).json();
    const a = await create(), b = await create();
    const path = (id: string) => "/conversations/" + id + "/schedules";
    h.active.set(a.threadId, "manager-turn");
    const dueAt = new Date(Date.now() + 100_000).toISOString();
    const row = await h.manage(a.threadId, "agent_schedule", { dueAt, requestId: "once", minRemainingPercent: 25, note: "Inspect" }) as { id: string };
    h.active.set(a.threadId, null);
    const response = await h.request(path(a.id));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual([row]);
    expect(row).not.toHaveProperty("threadId");
    expect(row).not.toHaveProperty("project");
    expect(await (await h.request(path(b.id))).json()).toEqual([]);
    const cancel = (handle: string, data = { id: row.id }) => h.request(path(handle) + "/cancel", "POST", data);
    expect((await cancel(b.id)).status).toBe(404);
    expect((await h.request(path(a.id) + "/cancel", "POST", { id: row.id, threadId: b.threadId })).status).toBe(400);
    expect((await h.request(path(a.id) + "/cancel")).status).toBe(405);
    expect((await h.request(path(a.id), "POST", {})).status).toBe(405);
    expect(h.store.alarms.next()?.id).toBe(row.id);
    for (let i = 0; i < 2; i++) expect(await (await cancel(a.id)).json()).toMatchObject({ status: "cancelled", nextCheck: null });
    expect(h.store.alarms.next()).toBeNull();
    expect((await h.request("/conversations/" + a.id, "DELETE")).status).toBe(200);
    expect((await h.request(path(a.id))).status).toBe(404);
    expect((await cancel(a.id)).status).toBe(404);
    expect(h.calls.filter(c => c.startsWith("submit:"))).toEqual([]);
  } finally { h.dispose(); }
});

test("worker wakes require the owning roster and its latest revision to cancel", async () => {
  const h = harness(memoryStore(), true);
  try {
    const team = await h.create();
    const result = await h.request("/swarms/" + team.id + "/members", "POST", { revision: team.revision, name: "Reader", assignment: "Read" });
    const { group } = await result.json() as { group: SwarmGroup };
    const threadId = group.members[0]!.threadId;
    const worker = await (await h.request("/swarms/" + group.id + "/open", "POST", { threadId })).json();
    h.active.set(threadId, "manager-turn");
    const { id } = await h.manage(threadId, "agent_schedule", { dueAt: new Date(Date.now() + 100_000).toISOString(), requestId: "later" }) as { id: string };
    const path = "/conversations/" + worker.id + "/schedules";
    expect(await (await h.request(path)).json()).toMatchObject([{ id, status: "pending" }]);
    expect((await h.request(path + "/cancel", "POST", { id })).status).toBe(403);
    const cancel = (extra: object) => h.request("/swarms/" + group.id + "/worker-cancel-schedule", "POST",
      { managerThreadId: group.managerThreadId, revision: group.revision, threadId, id, ...extra });
    expect((await cancel({ revision: team.revision })).status).toBe(409);
    expect((await cancel({ managerThreadId: "another" })).status).toBe(404);
    expect((await cancel({ threadId: group.managerThreadId })).status).toBe(404);
    expect(h.store.alarms.next()?.id).toBe(id);
    expect(await (await cancel({})).json()).toMatchObject({ id, status: "cancelled" });
    expect(h.active.get(threadId)).toBe("manager-turn");
  } finally { h.dispose(); }
});
