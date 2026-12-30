import { expect, test } from "bun:test";
import { selectedGroup, SwarmRoster } from "../ui/src/swarm/roster";

const group = { id: "team", managerThreadId: "manager", lifecycle: "active", members: [{}] };
const event = new TextEncoder().encode('event: swarm\ndata: {"groupId":"team"}\n\n');

test("counts prefer the active team, then the last closed team for this manager", () => {
  const closed = { ...group, lifecycle: "closed", members: [] };
  const other = { ...group, managerThreadId: "other" };
  expect(selectedGroup([closed, group, closed], "manager")).toBe(group);
  expect(selectedGroup([{ ...closed }, other, closed], "manager")).toBe(closed);
  expect(selectedGroup([other], "manager")).toBeUndefined();
});

// Drive the real SSE parser. Advance only roster timeouts, without waiting
// for real heartbeat, reconnect or refresh intervals.
async function exercise(run) {
  const timers = new Map(), streams = [], disposers = [];
  const previous = new Map();
  function replace(key, value) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  }
  const flush = () => Bun.sleep(0);
  async function tick(delay) {
    await flush();
    const matches = [...timers].filter(([, ms]) => ms === delay);
    expect(matches.length).toBeGreaterThan(0);
    for (const [fn] of matches) {
      timers.delete(fn);
      fn();
    }
    await flush();
  }
  const api = {
    lists: 0, reads: [],
    async list() { api.lists++; return { groups: [group] }; },
    async read(id) { api.reads.push(id); return { group }; },
  };
  const roster = new SwarmRoster("/api", api);
  function mount(store = roster) {
    const off = store.subscribe(() => {});
    disposers.push(off);
    return off;
  }
  try {
    replace("document", new EventTarget());
    replace("window", new EventTarget());
    replace("navigator", { onLine: true });
    replace("setTimeout", (fn, delay) => { timers.set(fn, delay); return fn; });
    replace("clearTimeout", fn => timers.delete(fn));
    replace("fetch", async (url, { signal }) => new Response(new ReadableStream({
      start(controller) {
        streams.push({ url, signal, controller });
        controller.enqueue(event);
      },
    })));
    await run({ roster, mount, streams, tick, api, flush, timers });
  } finally {
    disposers.forEach(off => off());
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

test("initial replay, nested panels and a burst share reads, while closed panels skip observations", () =>
  exercise(async ({ roster, mount, streams, tick, api, flush }) => {
    mount()(); // StrictMode trial
    const parent = mount();
    const nested = mount();
    await tick(200);
    expect(streams.length).toBe(1);
    expect(api.lists).toBe(1);
    expect(api.reads).toEqual([]);
    const close = roster.observe(group.id);
    await flush();
    expect(api.reads).toEqual(["team"]);
    for (let i = 0; i < 10; i++) streams[0].controller.enqueue(event);
    await tick(200);
    expect(api.lists).toBe(2);
    expect(api.reads).toEqual(["team", "team"]);
    close();
    nested();
    expect(roster.getSnapshot().details.size).toBe(0);
    streams[0].controller.enqueue(event);
    await tick(200);
    expect(api.lists).toBe(3);
    expect(api.reads.length).toBe(2);
    expect(streams[0].signal.aborted).toBe(false);
    parent();
    expect(streams[0].signal.aborted).toBe(true);
    expect(roster.getSnapshot().groups).toBeUndefined();
  }));

test("events during a slow list schedule one trailing read and closing aborts late observations", () =>
  exercise(async ({ roster, mount, streams, tick, api, flush }) => {
    const list = Promise.withResolvers();
    const detail = Promise.withResolvers();
    let signal;
    api.list = () => { api.lists++; return list.promise; };
    api.read = (_, abort) => { signal = abort; return detail.promise; };
    mount();
    await tick(200);
    streams[0].controller.enqueue(event);
    streams[0].controller.enqueue(event);
    await flush();
    expect(api.lists).toBe(1);
    list.resolve({ groups: [group] });
    await flush();
    const close = roster.observe(group.id);
    await tick(200);
    expect(api.lists).toBe(2);
    close();
    expect(signal.aborted).toBe(true);
    detail.resolve({ group });
    await flush();
    expect(roster.getSnapshot().details.size).toBe(0);
  }));

test("reconnect backs off, suspends while hidden or offline and reconciles on return", () =>
  exercise(async ({ roster, mount, streams, tick, api, flush, timers }) => {
    const off = mount();
    await tick(200);
    streams[0].controller.close();
    await tick(2000);
    await tick(200);
    streams[1].controller.close();
    await tick(4000);
    expect(streams.length).toBe(3);
    document.hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    await flush();
    expect(streams[2].signal.aborted).toBe(true);
    expect(roster.getSnapshot().online).toBe(false);
    expect(timers.size).toBe(0);
    navigator.onLine = false;
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(streams.length).toBe(3);
    navigator.onLine = true;
    window.dispatchEvent(new Event("online"));
    await tick(200);
    expect(api.lists).toBe(3);
    expect(roster.getSnapshot().online).toBe(true);
    off();
    await flush();
    expect(timers.size).toBe(0);
  }));

test("clients with identical URLs and thread IDs never share lists or feeds", () =>
  exercise(async ({ roster, mount, streams, tick, api }) => {
    const other = new SwarmRoster("/api", { ...api, list: async () => ({ groups: [] }) });
    mount();
    mount(other);
    await tick(200);
    expect(streams.length).toBe(2);
    expect(roster.getSnapshot().groups).toEqual([group]);
    expect(other.getSnapshot().groups).toEqual([]);
  }));

test("failed lists back off through event bursts and recover without a new event", () =>
  exercise(async ({ roster, mount, streams, tick, api, flush, timers }) => {
    const list = api.list;
    api.list = async () => { throw Error("unavailable"); };
    mount();
    await tick(200);
    expect(roster.getSnapshot().error).toBeTruthy();
    streams[0].controller.enqueue(event);
    await flush();
    expect([...timers.values()]).not.toContain(200);
    await tick(2000);
    await tick(200);
    api.list = list;
    await tick(4000);
    await tick(200);
    expect(roster.getSnapshot().groups).toEqual([group]);
    expect(roster.getSnapshot().error).toBeUndefined();
  }));

test("device-scoped team trees keep nested observations, ownership and retired workers distinct", async () => {
  const { teamsFor } = await import("../ui/src/swarm/team");
  const manager = { threadId: "sub", role: "manager", name: "Sub" };
  const leaf = { threadId: "leaf", name: "Worker", assignment: "Initial assignment" };
  const root = { ...group, members: [manager] };
  const child = { ...group, id: "child", managerThreadId: "sub", members: [leaf] };
  const observation = { threadId: "leaf", state: "running", pendingApprovals: 1, latestDispatch: { task: "Follow-up", state: "needs-attention" } };
  const state = { groups: [child, root], details: new Map([["child", { snapshot: { workers: [observation] } }]]) };
  const source = { state, device: { id: "one" } };
  const teams = teamsFor(source, null, false);
  expect(teams).toHaveLength(1);
  expect(teams[0].workers.map(w => w.id)).toEqual(["sub", "leaf"]);
  expect(teams[0].pending[0]).toMatchObject({ task: "Follow-up", status: "Needs a decision", group: child });
  expect(teamsFor(source, "sub", false)[0].parent).toBe(root);
  expect(teamsFor({ state, device: { id: "two" } }, null, false)[0].key).not.toBe(teams[0].key);
  manager.retiredAt = "2026-01-02";
  child.lifecycle = "closed";
  expect(teamsFor(source, null, false)[0].workers).toHaveLength(0);
  expect(teamsFor(source, null, true)[0].workers).toHaveLength(2);
});

test("swarm views respond to live activity, ignore retired work and order history by activity, never poll time", async () => {
  const { swarmViews, teamsFor } = await import("../ui/src/swarm/team");
  const member = { threadId: "leaf" };
  const root = { ...group, updatedAt: "2026-01-01", members: [{ threadId: "sub", role: "manager" }] };
  const child = { ...group, id: "child", managerThreadId: "sub", members: [member] };
  const closed = { ...group, id: "old", updatedAt: "2026-01-03", lifecycle: "closed" };
  const leaf = { threadId: "leaf", state: "failed", lastActivityAt: "2026-01-04" };
  const manager = { state: "idle", observedAt: "2026-01-10" };
  const details = new Map([[root.id, { snapshot: { manager, workers: [] } }]]);
  const source = { state: { groups: [closed, child, root], details }, device: { id: "one" } };
  const views = () => swarmViews(teamsFor(source, null, true));
  expect(views().history.map(t => t.group.id)).toEqual(["old"]);
  details.set(child.id, { snapshot: { manager, workers: [leaf] } });
  expect(views().history.map(t => t.activity.status)).toEqual(["Failed", "Closed"]);
  expect(views().history[0].total).toBe(2);
  leaf.backgroundTaskCount = 1;
  expect(views().active).toHaveLength(1);
  expect(views().attention).toHaveLength(0);
  leaf.backgroundTaskCount = 0;
  leaf.pendingApprovals = 1;
  expect(views().attention).toHaveLength(1);
  expect(views().history).toHaveLength(1);
  leaf.pendingApprovals = 0;
  leaf.state = "running";
  expect(views().active).toHaveLength(1);
  member.retiredAt = "2026-01-02";
  expect(views().active).toHaveLength(0);
  expect(views().history.map(t => t.group.id)).toEqual(["old", "team"]);
  expect(teamsFor(source, "manager", false).map(t => t.group.id)).toEqual(["team"]);
});
