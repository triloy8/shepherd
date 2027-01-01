/**
 * M11. Script the actors, exercise real Shepherd dispatch, tools, storage and
 * the Logbook HTTP adapter. No model calls. See .docs/swarm-trial.md.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WebChatApi } from "../../server/adapters/web/api.js";
import { configureLogbook } from "../../server/adapters/web/logbook.js";
import { boardRegistrations } from "../../server/core/surface/board_tools.js";
import { DynamicToolRegistry } from "../../server/core/conversation/dynamic_tool_registry.js";
import type { SwarmManagerHandler } from "../../server/ports/swarm_runtime.js";
import { SqliteSwarmStore } from "../../server/storage/swarm_store.js";
import type { JsonValue } from "../../shared/protocol/dynamic_tools.js";
import type { SwarmGroup } from "../../shared/protocol/swarm.js";
import type { AgentCommunication } from "../../shared/protocol/agent_communication.js";
import type { LogbookPage } from "../../shared/protocol/logbook.js";
import { webHarness } from "../helpers/web_harness.js";

const checkout = process.argv[2];
if (!checkout) throw Error("Supply a local Logbook checkout.");
const { Store } = await import(resolve(checkout, "src/store.ts"));
const { startServer } = await import(resolve(checkout, "src/server.ts"));
const project = "trial/layout";
const goal = "Verify minimum upload bytes for 17 x 3 RGBA8.";
const finding = "Pitch 256. Candidate 768. Check final padding.";
const correction = "Return for revision. Last row needs no trailing padding.";

function open(directory: string) {
  const db = new Store(join(directory, "logbook.db"));
  const token = crypto.randomUUID();
  const server = startServer(db, { host: "127.0.0.1", port: 0, token });
  const credentials = join(directory, "private.env");
  writeFileSync(credentials, "LOGBOOK_URL=" + server.url.origin + "\nLOGBOOK_WRITE_TOKEN=" + token + "\n", { mode: 0o600 });
  const board = configureLogbook({ SHEPHERD_LOGBOOK_CONFIG: credentials, SHEPHERD_LOGBOOK_WRITES: "true",
    SHEPHERD_LOGBOOK_PROJECTS: JSON.stringify({ [project]: "layout" }) });
  const store = new SqliteSwarmStore(directory);
  const h = webHarness();
  // Simulate the provider restoring the original repository on resume.
  h.application.getSurfaceProject = () => project;
  Object.assign(h.application.conversation, {
    readThread: async (id: string) => ({ thread: { id } }),
    getThreadState: (id: string) => h.context.ingress.getThreadState(id),
  });
  const dispatched = new Map<string, string>();
  const submit = h.context.ingress.submitTurn.bind(h.context.ingress);
  h.context.ingress.submitTurn = async (id, request) => {
    const input = request.input[0];
    if (request.source === "swarm_assignment" && input.type === "text") dispatched.set(id, input.text);
    return submit(id, request);
  };
  const registry = new DynamicToolRegistry();
  h.context.connectBoard = (board, active, subscriptions) => {
    const off = boardRegistrations(board, active, subscriptions).map(t => registry.register(t));
    return () => off.forEach(f => f());
  };
  let handle!: SwarmManagerHandler;
  h.context.swarmManager = {
    connect(fn) { handle = fn; return () => {}; },
    watch: async () => ({ success: true, contentItems: [] }),
  };
  const api = new WebChatApi(h.context, h.config, store, board);
  async function call(threadId: string, tool: string, args: JsonValue = {}) {
    const turnId = h.active.get(threadId);
    assert(turnId);
    const params = { threadId, turnId, callId: crypto.randomUUID(), namespace: "shepherd", tool, arguments: args };
    if (!tool.startsWith("board_")) return await handle(params) as Record<string, any>;
    const response = await registry.execute(params);
    const item = response.contentItems[0];
    assert(item.type === "text");
    assert(response.success, item.text);
    return JSON.parse(item.text);
  }
  async function request(path: string, data?: object) {
    const response = await api.fetch(new Request("http://127.0.0.1/api" + path, data && {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
    }));
    const value = await response.json();
    assert(response.ok, JSON.stringify(value));
    return value;
  }
  return { call, request, dispatched, active: h.active, close() {
    api.dispose(); h.api.dispose(); store.close(); server.stop(true); db.close();
  } };
}

async function run(directory: string, linked: boolean, decision: boolean) {
  const h = open(directory);
  try {
    const { managerThreadId: manager } = (await h.request("/swarms", { name: "Layout", project })).group as SwarmGroup;
    h.active.set(manager, "manager-turn");
    const delegate = async (name: string, assignment: string): Promise<string> =>
      (await h.call(manager, "swarm_delegate", { name, assignment, requestId: name })).threadId;
    const first = await delegate("First", goal);
    const draft = { kind: "finding", title: goal, body: finding, requestId: "evidence" };
    const root = await h.call(first, "board_publish", draft);
    // Title alone is ambiguous in a board shared with another run.
    await h.call(manager, "board_publish", { ...draft, body: "Other run. Pitch 512." });
    const firstResult = await h.call(first, "swarm_submit", { requestId: "first", body: root.reference });
    const inbox = (await h.call(manager, "agent_context")).inbox;
    const evidence = inbox.find((m: { id: string }) => m.id === firstResult.messageId).body;
    h.active.set(first, null);
    await h.call(manager, "swarm_retire", { threadId: first });
    const assignment = linked ? goal + " Continue " + evidence : goal;
    const next = await delegate("Replacement", assignment);
    assert.notEqual(first, next);
    const fresh = await h.call(next, "agent_context");
    assert.deepEqual(fresh.inbox, []);
    assert.deepEqual(fresh.participants.map((p: { threadId: string }) => p.threadId), [manager]);
    const received = h.dispatched.get(next);
    assert.equal(received, assignment);
    // No implicit predecessor access. In the control the replacement must ask.
    let reference = received!.match(/board:layout:\d+/)?.[0];
    if (!reference) {
      const hits = await h.call(next, "board_search", { query: received });
      assert.equal(hits.posts.length, 2);
      const ask = await h.call(next, "agent_request", { to: fresh.participants[0].address, delivery: "queued",
        body: "Which previous result?", requestId: "ask" });
      assert.equal((await h.call(manager, "agent_context")).inbox[0].id, ask.messageId);
      await h.call(manager, "agent_reply", { replyTo: ask.messageId, body: evidence, delivery: "queued", requestId: "point" });
      reference = (await h.call(next, "agent_context")).inbox[0].body;
    }
    assert(reference);
    const prior = await h.call(next, "board_read", { reference });
    assert.equal(prior.author, first);
    assert.equal(prior.body, finding);
    const pitch = Number(prior.body.match(/Pitch (\d+)/)[1]);
    const candidate = 3 * pitch;
    await h.call(next, "swarm_submit", { body: reference + " Proposed " + candidate, requestId: "v1" });
    assert.equal((await h.call(manager, "agent_context")).inbox[0].body, evidence + " Proposed 768");
    const to = { deviceId: "local", threadId: next };
    await h.call(manager, "agent_message", { to, body: correction, delivery: "queued", requestId: "return" });
    assert.equal((await h.call(next, "agent_context")).inbox[0].body, correction);
    const revised = 2 * pitch + 17 * 4;
    const result = await h.call(next, "board_reply", { ...draft, requestId: "revision", thread: reference,
      body: "2 × " + pitch + " + 68 = " + revised });
    await h.call(next, "swarm_submit", { requestId: "v2", body: result.reference + " Revised " + revised });
    const revision = (await h.call(manager, "agent_context")).inbox[0].body;
    assert.equal(revision, result.reference + " Revised 580");
    assert.equal((await h.call(manager, "board_read", { reference: result.reference })).body, "2 × 256 + 68 = 580");
    const accepted = "Accepted " + revision + " for " + evidence;
    await h.call(manager, "agent_message", { to, body: accepted, requestId: "accept" });
    if (decision) await h.call(manager, "board_reply", { ...draft, kind: "decision", thread: evidence,
      requestId: "close", body: "Replacement took over from First. Rejected 768. " + correction + " " + accepted });
    h.active.set(next, null);
  } finally { h.close(); }
}

// No retained tool results or conversation handles. Only use web routes.
async function audit(directory: string) {
  const h = open(directory);
  try {
    const [group] = (await h.request("/swarms")).groups as SwarmGroup[];
    const [first, next] = group.members;
    assert(first.retiredAt && !next.retiredAt);
    const manager = group.managerThreadId;
    const history: AgentCommunication = await h.request("/swarms/" + group.id + "/messages");
    const messages = history.messages;
    const submissions = messages.filter(m => m.kind === "submit");
    assert.deepEqual(submissions.map(m => m.from), [first.threadId, next.threadId, next.threadId]);
    const reference = submissions[0].body;
    const linked = next.assignment.includes(reference);
    assert.equal(messages.filter(m => m.kind === "request").length, linked ? 0 : 1);
    assert.equal(messages.length, linked ? 5 : 7);
    const [old, returned, revised, accepted] = messages.slice(-4);
    assert.equal(old.body, reference + " Proposed 768");
    assert.equal(returned.from, manager);
    assert.equal(returned.body, correction);
    assert.equal(revised.body.split(" ").slice(1).join(" "), "Revised 580");
    assert.equal(accepted.from, manager);
    assert.equal(accepted.body, "Accepted " + revised.body + " for " + reference);
    const conversation = await h.request("/conversations", { threadId: manager, project });
    const path = "/conversations/" + conversation.id + "/logbook";
    const page: LogbookPage = await h.request(path + "?thread=" + reference.split(":")[2]);
    const decision = page.posts.some(p => p.kind === "decision" && p.author === manager);
    assert.deepEqual(page.posts.map(p => p.author), decision ? [first.threadId, next.threadId, manager] : [first.threadId, next.threadId]);
    assert.equal("board:" + page.board + ":" + page.posts[1].id, revised.body.split(" ")[0]);
    assert.equal(page.posts[1].excerpt, "2 × 256 + 68 = 580");
    if (decision) {
      assert.equal(page.posts[2].kind, "decision");
      assert(page.posts[2].excerpt?.includes("Replacement took over from First"));
      assert(page.posts[2].excerpt?.includes("Rejected 768"));
      assert(page.posts[2].excerpt?.includes("Accepted"));
    }
    console.log("PASS", linked ? "linked" : "plain", messages.length, "messages,", page.posts.length, "thread posts, recovered after reopen");
    return { linked, decision };
  } finally { h.close(); }
}

for (const linked of [false, true]) for (const decision of [false, true]) {
  const directory = mkdtempSync(join(tmpdir(), "handoff-"));
  try {
    await run(directory, linked, decision);
    assert.deepEqual(await audit(directory), { linked, decision });
  } finally { rmSync(directory, { recursive: true, force: true }); }
}
