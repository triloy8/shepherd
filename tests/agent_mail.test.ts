import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { AgentCommunicationService } from "../server/core/surface/agent_communication.js";
import { SqliteSwarmStore } from "../server/storage/swarm_store.js";
import type { MailFrame } from "../server/ports/agent_mail.js";
import type { JsonValue } from "../shared/protocol/dynamic_tools.js";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const close of cleanup.splice(0)) close(); });

function host(deviceId: string) {
  const dir = mkdtempSync(join(tmpdir(), "mail-"));
  const threadId = "shared-id";
  const project = "owner/" + deviceId;
  const projects = new Map([[threadId, project]]);
  let busy = true;
  let database = new SqliteSwarmStore(dir);
  const wakes: string[][] = [];
  function open() {
    return new AgentCommunicationService({
      store: database.communication, groups: () => [], deviceId, fleet: true,
      projects: () => new Map(projects), activeTurn: () => busy ? "turn" : null,
      watchChildren: async () => {}, changed() {},
      wake: async (id, messages, wait) => {
        if (!service.canDeliver(id, messages, wait)) throw Error("No longer authorized");
        wakes.push(messages.map(m => m.body));
      },
    });
  }
  let service = open();
  cleanup.push(() => { database.close(); rmSync(dir, { recursive: true, force: true }); });
  const call = (tool: string, args: JsonValue = {}) => service.handle({
    threadId, turnId: "turn", namespace: "shepherd", tool, callId: "call", arguments: args,
  });
  return {
    dir, project, projects, call, wakes, address: { deviceId, threadId },
    idle: () => { busy = false; },
    flush: () => service.flush(),
    restart() { database.close(); database = new SqliteSwarmStore(dir); service = open(); },
    inspect: (linkId: string) => service.direct(threadId, linkId, {}),
    get store() { return database.communication; },
    due(now = 1000) {
      const frames: MailFrame[] = [];
      service.mail!.pump(frame => frames.push(frame), now);
      return frames;
    },
    receive(frame: MailFrame) {
      let receipt: MailFrame | undefined;
      service.mail!.receive(frame, reply => { receipt = reply; });
      return receipt;
    },
  };
}

async function pair() {
  const a = host("alpha"), b = host("beta");
  const { linkId } = await a.call("agent_link", { action: "offer", to: b.address, peerProject: b.project, requestId: "offer" }) as { linkId: string };
  const offer = a.due()[0]!;
  a.receive(b.receive(offer)!);
  expect(await b.call("agent_context")).toMatchObject({ links: [{ linkId, address: a.address, peerProject: a.project }] });
  await b.call("agent_link", { action: "accept", linkId, peerProject: a.project });
  b.receive(a.receive(b.due()[0]!)!);
  expect(await a.call("agent_context")).toMatchObject({ participants: [{ address: b.address }] });
  const args = { to: b.address, body: "Which test?", requestId: "ask", acknowledgment: "required" };
  const { messageId } = await a.call("agent_request", args) as { messageId: string };
  return { a, b, linkId, messageId, args };
}

test("offline enqueue and lost commit survive restart, colliding IDs, conflicting replay and late acknowledgment", async () => {
  const { a, b, args, messageId } = await pair();
  const first = a.due()[0]!;
  expect(a.due(1200)).toEqual([]);
  a.restart();
  expect(a.due(2000)).toEqual([first]);
  expect(b.receive({ ...first, source: "impostor" })).toBeUndefined();
  expect(b.receive({ ...first, destination: "other" })).toBeUndefined();
  expect(b.store.message(messageId)).toBeUndefined();
  const lost = b.receive(first)!;
  a.receive({ ...lost, source: "other" });
  expect(a.store.message(messageId)?.receivedAt).toBeUndefined();
  b.restart();
  if (first.event.kind !== "message") throw Error("Expected message");
  expect(b.receive({ ...first, event: { kind: "message", message: { ...first.event.message, body: "changed" } } })).toBeUndefined();
  a.receive(b.receive(a.due(4000)[0]!)!);
  expect(a.due(10000)).toEqual([]);
  expect(await a.call("agent_request", args)).toMatchObject({ messageId, message: { receivedAt: expect.any(String) } });
  expect(a.store.message(messageId)?.deliveredAt).toBeUndefined();
  expect(await a.call("agent_context")).toMatchObject({ inbox: [] });
  expect(await b.call("agent_context")).toMatchObject({ inbox: [{ id: messageId, fromAddress: a.address }] });
  expect(await b.call("agent_context")).toMatchObject({ inbox: [] });
  await a.call("agent_wait", { until: "acknowledgment", messageId });
  a.idle();
  await b.call("agent_ack", { messageId });
  b.restart();
  b.receive(a.receive(b.due()[0]!)!);
  expect(a.store.message(messageId)?.deliveredAt).toBeTruthy();
  expect(a.store.message(messageId)?.acknowledgedAt).toBeUndefined();
  const ack = b.due()[0]!;
  a.receive(ack);
  a.restart();
  await a.flush();
  b.receive(a.receive(ack)!);
  await a.flush();
  expect(a.wakes).toEqual([[]]);
  expect(a.store.message(messageId)?.acknowledgedAt).toBeTruthy();
});

test("remote reply wakes only the explicit waiter once and confirms a declined request", async () => {
  const { a, b, messageId } = await pair();
  await a.call("agent_wait", { until: "reply", messageId });
  a.idle();
  a.receive(b.receive(a.due()[0]!)!);
  await b.call("agent_context");
  await b.call("agent_reply", { replyTo: messageId, body: "Denied", requestId: "answer" });
  b.receive(a.receive(b.due()[0]!)!);
  const reply = b.due()[0]!;
  a.receive(reply);
  await a.flush();
  b.receive(a.receive(reply)!);
  await a.flush();
  expect(a.wakes).toEqual([["Denied"]]);
  expect(a.store.message(messageId)?.acknowledgedAt).toBeTruthy();
  expect(a.store.wait(a.address.threadId)).toBeUndefined();
});

test("offline revocation blocks stale traffic, clears the peer wait and survives restart", async () => {
  const { a, b, messageId, linkId } = await pair();
  await a.call("agent_wait", { until: "reply", messageId });
  const stale = a.due()[0]!;
  await b.call("agent_link", { action: "revoke", linkId });
  b.restart();
  expect(b.receive(stale)).toBeUndefined();
  expect(b.store.message(messageId)).toBeUndefined();
  b.receive(a.receive(b.due()[0]!)!);
  expect(a.store.wait(a.address.threadId)).toBeUndefined();
  expect(a.due(50000)).toEqual([]);
  expect(await a.call("agent_context")).toMatchObject({ links: [] });
});

test("project drift pauses transmission and destination acceptance, outbox faults roll back sends", async () => {
  const { a, b, args, messageId } = await pair();
  a.projects.clear();
  expect(a.due()).toEqual([]);
  a.projects.set(a.address.threadId, a.project);
  const frame = a.due(2000)[0]!;
  b.projects.set(b.address.threadId, a.project);
  expect(b.receive(frame)).toBeUndefined();
  expect(b.store.message(messageId)).toBeUndefined();
  const fault = new Database(join(a.dir, "shepherd.db"));
  fault.exec("CREATE TRIGGER fail BEFORE INSERT ON outbox BEGIN SELECT RAISE(ABORT, 'outbox fault'); END");
  fault.close();
  await expect(a.call("agent_request", { ...args, requestId: "other" })).rejects.toThrow("outbox fault");
  expect(a.store.sent(a.address.threadId, "other")).toBeUndefined();
});

test("the read-only inspector separates retries, receipt, delivery and confirmation for colliding thread IDs", async () => {
  const { a, b, linkId, messageId } = await pair();
  const status = () => a.inspect(linkId)!;
  expect(status().link).toMatchObject({ crossDevice: true, peer: b.address, transfer: { messageId, count: 1, attempts: 0 } });
  const queued = a.due()[0]!;
  expect(status().link.transfer).toMatchObject({ attempts: 1, retryAt: 2000 });
  a.receive(b.receive(queued)!);
  expect(status().link.transfer).toBeUndefined();
  expect(status().messages[0]).toMatchObject({ id: messageId, from: "self", to: "peer", receivedAt: expect.any(String) });
  expect(b.inspect(linkId)?.messages[0]).toMatchObject({ from: "peer", to: "self" });
  expect(b.due()).toEqual([]);
  expect(status().messages[0]?.deliveredAt).toBeUndefined();
  await b.call("agent_context");
  b.receive(a.receive(b.due()[0]!)!);
  expect(status().messages[0]?.deliveredAt).toBeTruthy();
  expect(status().messages[0]?.acknowledgedAt).toBeUndefined();
  await b.call("agent_ack", { messageId });
  b.receive(a.receive(b.due()[0]!)!);
  expect(status().messages[0]?.acknowledgedAt).toBeTruthy();
  b.projects.clear();
  expect(b.inspect(linkId)).toBeUndefined();
  expect(a.wakes).toEqual([]);
  expect(b.wakes).toEqual([]);
});
