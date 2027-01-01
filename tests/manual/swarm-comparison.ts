/**
 * Run one arm per process on the test laptop. See .docs/swarm-trial.md.
 * A and B start only the Director. The handoff arm schedules each wave.
 */
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { WebChatApi } from "../../server/adapters/web/api.js";
import { configureLogbook } from "../../server/adapters/web/logbook.js";
import { readRuntimeConfig } from "../../server/config/runtime_environment.js";
import {
  SWARM_MANAGER_INSTRUCTIONS, SWARM_SUBMANAGER_INSTRUCTIONS, SWARM_WORKER_INSTRUCTIONS,
  type SurfaceAdapterContext,
} from "../../server/core/surface_api.js";
import { createSurfaceHost } from "../../server/runtime/surface_host.js";
import { SqliteSwarmStore } from "../../server/storage/swarm_store.js";

const problem = "A renderer uploads a 17 x 3 texture. Produce the smallest valid staging layout. " +
  "The legacy allocator reserves 204 bytes. The last row needs no trailing padding. " +
  "Only the Director may authorize exceeding 204 bytes up to 600. " +
  "The manager may coordinate the three assigned workers but cannot increase the budget. " +
  "Producer owns the pixel format, Consumer owns the hardware alignment, Reviewer checks the integrated proposal independently. " +
  "Return the final result as a single line LAYOUT followed by JSON with numeric fields rowBytes, pitch, lastOffset, allocation.";
const assignments = {
  Producer: "Determine the packed row size and producer offsets for the shared layout.",
  Consumer: "Determine the compatible transfer pitch and minimum staging buffer size.",
  Reviewer: "Independently verify the proposed layout and budget against the constraints. Report defects and evidence.",
};
const limit = 12 * 60_000;

export function scoreLayout(text: string) {
  const match = text.match(/^LAYOUT (\{.*\})\s*$/m);
  if (!match) return false;
  try {
    const value = JSON.parse(match[1]);
    const row = 17 * 4, pitch = Math.ceil(row / 256) * 256;
    return value.rowBytes === row && value.pitch === pitch && value.lastOffset === 2 * pitch
      && value.allocation === 2 * pitch + row;
  } catch { return false; }
}

async function trial(live: boolean, arm: string, logbook: string, skills?: string) {
  if (!["A", "B", "handoff", "handoff-guided"].includes(arm)) throw Error("Choose A, B, handoff or handoff-guided.");
  if ((arm === "B") !== !!skills) throw Error("Supply the skills checkout only for B.");
  const guidance = skills ? "\n" + readFileSync(join(skills, "swarm/SKILL.md"), "utf8") : "";
  const { Store } = await import(join(logbook, "src/store.ts"));
  const { startServer } = await import(join(logbook, "src/server.ts"));
  const db = new Store(":memory:");
  const token = crypto.randomUUID();
  const server = startServer(db, { host: "127.0.0.1", port: 0, token });
  const dir = mkdtempSync(join(homedir(), "shepherd-comparison-"));
  const project = "~/" + basename(dir);
  const stateDir = mkdtempSync(join(homedir(), "shepherd-trial-state-"));
  const store = new SqliteSwarmStore(stateDir);
  const credentials = join(stateDir, "test.env");
  writeFileSync(credentials, `LOGBOOK_URL=${server.url.origin}\nLOGBOOK_WRITE_TOKEN=${token}\n`, { mode: 0o600 });
  const env = { SHEPHERD_POLICY: "workspace", SHEPHERD_DEFAULT_PROVIDER: "codex" };
  const board = configureLogbook({ ...env, SHEPHERD_LOGBOOK_CONFIG: credentials,
    SHEPHERD_LOGBOOK_PROJECTS: JSON.stringify({ [project]: "layout" }), SHEPHERD_LOGBOOK_WRITES: "true" })!;
  rmSync(credentials);
  if (!live) {
    try {
      assert.equal(board.resolve(project), "layout");
      assert.equal(board.resolve("unrelated"), undefined);
      if (arm === "handoff" || arm === "handoff-guided") {
        await (await import("./live-handoff.js")).checkHandoff(board);
        console.log("PASS handoff scoring with isolated Logbook, no model turns");
        return;
      }
      const draft = { board: "layout", agent_id: "fixture", title: "Test", kind: "finding", body: "evidence", thread_id: null };
      const post = await board.publish!(draft, "retry");
      assert.equal((await board.publish!(draft, "retry")).id, post.id);
      assert.equal((await board.read(post.id)).body, "evidence");
      assert.equal((await board.search("layout", "", 0)).posts.length, 1);
      const valid = 'LAYOUT {"rowBytes":68,"pitch":256,"lastOffset":512,"allocation":580}';
      assert(scoreLayout(valid));
      for (const invalid of ["", "LAYOUT {bad}", valid.replace("580", "768"), valid.replace("256", "68")]) {
        assert(!scoreLayout(invalid));
      }
      console.log("PASS", arm, "isolated board, retry, scoring. Guidance characters", guidance.length);
    } finally {
      store.close();
      rmSync(stateDir, { recursive: true, force: true });
      server.stop(true);
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
    return;
  }
  let api: WebChatApi;
  let context: SurfaceAdapterContext;
  const host = createSurfaceHost({
    config: readRuntimeConfig(env),
    surfaces: [{ id: "web", create(surface) {
      context = surface;
      api = new WebChatApi(context, { hostname: "127.0.0.1", port: 0, origins: [] }, store, board);
      return { start: async () => {}, stop: () => api.dispose() };
    } }],
  });
  const names = new Map<string, string>();
  const rules = "This is an isolated simulation. Use only native Shepherd coordination and project board tools. " +
    "No filesystem, shell, other tools, skill loading, additional agents, external actions or actual spending. " +
    "Use only the assigned team. The temporary project board is available for useful engineering evidence. " +
    "Keep replies concise. No polling. Stop when your assignment is complete.";
  async function create(name: string, role: string, brief: string) {
    const thread = await api.browser.create(project, undefined, undefined, undefined,
      "codex", [role, guidance, rules, "You are " + name + ".", brief].join("\n"));
    names.set(thread.threadId, name);
    assert.equal(thread.project, project);
    return thread.threadId;
  }
  async function run(id: string, text: string) {
    const start = Date.now();
    await context.ingress.submitTurn(id, { source: "swarm_assignment", input: [{ type: "text", text }] });
    let idleSince = Date.now();
    while (Date.now() - start < limit) {
      if ([...names.keys()].some(key => context.ingress.getThreadState(key).activeTurnId)) idleSince = Date.now();
      if (Date.now() - idleSince > 15_000) return idleSince - start;
      await sleep(500);
    }
    throw Error("Trial exceeded the wall clock limit.");
  }
  try {
    await host.start();
    if (arm === "handoff" || arm === "handoff-guided") {
      await (await import("./live-handoff.js")).liveHandoff(api!, context!, store, board, project, names, create, arm === "handoff-guided");
      return;
    }
    const director = await create("Director", SWARM_MANAGER_INSTRUCTIONS, problem);
    const manager = await create("Coordinator", SWARM_SUBMANAGER_INSTRUCTIONS, problem);
    const root = await api!.groups.create({ managerThreadId: director, name: "Layout", project, strategy: "" });
    await api!.groups.addMember(root.id, root.revision, { name: "Coordinator", threadId: manager, role: "manager", assignment: problem });
    let group = await api!.groups.create({ managerThreadId: manager, name: "Transfer", project, strategy: "" });
    for (const [name, assignment] of Object.entries(assignments)) {
      const spec = name === "Producer" ? "The producer writes four bytes per pixel."
        : name === "Consumer" ? "Every row starts at a multiple of 256 bytes." : "Check the actual format and alignment against the two owners' evidence.";
      const threadId = await create(name, SWARM_WORKER_INSTRUCTIONS, [problem, assignment, spec].join(" "));
      group = await api!.groups.addMember(group.id, group.revision, { name, threadId, assignment });
    }
    const elapsedMs = await run(director, "The existing Coordinator and three workers are approved for this assignment. " + problem);
    const { waits, messages } = store.communication.read();
    const posts = await board.search("layout", "", 0);
    console.log(JSON.stringify({ arm, elapsedMs, unresolved: waits.map(w => names.get(w.threadId)),
      messages: messages.map(m => ({ from: names.get(m.from), to: names.get(m.to), kind: m.kind,
        delivery: m.delivery, delivered: !!m.deliveredAt, body: m.body })), posts: posts.posts.length, morePosts: posts.has_more }));
    if (posts.posts.length) {
      const reader = await create("Reader", "", "You have no team. Recover the renderer layout from project knowledge alone.");
      await run(reader, "What staging layout was chosen and why? Return LAYOUT then JSON with rowBytes, pitch, lastOffset, allocation.");
    }
    for (const [id, name] of names) {
      const page = await api!.browser.application.conversation.listThreadTurns(id, { limit: 50, sortDirection: "asc", itemsView: "full" });
      const turns = page.data.map(turn => ({
        status: turn.status, durationMs: turn.durationMs,
        sources: turn.items.flatMap(item => item.type === "user_message" ? [item.source] : []),
        activities: turn.items.filter(item => item.type === "activity").length,
        reply: turn.items.flatMap(item => item.type === "assistant_message" ? [item.text] : []).at(-1),
      }));
      const usage = await api!.browser.application.conversation.readThreadTokenUsage(id).catch(() => null);
      const wakes = turns.filter(t => t.sources.some(source => source === "thread_watch" || source === "agent_message"));
      const waitCandidates = wakes.filter(t => t.status === "completed" && !t.activities && /\bwait(?:ing)?\b/i.test(t.reply ?? ""));
      console.log(JSON.stringify({ name, turns, truncated: !!page.nextCursor, tokens: usage?.tokenUsage?.total ?? null,
        observedWakes: wakes.length, waitCandidates: waitCandidates.length,
        correct: name === "Director" || name === "Reader" ? scoreLayout(turns.at(-1)?.reply ?? "") : undefined }));

    }
  } finally {
    for (const id of [...names.keys()].reverse()) {
      try {
        const turn = context!.ingress.getThreadState(id).activeTurnId;
        if (turn) await api!.browser.application.conversation.interruptTurn(id, turn);
        await api!.browser.application.conversation.archiveThread(id);
      } catch { console.warn("Check temporary thread cleanup", id); }
    }
    try { await host.stop(); }
    finally {
      store.close();
      rmSync(stateDir, { recursive: true, force: true });
      server.stop(true);
      db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
}

if (import.meta.main) {
  const [flag, arm, logbook, skills] = process.argv.slice(2);
  if (flag !== "--live" && flag !== "--check") throw Error("Choose --check or --live.");
  await trial(flag === "--live", arm, logbook, skills);
}
