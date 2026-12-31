import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentCommunicationService } from "../server/core/surface/agent_communication.js";
import { MemoryAgentCommunicationStore } from "../server/storage/agent_communication_store.js";
import type { SwarmGroup } from "../shared/protocol/swarm.js";
import type { JsonValue } from "../shared/protocol/dynamic_tools.js";
import { CommunicationInspector } from "../ui/src/swarm/CommunicationInspector";
import { teamsFor } from "../ui/src/swarm/team";

function setup() {
  const now = new Date().toISOString();
  const group: SwarmGroup = {
    version: 1, revision: 1, project: "owner/repo", strategy: "", lifecycle: "active",
    createdAt: now, updatedAt: now, id: "team", managerThreadId: "manager", name: "Team",
    members: ["a", "b", "c"].map(threadId => ({ threadId, joinedAt: now, name: threadId, iconSeed: threadId, assignment: "check" })),
  };
  const store = new MemoryAgentCommunicationStore();
  const busy = new Set(["manager", "a", "b", "c"]);
  const batches: string[][] = [];
  let offline = false;
  const service = new AgentCommunicationService({
    store, groups: () => [group], activeTurn: id => busy.has(id) ? "turn" : null, changed() {},
    watchChildren: async () => {},
    wake: async (_, batch) => {
      if (offline) throw new Error("offline");
      batches.push(batch.map(m => m.body));
    },
  });
  const call = (threadId: string, tool: string, args: JsonValue = {}) => service.handle({
    threadId, turnId: "turn", namespace: "shepherd", tool, callId: "call", arguments: args,
  });
  return { store, service, group, call, batches, busy, offline: (value: boolean) => { offline = value; } };
}

test("busy peers batch once and failed delivery remains retryable", async () => {
  const h = setup();
  for (const body of ["one", "two"]) await h.call("a", "agent_request", { to: "b", body, requestId: body });
  await h.service.flush();
  expect(h.batches).toEqual([]);
  h.busy.delete("b");
  h.offline(true);
  await h.service.flush();
  expect(h.store.read().messages.every(m => !m.deliveredAt)).toBe(true);
  h.offline(false);
  await Promise.all([h.service.flush(), h.service.flush()]);
  expect(h.batches).toEqual([["one", "two"]]);
  expect(h.store.read().messages.every(m => !!m.deliveredAt)).toBe(true);
});

test("inbox and replies are scoped to participants and an early reply resolves the wait", async () => {
  const h = setup();
  const { messageId } = await h.call("a", "agent_request", { to: "b", body: "Which test?", requestId: "ask" }) as { messageId: string };
  expect(await h.call("c", "agent_context")).toMatchObject({ inbox: [] });
  const args = { replyTo: messageId, body: "Unit test", requestId: "reply" };
  await expect(h.call("c", "agent_reply", args)).rejects.toThrow("addressed");
  await h.call("b", "agent_reply", args);
  expect(await h.call("a", "swarm_wait", { until: "reply", messageId })).toMatchObject({ waiting: false, reply: { body: args.body } });
  h.group.members[1].retiredAt = new Date().toISOString();
  h.busy.delete("b");
  await h.service.flush();
  expect(h.batches).toEqual([]);
  await expect(h.call("a", "agent_message", { to: "b", body: "test", requestId: "late" })).rejects.toThrow("participant");
  await expect(h.call("manager", "swarm_escalate", { body: "test", requestId: "root" })).rejects.toThrow("parent");
});

test("inspector shows sender, wait and escaped content, without leaking peer inboxes", async () => {
  const h = setup();
  const { messageId } = await h.call("a", "agent_request", { to: "b", body: "<script>", requestId: "ask" }) as { messageId: string };
  await h.call("a", "swarm_wait", { until: "reply", messageId });
  const snapshot = { communication: h.service.snapshot("team"), workers: [] };
  const state = { groups: [h.group], details: new Map([["team", { snapshot }]]) };
  const teams = teamsFor({ state, device: { id: "local", name: "Phone" } } as Parameters<typeof teamsFor>[0], null, false);
  const html = renderToStaticMarkup(createElement(CommunicationInspector, { teams }));
  expect(html).toContain("waiting for a reply from b");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("request · wake");
  expect(await h.call("manager", "agent_context")).toMatchObject({ inbox: [] });
});

test("restart keeps child wait through a busy manager and a failed recovery wake", async () => {
  const h = setup();
  await h.call("manager", "swarm_wait", { until: "children" });
  await h.service.recover();
  expect(h.service.waiting("manager")).toBe(true);
  h.busy.delete("manager");
  h.offline(true);
  await h.service.flush("manager");
  expect(h.service.waiting("manager")).toBe(true);
  h.offline(false);
  await h.service.flush("manager");
  await h.service.flush("manager");
  expect(h.service.waiting("manager")).toBe(false);
  expect(h.batches).toEqual([[]]);
});

test("sleeping workers keep a team active until their peer retires or the team closes", async () => {
  const h = setup();
  const { messageId } = await h.call("a", "agent_request", { to: "b", body: "Ready?", requestId: "question" }) as { messageId: string };
  await h.call("a", "swarm_wait", { until: "reply", messageId });
  function team() {
    const snapshot = { communication: h.service.snapshot("team"), workers: [{ threadId: "a", state: "completed" }] };
    const state = { groups: [h.group], details: new Map([["team", { snapshot }]]) };
    return teamsFor({ state, device: { id: "local", name: "Phone" } } as Parameters<typeof teamsFor>[0], null, false)[0];
  }
  expect(team().activity).toMatchObject({ active: true, status: "Waiting" });
  expect(team().workers[0].status).toBe("Waiting for reply");
  h.group.members[1].retiredAt = new Date().toISOString();
  expect(team().activity.active).toBe(false);
  delete h.group.members[1].retiredAt;
  h.group.lifecycle = "closed";
  expect(team().activity.active).toBe(false);
  expect(h.service.snapshot("team").waits).toEqual([]);
});
