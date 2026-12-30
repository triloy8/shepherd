import { expect, test } from "bun:test";
import { activityReader } from "../server/adapters/shared/browser_activity";
import type { SwarmGroup } from "../shared/protocol/swarm";
import { webHarness } from "./helpers/web_harness";
import { conversationRows, isActive } from "../ui/src/catalog";
import { host } from "../ui/src/fleet";

test("nested teams count a worker once, skip retirees and put permission decisions before questions", () => {
  const group = (manager: string, ids: string[]): SwarmGroup => ({
    managerThreadId: manager, version: 1, revision: 1, name: manager, id: manager, lifecycle: "active",
    project: "~", strategy: "", createdAt: "", updatedAt: "",
    members: ids.map(id => ({ threadId: id, name: id, assignment: "", iconSeed: "", joinedAt: "", retiredAt: id === "old" ? "then" : undefined })),
  });
  const groups = [group("root", ["middle", "old"]), group("middle", ["worker", "root"])];
  const state = { running: false, failed: false, background: false, questions: 0, reviews: 0 };
  const read = activityReader(groups, id => {
    if (id === "old") throw Error("Read a retired worker");
    if (id === "root") return { ...state, questions: 1 };
    return id === "worker" ? { ...state, reviews: 2 } : state;
  });
  expect(read("root")).toEqual({ activity: "review", workers: 2, approvals: 2,
    decisions: [{ manager: "middle", threadId: "worker", name: "worker" }] });
  expect(activityReader(groups, id => ({ ...state, running: id === "worker" }))("root")).toEqual({ activity: "background", workers: 2 });
  expect(activityReader([], () => ({ ...state, failed: true }))("root").activity).toBe("failed");
});

test("detached running work stays discoverable without a fake handle or history reads", async () => {
  const h = webHarness();
  try {
    const chat = await h.create();
    h.active.set(chat.threadId, "turn");
    expect((await h.request("/conversations/" + chat.id, "DELETE")).ok).toBe(true);
    const { conversations, detached } = await (await h.request("/conversations")).json();
    expect(conversations).toEqual([]);
    expect(detached[0].threadId).toBe(chat.threadId);
    expect(detached[0].id).toBeUndefined();
    const [row] = conversationRows([{ device: host, handles: [], detached, cursor: null, threads: [] }], false);
    expect(isActive(row!)).toBe(true);
    expect(row!.handle).toBeUndefined();
    h.active.set(chat.threadId, null);
    expect((await (await h.request("/conversations")).json()).detached).toBeUndefined();
    expect(h.calls).not.toContain("resume");
    expect(h.calls).not.toContain("history:" + chat.threadId);
  } finally { h.api.dispose(); }
});

test("archive preview can read only the listed history and cannot mutate or bind a thread", async () => {
  const h = webHarness();
  try {
    const page = await (await h.request("/threads?archived=true")).json();
    expect((await (await h.request("/threads?archived=true")).json()).previews).toEqual(page.previews);
    const path = "/conversations/" + page.previews[0].id;
    expect((await h.request(path + "/turns")).status).toBe(200);
    expect((await h.request(path + "/messages", "POST", { text: "do not send" })).status).toBe(404);
    expect((await h.request(path, "DELETE")).status).toBe(404);
    expect((await h.request(path + "/turns", "GET", undefined, { origin: "https://evil.test" })).status).toBe(403);
    expect(h.calls).toEqual(["threads", "threads", "history:stored"]);
    expect(h.bindings.size).toBe(0);
  } finally { h.api.dispose(); }
});
