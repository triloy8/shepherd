import { SqliteSwarmStore } from "../server/storage/swarm_store.js";
import { expect, test } from "bun:test";
import { WebChatApi } from "../server/adapters/web/api.js";
import type { SwarmGroup } from "../shared/protocol/swarm.js";
import { webHarness } from "./helpers/web_harness.js";

const now = "2026-01-01T00:00:00Z";
function group(managerThreadId: string, ...members: string[]): SwarmGroup {
  return {
    id: managerThreadId, managerThreadId, version: 1, revision: 1, lifecycle: "active",
    name: "Team", project: "owner/repo", strategy: "", createdAt: now, updatedAt: now,
    members: members.map(threadId => ({ threadId, name: threadId, assignment: "", iconSeed: threadId, joinedAt: now })),
  };
}

function fixture() {
  const h = webHarness();
  const groups: SwarmGroup[] = [];
  const store = new SqliteSwarmStore(null);
  let reads = 0;
  const api = new WebChatApi(h.context, h.config, {
    alarms: store.alarms, watches: store.watches, communication: store.communication, close: () => store.close(),
    list() { reads++; return structuredClone(groups); },
    read: id => groups.find(g => g.id === id) ?? null,
    save() { throw new Error("Unexpected write"); },
  });
  const request = (path: string, data?: unknown) => api.fetch(new Request("http://127.0.0.1/api/" + path,
    data ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) } : {}));
  h.application.conversation.listStoredThreads = async () => ({
    threads: [...h.bindings.values()].map(threadId => ({ threadId })), nextCursor: null, backwardsCursor: null,
  });
  async function listing(path: "threads" | "conversations", expectedReads = 1) {
    const before = reads;
    const response = await request(path);
    expect(response.status).toBe(200);
    expect(reads - before).toBe(expectedReads);
    return (await response.json())[path].map((row: { threadId: string }) => row.threadId);
  }
  return { h, api, request, groups, listing, dispose() { api.dispose(); store.close(); h.api.dispose(); } };
}

test("both listings read membership once, including retired workers, closed teams and nested managers", async () => {
  const f = fixture();
  try {
    const ids = ["root", "worker", "retired", "sub", "leaf", "closed", "former", ...Array.from({ length: 40 }, (_, i) => "free-" + i)];
    for (const id of ids) await f.api.browser.create(undefined, id);
    const parent = group("root", "worker", "retired", "sub");
    parent.members[1]!.retiredAt = now;
    parent.members[2]!.role = "manager";
    f.groups.push(parent, group("sub", "leaf"), { ...group("closed", "former"), lifecycle: "closed" });
    for (const path of ["threads", "conversations"] as const) {
      expect(await f.listing(path)).toEqual(["root", "closed", ...ids.slice(7)]);
    }
    for (const threadId of ["worker", "retired", "sub", "leaf", "former"]) {
      expect((await f.request("conversations", { threadId })).status).toBe(403);
    }
    f.groups.length = 0;
    expect(await f.listing("threads")).toEqual(ids);
    expect(await f.listing("conversations")).toEqual(ids);
  } finally { f.dispose(); }
});

test("a reservation stays hidden until a durable manager or member record supersedes it", async () => {
  const f = fixture();
  try {
    const team = group("root");
    f.groups.push(team);
    const update = f.h.application.updateSurfaceInstructions;
    for (const threadId of ["manager", "member"]) {
      await f.api.browser.create(undefined, threadId);
      let restoring = false;
      f.h.application.updateSurfaceInstructions = async (...args) => {
        if (restoring) throw new Error("Cannot restore instructions");
        restoring = true;
        team.revision++; // Concurrent edit invalidates the attachment before persistence.
        return update(...args);
      };
      expect((await f.request("swarms/root/members", { revision: team.revision, name: threadId, threadId })).status).toBe(409);
    }
    expect(await f.listing("threads")).toEqual([]);
    expect(await f.listing("conversations")).toEqual([]);
    expect((await f.request("conversations", { threadId: "manager" })).status).toBe(403);
    f.groups.push(group("manager", "member"));
    expect(await f.listing("threads")).toEqual(["manager"]);
    f.groups.pop();
    expect(await f.listing("conversations")).toEqual(["manager", "member"]);
  } finally { f.dispose(); }
});

test("empty listings skip the roster and stored pages use membership after loading", async () => {
  const f = fixture();
  try {
    expect(await f.listing("threads", 0)).toEqual([]);
    expect(await f.listing("conversations", 0)).toEqual([]);
    await f.api.browser.create(undefined, "late-worker");
    const load = f.h.application.conversation.listStoredThreads;
    f.h.application.conversation.listStoredThreads = async request => {
      const page = await load(request);
      f.groups.push(group("root", "late-worker"));
      return page;
    };
    expect(await f.listing("threads")).toEqual([]);
  } finally { f.dispose(); }
});
