/** Opt-in Codex trial. Runs the web adapter in process without binding a port. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { WebChatApi } from "../../server/adapters/web/api";
import { readRuntimeConfig } from "../../server/config/runtime_environment";
import { SWARM_WORKER_INSTRUCTIONS, type SurfaceAdapterContext } from "../../server/core/surface_api";
import { createSurfaceHost } from "../../server/runtime/surface_host";
import { SqliteSwarmStore } from "../../server/storage/swarm_store";

if (!process.argv.includes("--live")) throw new Error("Pass --live to use your configured Codex account.");

const directory = mkdtempSync(join(homedir(), "shepherd-m1-"));
const store = new SqliteSwarmStore(directory);
const threads: string[] = [];
let api: WebChatApi;
let context: SurfaceAdapterContext;
const host = createSurfaceHost({
  config: readRuntimeConfig({ SHEPHERD_DEFAULT_PROVIDER: "codex", SHEPHERD_POLICY: "read_only" }),
  surfaces: [{
    id: "web",
    create(surface) {
      context = surface;
      api = new WebChatApi(context, { hostname: "127.0.0.1", port: 0, origins: [] }, store);
      return { start: async () => {}, stop: () => api.dispose() };
    },
  }],
});

async function create(name: string) {
  mkdirSync(join(directory, name));
  const instructions = SWARM_WORKER_INSTRUCTIONS + " This is an isolated message test. Use only Shepherd communication tools. No shell, file access or delegation. Never send more than one reply. Finish immediately after your requested calls.";
  const thread = await api.browser.create(`~/${basename(directory)}/${name}`, undefined, undefined, undefined,
    "codex", name === "manager" ? undefined : instructions);
  threads.push(thread.threadId);
  return thread.threadId;
}

const active = (id: string) => context.ingress.getThreadState(id).activeTurnId;
async function waitFor(done: () => boolean) {
  const end = Date.now() + 75_000;
  while (!done()) {
    if (Date.now() > end) throw new Error("Timed out waiting for a Codex turn.");
    if (process.platform === "linux") {
      const available = readFileSync("/proc/meminfo", "utf8").match(/MemAvailable:\s+(\d+)/)?.[1];
      if (available && Number(available) < 1_600_000) throw new Error("Low available memory. Stopping trial.");
    }
    await Bun.sleep(400);
  }
}

async function send(id: string, text: string) {
  await context.ingress.submitTurn(id, { source: "swarm_assignment", input: [{ type: "text", text }] });
  await waitFor(() => !active(id));
}

async function trial() {
  const manager = await create("manager"), asker = await create("asker"), responder = await create("responder");
  let group = await api.groups.create({ name: "Trial", project: directory, managerThreadId: manager, strategy: "" });
  for (const [threadId, name] of [[asker, "asker"], [responder, "responder"]]) {
    group = await api.groups.addMember(group.id, group.revision, { name, threadId, assignment: "Communication trial" });
  }
  await send(asker, 'Use agent_context to find responder. Send agent_request to responder with body "Reply with only ORANGE", delivery "queued", requestId "color". Register swarm_wait until reply using its messageId and end this turn. On the subsequent reply turn, call swarm_submit to parent with the exact reply body and requestId "handoff".');
  const pending = store.communication.read();
  assert.equal(pending.waits.length, 1);
  assert.equal(pending.waits[0].messageId, pending.messages[0].id);
  assert.equal(pending.messages[0].deliveredAt, undefined);
  await send(responder, 'Read agent_context and answer the inbox request via agent_reply with delivery "wake", the requested text and requestId "answer". End the turn.');
  assert(store.communication.read().messages.some(m => m.kind === "reply"));
  await waitFor(() => !active(asker) && store.communication.read().messages.some(m => m.kind === "submit"));
  const { waits, messages } = store.communication.read();
  assert.equal(waits.length, 0);
  assert.deepEqual(messages.map(m => [m.kind, m.from, m.to, m.delivery, !!m.deliveredAt]), [
    ["request", asker, responder, "queued", true],
    ["reply", responder, asker, "wake", true],
    ["submit", asker, manager, "silent", false],
  ]);
  assert.equal(messages[1].replyTo, messages[0].id);
  assert.equal(messages[1].body, "ORANGE");
  assert.equal(messages[2].body, messages[1].body);
  assert.equal(active(manager), null);
  console.log("PASS peer request, reply wake and submission");
}

try {
  await host.start();
  await trial();
} finally {
  for (const id of threads.reverse()) {
    try {
      if (!active(id)) await api!.browser.application.conversation.archiveThread(id);
    } catch (error) { console.warn("Trial thread cleanup failed", error); }
  }
  await host.stop();
  store.close();
  rmSync(directory, { recursive: true, force: true });
}
