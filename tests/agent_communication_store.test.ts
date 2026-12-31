import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentCommunication } from "../shared/protocol/agent_communication.js";
import { FileAgentCommunicationStore, MemoryAgentCommunicationStore } from "../server/storage/agent_communication_store.js";
import { FileSwarmStore } from "../server/storage/swarm_store.js";

const directories: string[] = [];
function temporaryDirectory() {
  const directory = mkdtempSync(join(tmpdir(), "agent-communication-"));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function snapshot(): AgentCommunication {
  const createdAt = "2026-01-01T10:00:00.000Z";
  const groupId = "team";
  return {
    messages: [
      { id: "m1", groupId, from: "a", to: "b", kind: "request", body: "status?\n📩",
        delivery: "queued", createdAt, requestId: "r1", deliveredAt: createdAt },
      { id: "m2", groupId, from: "b", to: "a", kind: "reply", body: "done",
        delivery: "wake", createdAt, requestId: "r2", replyTo: "m1" },
    ],
    waits: [
      { threadId: "a", groupId, until: "reply", messageId: "m1", createdAt },
      { threadId: "b", groupId, until: "children", createdAt },
    ],
  };
}

for (const [name, create] of Object.entries({
  memory: () => new MemoryAgentCommunicationStore(),
  file: () => new FileAgentCommunicationStore(temporaryDirectory()),
})) {
  test(`${name} isolates stored messages and waits from caller mutations and other hosts`, () => {
    const store = create();
    const state = snapshot();
    expect(store.read()).toEqual({ messages: [], waits: [] });
    store.save(state);
    state.messages[0].body = "changed";
    state.waits.pop();
    const read = store.read();
    expect(read).toEqual(snapshot());
    read.messages.shift();
    read.waits[0].threadId = "changed";
    expect(store.read()).toEqual(snapshot());
    expect(create().read()).toEqual({ messages: [], waits: [] });
  });

  test(`${name} rejects malformed snapshots without changing the saved state`, () => {
    const store = create();
    const state = snapshot();
    store.save(state);
    const invalid = [
      null, {}, { messages: [], waits: null }, { messages: [null], waits: [] },
      { ...state, messages: [...state.messages, state.messages[0]] },
      ...[{ id: "" }, { from: "a\n" }, { to: 42 }, { groupId: null }, { body: " " },
        { kind: "other" }, { delivery: "other" }, { createdAt: "invalid" },
        { requestId: undefined }, { replyTo: null }, { deliveredAt: false }]
        .map(fields => ({ ...state, messages: [{ ...state.messages[0], ...fields }] })),
      ...[{ threadId: "" }, { groupId: 0 }, { until: "other" }, { messageId: [] }, { createdAt: null }]
        .map(fields => ({ ...state, waits: [{ ...state.waits[0], ...fields }] })),
    ];
    for (const value of invalid) {
      expect(() => store.save(value as AgentCommunication)).toThrow("Invalid agent communication snapshot");
      expect(store.read()).toEqual(state);
    }
  });
}

test("file snapshots survive restart, replace both arrays and coexist with swarm records", () => {
  const directory = temporaryDirectory();
  const store = new FileAgentCommunicationStore(directory);
  store.save(snapshot());
  expect(new FileAgentCommunicationStore(directory).read()).toEqual(snapshot());
  expect(new FileSwarmStore(directory).list()).toEqual([]);
  const file = join(directory, "agent-communication", "snapshot.json");
  if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
  const previous = statSync(file).ino;
  store.save({ messages: [], waits: [] });
  expect(statSync(file).ino).not.toBe(previous);
  expect(new FileAgentCommunicationStore(directory).read()).toEqual({ messages: [], waits: [] });
});

test("file reads surface corrupt snapshots and failed replacements leave no temporary files", () => {
  const directory = temporaryDirectory();
  const store = new FileAgentCommunicationStore(directory);
  const folder = join(directory, "agent-communication");
  const file = join(folder, "snapshot.json");
  mkdirSync(file, { recursive: true });
  expect(() => store.save(snapshot())).toThrow();
  expect(readdirSync(folder)).toEqual(["snapshot.json"]);
  rmSync(file, { recursive: true });
  for (const data of ["{", '{"messages":[],"waits":[{}]}']) {
    writeFileSync(file, data);
    expect(() => store.read()).toThrow();
  }
});
