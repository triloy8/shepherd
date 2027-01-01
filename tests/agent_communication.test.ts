import { afterEach, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentCommunicationService } from "../server/core/surface/agent_communication.js";
import { SqliteSwarmStore } from "../server/storage/swarm_store.js";
import type { SwarmGroup } from "../shared/protocol/swarm.js";
import type { JsonValue } from "../shared/protocol/dynamic_tools.js";
import { CommunicationInspector } from "../ui/src/swarm/CommunicationInspector";
import { swarmTree } from "../ui/src/swarm/SwarmGraph";
import { Assignments } from "../ui/src/swarm/Assignments";
import { teamsFor } from "../ui/src/swarm/team";

const databases: SqliteSwarmStore[] = [];
afterEach(() => { for (const database of databases.splice(0)) database.close(); });

function setup() {
  const now = new Date().toISOString();
  const group: SwarmGroup = {
    version: 1, revision: 1, project: "owner/repo", strategy: "", lifecycle: "active",
    createdAt: now, updatedAt: now, id: "team", managerThreadId: "manager", name: "Team",
    members: ["a", "b", "c"].map(threadId => ({ threadId, joinedAt: now, name: threadId, iconSeed: threadId, assignment: "check" })),
  };
  const database = new SqliteSwarmStore(null);
  databases.push(database);
  database.save(group, null);
  const store = database.communication;
  const busy = new Set(["manager", "a", "b", "c"]);
  const batches: string[][] = [];
  const projects = new Map(["a", "b", "c", "manager", "solo"].map(id => [id, group.project]));
  let offline = false;
  const service = new AgentCommunicationService({
    projects: () => new Map(projects), deviceId: "local", store, groups: () => [group], activeTurn: id => busy.has(id) ? "turn" : null, changed() {},
    watchChildren: async () => {},
    wake: async (_, batch) => {
      if (offline) throw new Error("offline");
      batches.push(batch.map(m => m.body));
    },
  });
  const call = (threadId: string, tool: string, args: JsonValue = {}) => service.handle({
    threadId, turnId: "turn", namespace: "shepherd", tool, callId: "call", arguments: args,
  });
  return { store, service, group, call, batches, busy, projects, offline: (value: boolean) => { offline = value; } };
}

test("busy peers batch once and failed delivery remains retryable", async () => {
  const h = setup();
  for (const body of ["one", "two"]) await h.call("a", "agent_request", { to: { deviceId: "local", threadId: "b" }, body, requestId: body });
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
  const { messageId } = await h.call("a", "agent_request", { to: { deviceId: "local", threadId: "b" }, body: "Which test?", requestId: "ask" }) as { messageId: string };
  expect(await h.call("c", "agent_context")).toMatchObject({ inbox: [] });
  const args = { replyTo: messageId, body: "Unit test", requestId: "reply" };
  await expect(h.call("c", "agent_reply", args)).rejects.toThrow("addressed");
  await h.call("b", "agent_reply", args);
  expect(await h.call("a", "agent_wait", { until: "reply", messageId })).toMatchObject({ waiting: false, reply: { body: args.body } });
  h.group.members[1].retiredAt = new Date().toISOString();
  h.busy.delete("b");
  await h.service.flush();
  expect(h.batches).toEqual([]);
  await expect(h.call("a", "agent_message", { to: { deviceId: "local", threadId: "b" }, body: "test", requestId: "late" })).rejects.toThrow("participant");
  await expect(h.call("manager", "swarm_escalate", { body: "test", requestId: "root" })).rejects.toThrow("parent");
});

test("inspector shows sender, wait and escaped content, without leaking peer inboxes", async () => {
  const h = setup();
  const { messageId } = await h.call("a", "agent_request", { to: { deviceId: "local", threadId: "b" }, body: "<script>", requestId: "ask" }) as { messageId: string };
  await h.call("a", "agent_wait", { until: "reply", messageId });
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
  await h.call("manager", "agent_wait", { until: "children" });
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
  const { messageId } = await h.call("a", "agent_request", { to: { deviceId: "local", threadId: "b" }, body: "Ready?", requestId: "question" }) as { messageId: string };
  await h.call("a", "agent_wait", { until: "reply", messageId });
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

test("graph groups peer exchanges while assignments show only the latest manager handoff", async () => {
  const h = setup();
  const { messageId } = await h.call("a", "agent_request", { to: { deviceId: "local", threadId: "b" }, body: "peer question", requestId: "ask" }) as { messageId: string };
  await h.call("b", "agent_reply", { replyTo: messageId, body: "answer", requestId: "reply" });
  await h.call("a", "swarm_escalate", { body: "old blocker", requestId: "old" });
  await h.call("a", "swarm_submit", { body: "<verified?>", requestId: "new" });
  await h.call("a", "agent_message", { to: { deviceId: "local", threadId: "c" }, body: "other", requestId: "third" });
  h.group.members[2].retiredAt = new Date().toISOString();
  const snapshot = { communication: h.service.snapshot("team"), workers: [] };
  const state = { groups: [h.group], details: new Map([["team", { snapshot }]]) };
  const source = { state, device: { id: "local", name: "Phone" } } as Parameters<typeof teamsFor>[0];
  const teams = teamsFor(source, null, false);
  const pick = () => {};
  const graph = swarmTree(teams[0]);
  expect(graph.peers).toHaveLength(1);
  expect(graph.nodes.find(n => n.worker?.id === "a")?.contacts).toEqual(new Set(["b"]));
  expect(swarmTree(teamsFor(source, null, true)[0]).peers).toHaveLength(2);
  const cards = renderToStaticMarkup(createElement(Assignments, { team: teams[0], pick }));
  expect(cards).toContain("&lt;verified?&gt;");
  expect(cards).not.toContain("old blocker");
  expect(cards).not.toContain("peer question");
});

test("old requests remain actionable past the inspector window and retired senders cannot fill an inbox page", async () => {
  const h = setup();
  const { messageId } = await h.call("a", "agent_request", {
    to: { deviceId: "local", threadId: "b" }, requestId: "spec", delivery: "queued", body: "Which version?",
  }) as { messageId: string };
  await h.call("a", "agent_wait", { until: "reply", messageId });
  for (let i = 0; i < 105; i++) {
    await h.call("c", "agent_message", { to: { deviceId: "local", threadId: "b" }, body: "archived", requestId: String(i) });
  }
  h.group.members[2].retiredAt = new Date().toISOString();
  const snapshot = h.service.snapshot("team");
  expect(snapshot.messages).toHaveLength(100);
  expect(snapshot.messages.some(m => m.id === messageId)).toBe(false);
  expect(snapshot.waits).toHaveLength(1);
  expect(await h.call("b", "agent_context")).toMatchObject({ inbox: [{ id: messageId }], remaining: 0 });
  await h.call("b", "agent_reply", { replyTo: messageId, requestId: "version", delivery: "queued", body: "v1" });
  h.busy.delete("a");
  await h.service.flush("a");
  expect(h.batches).toEqual([["v1"]]);
  expect(h.service.waiting("a")).toBe(false);
});

const required = {
  to: { deviceId: "local", threadId: "b" }, requestId: "decision", body: "Hold edits", acknowledgment: "required",
};
test("local addresses and required receipts are bound to active participants and retry payloads", async () => {
  const h = setup();
  expect(await h.call("a", "agent_context")).toMatchObject({ self: { deviceId: "local", threadId: "a" } });
  for (const to of ["b", { ...required.to, deviceId: "remote" }, { ...required.to, extra: true }]) {
    await expect(h.call("a", "agent_message", { ...required, to })).rejects.toThrow("address");
  }
  const { messageId } = await h.call("a", "agent_message", required) as { messageId: string };
  const { acknowledgment, ...ordinary } = required;
  await expect(h.call("a", "agent_message", ordinary)).rejects.toThrow("requestId");
  await expect(h.call("c", "agent_ack", { messageId })).rejects.toThrow("recipient");
  await expect(h.call("c", "agent_wait", { until: "acknowledgment", messageId })).rejects.toThrow("own");
  await h.call("b", "agent_context");
  expect(await h.call("b", "agent_context")).toMatchObject({ inbox: [], pendingAcknowledgments: [{ messageId }] });
  const result = await h.call("b", "agent_ack", { messageId });
  expect(await h.call("b", "agent_ack", { messageId })).toEqual(result);
  expect(await h.call("b", "agent_context")).toMatchObject({ pendingAcknowledgments: [] });
  expect(await h.call("a", "agent_wait", { until: "acknowledgment", messageId })).toEqual({
    waiting: false, messageId, acknowledgedAt: h.store.message(messageId)!.acknowledgedAt,
  });
  const plain = await h.call("a", "agent_message", { ...ordinary, requestId: "plain" }) as { messageId: string };
  await expect(h.call("b", "agent_ack", { messageId: plain.messageId })).rejects.toThrow("required");
  h.busy.clear();
  await h.service.flush();
  expect(h.batches).toEqual([]);
});

test("receipt wakes once after busy and unavailable turns, independently of reply waits", async () => {
  const h = setup();
  const { messageId } = await h.call("a", "agent_request", { ...required, delivery: "silent" }) as { messageId: string };
  await h.call("a", "agent_wait", { until: "acknowledgment", messageId });
  await h.call("b", "agent_context");
  await h.call("b", "agent_ack", { messageId });
  await h.service.flush();
  h.busy.delete("a");
  h.offline(true);
  await h.service.flush("a");
  expect(h.service.waiting("a")).toBe(true);
  h.offline(false);
  await h.service.recover();
  await h.call("b", "agent_ack", { messageId });
  await h.service.flush();
  expect(h.batches).toEqual([[]]);
  expect(h.service.waiting("a")).toBe(false);
  h.busy.add("a");
  expect(await h.call("a", "agent_wait", { until: "reply", messageId })).toMatchObject({ waiting: true });
  h.busy.delete("a");
  await h.call("b", "agent_ack", { messageId });
  await h.service.flush();
  expect(h.service.waiting("a")).toBe(true);
  expect(h.batches).toHaveLength(1);
});

test("a negative queued reply confirms receipt and resumes an acknowledgment waiter once", async () => {
  const h = setup();
  const { messageId } = await h.call("a", "agent_request", required) as { messageId: string };
  await h.call("a", "agent_wait", { until: "acknowledgment", messageId });
  h.busy.delete("a");
  const reply = { replyTo: messageId, delivery: "queued", requestId: "deny", body: "Denied" };
  await h.call("b", "agent_reply", reply);
  await h.service.flush();
  await h.call("b", "agent_reply", reply);
  await h.service.flush();
  expect(h.batches).toEqual([["Denied"]]);
  expect(h.store.message(messageId)?.acknowledgedAt).toBeTruthy();
  expect(h.store.wait("a")).toBeUndefined();
});

test("revoked acknowledgment routes cannot be confirmed or mistaken for success", async () => {
  for (const reason of ["Participant retired", "Team closed"]) {
    const h = setup();
    const { messageId } = await h.call("a", "agent_message", required) as { messageId: string };
    const args = { until: "acknowledgment", messageId };
    await h.call("a", "agent_wait", args);
    if (reason === "Team closed") h.group.lifecycle = "closed";
    else h.group.members[1]!.retiredAt = new Date().toISOString();
    await expect(h.call("b", "agent_ack", { messageId })).rejects.toThrow("recipient");
    expect(h.service.snapshot("team").messages[0]?.acknowledgmentUnavailable).toBe(reason);
    expect(await h.call("a", "agent_wait", args)).toEqual({ waiting: false, messageId, unavailable: reason });
    expect(h.store.wait("a")).toBeUndefined();
  }
});

test("linked traffic rechecks project and membership and a revoked wake fails final validation", async () => {
  const h = setup();
  h.busy.add("solo");
  const to = { deviceId: "local", threadId: "solo" };
  const { linkId } = await h.call("a", "agent_link", { action: "offer", to, requestId: "offer" }) as { linkId: string };
  await expect(h.call("solo", "agent_link", { action: "accept", linkId, requestId: "accept" })).rejects.toThrow("Only offers");
  await h.call("solo", "agent_link", { action: "accept", linkId });
  const { messageId } = await h.call("a", "agent_request", { ...required, to }) as { messageId: string };
  await h.call("a", "agent_wait", { until: "reply", messageId });
  h.projects.set("solo", "other/repo");
  expect(await h.call("solo", "agent_context")).toMatchObject({ participants: [], inbox: [] });
  await expect(h.call("solo", "agent_ack", { messageId })).rejects.toThrow("recipient");
  h.projects.set("solo", h.group.project);
  expect(await h.call("solo", "agent_context")).toMatchObject({ inbox: [{ id: messageId }] });
  await h.call("solo", "agent_reply", { replyTo: messageId, body: "yes", requestId: "reply" });
  const reply = h.store.reply(messageId)!;
  expect(h.service.canDeliver("a", [reply])).toBe(true);
  h.group.members[0]!.retiredAt = new Date().toISOString();
  expect(h.service.canDeliver("a", [reply])).toBe(false);
  delete h.group.members[0]!.retiredAt;
  await h.call("a", "agent_link", { action: "revoke", linkId });
  expect(h.service.canDeliver("a", [reply])).toBe(false);
  h.busy.clear();
  await h.service.flush();
  expect(h.batches).toEqual([]);
});

test("cross-project consent binds both original repositories even if the endpoints later share a project", async () => {
  const h = setup();
  h.busy.add("solo");
  h.projects.set("solo", "other/repo");
  const to = { deviceId: "local", threadId: "solo" };
  const offer = { action: "offer", to, requestId: "contact", peerProject: "other/repo" };
  const { linkId } = await h.call("a", "agent_link", offer) as { linkId: string };
  const accept = { action: "accept", linkId, peerProject: h.group.project };
  h.projects.set("solo", h.group.project);
  await expect(h.call("solo", "agent_link", accept)).rejects.toThrow("available");
  expect(await h.call("solo", "agent_context")).toMatchObject({ links: [] });
  h.projects.set("solo", "other/repo");
  await h.call("solo", "agent_link", accept);
  const { messageId } = await h.call("a", "agent_request", { ...required, to }) as { messageId: string };
  h.projects.set("solo", h.group.project);
  expect(await h.call("solo", "agent_context")).toMatchObject({ inbox: [], pendingAcknowledgments: [], outstandingRequests: [] });
  await expect(h.call("a", "agent_link", { ...offer, peerProject: h.group.project })).rejects.toThrow("Conflicting");
  h.projects.set("solo", "other/repo");
  await h.call("a", "agent_wait", { until: "reply", messageId });
  await h.call("solo", "agent_reply", { body: "answer", replyTo: messageId, requestId: "answer" });
  const reply = h.store.reply(messageId)!;
  expect(h.service.canDeliver("a", [reply])).toBe(true);
  h.projects.set("a", "other/repo");
  expect(h.service.canDeliver("a", [reply])).toBe(false);
  expect(await h.call("solo", "agent_context")).toMatchObject({ links: [{ available: false }] });
  expect(await h.call("a", "agent_context")).toMatchObject({ links: [], inbox: [] });
});
