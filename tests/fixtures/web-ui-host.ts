import type { SwarmManagerHandler } from "../../server/ports/swarm_runtime.js";
import { installWebSkills } from "../helpers/web_skills_harness";
import { installWebSettings } from "../helpers/web_settings_harness";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
// Local browser-test fixture. Never imported by production entrypoints.
import { createWebChatAdapter } from "../../server/adapters/web/server.js";
import { SqliteSwarmStore } from "../../server/storage/swarm_store.js";
import { ConversationSignalExecutor } from "../../server/core/signals/conversation_signal_executor.js";
import { SignalDispatcher } from "../../server/core/signals/signal_dispatcher.js";
import { ThreadWatchService } from "../../server/core/signals/thread_watch_service.js";
import { webHarness } from "../helpers/web_harness.js";
import type { HistoryItem, HistoryTurn, StoredThreadSummary } from "../../shared/protocol/requests.js";
import type { BridgeEvent } from "../../shared/protocol/events.js";

const h = webHarness();
const swarmDirectory = await mkdtemp(join(tmpdir(), "shepherd-team-ui-"));
let managerHandler: SwarmManagerHandler | undefined;
const watchSmokeManagers = new Map<string, string[]>();
if (swarmDirectory) h.context.swarmManager = {
  connect: handler => { managerHandler = handler; return () => { managerHandler = undefined; }; },
  watch: async (params, group, threads) => watchSmokeManagers.has(params.threadId)
    ? threadWatches.watchThreads({ ...params, arguments: { group, threads } })
    : { success: true, contentItems: [{ type: "text", text: "Fixture watches installed." }] },
};
const makeAdapter = () => {
  const config = { ...h.config, port: Number(process.env.UI_TEST_PORT ?? 8799), origins: [...h.config.origins, ...(process.env.UI_TEST_ORIGIN ? [process.env.UI_TEST_ORIGIN] : [])] };
  return createWebChatAdapter(h.context, config, new SqliteSwarmStore(swarmDirectory));
};
Object.assign(h.application.conversation, { async readThread(threadId: string) { return { thread: { id: threadId } }; } });
installWebSettings(h);
installWebSkills(h);
const threadProviders = new Map<string, string>();
const createThread = h.application.createSurfaceThread;
h.application.createSurfaceThread = async (id, provider = "codex") => { const threadId = await createThread(id); threadProviders.set(threadId, provider); return threadId; };
Object.assign(h.application.conversation, {
  listProviders: () => [
    { id: "codex", displayName: "Codex", isDefault: true, capabilities: { steer: true, interrupt: true, rename: true, archive: true, unarchive: true, workspaceChange: true, modelCatalog: true, modelCatalogAuthoritative: true, modelSelection: true, effortSelection: true, skillConfig: true, questions: true, skills: true, compact: true, revert: true, fork: true, policyProfiles: [], inputKinds: ["text", "image", "image_file", "audio", "audio_file", "skill"], imageDetail: true, accountReset: true } },
    { id: "claude", displayName: "Claude", isDefault: false, capabilities: { steer: true, interrupt: true, rename: true, archive: true, unarchive: true, workspaceChange: true, modelCatalog: true, modelCatalogAuthoritative: true, modelSelection: true, effortSelection: true, skillConfig: false, questions: true, skills: false, compact: false, revert: false, fork: true, policyProfiles: [], inputKinds: ["text", "image"], imageDetail: false, accountReset: false } },
    { id: "fixture-text-only", displayName: "Text agent", isDefault: false, capabilities: { steer: true, interrupt: true, rename: true, archive: true, unarchive: true, workspaceChange: true, modelCatalog: true, modelCatalogAuthoritative: true, modelSelection: true, effortSelection: true, skillConfig: false, questions: false, skills: false, compact: false, revert: false, fork: false, policyProfiles: [], inputKinds: ["text"], imageDetail: false, accountReset: false } },
  ],
  getThreadProvider: (threadId: string) => threadProviders.get(threadId) ?? "codex",
  getLoadedThreadName: (threadId: string) => names.get(threadId),
  async readAccount(provider: string) {
    return { provider, account: { plan: provider === "claude" ? "Max" : "Pro", authentication: "subscription", signedIn: true }, availability: "available", source: "provider", checkedAt: Date.now() / 1000, stale: false, ordinaryUsageAllowed: true,
      windows: [{ id: "session", groupId: null, label: "Session allowance", subtitle: "Five-hour window", durationMinutes: 300, usedPercent: provider === "claude" ? 37 : 25, resetsAt: 2000000000, status: "available", observedAt: Date.now() / 1000, stale: false }],
      extraUsage: null, resets: { availableCount: provider === "codex" ? 2 : null, credits: null }, message: null };
  },
  async resetAccount() { return { outcome: "reset" }; },
});
const imageDir = await mkdtemp(join(tmpdir(), "shepherd-ui-fixture-"));
const imagePath = join(imageDir, "generated.png");
await writeFile(imagePath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
// Named local files used by the browser attachment tests.
const viewedImagePath = join(imageDir, "desktop-screenshot.png");
await writeFile(viewedImagePath, await readFile(process.env.UI_TEST_SCREENSHOT ?? imagePath));
const generatedImagePath = join(imageDir, "unicorn.png");
await writeFile(generatedImagePath, await readFile(process.env.UI_TEST_GENERATED_IMAGE ?? imagePath));
const uploadDir = process.env.UI_TEST_UPLOAD_DIR ?? join(tmpdir(), "shepherd-image-input-fixtures");
await mkdir(uploadDir, { recursive: true });
for (const name of ["first.png", "second.png", "only.png", "2.png", "3.png", "4.png", "5.png"]) await writeFile(join(uploadDir, name), await readFile(imagePath));
await writeFile(join(uploadDir, "bad.svg"), "<svg/>");
const histories = new Map<string, HistoryTurn[]>([["stored", [{ id: "past", status: "completed", itemsView: "full", error: null, startedAt: 1, completedAt: 2, durationMs: 1000, items: [
  { id: "question", type: "user_message", content: [{ type: "text", text: "Where did we leave off?" }] },
  { id: "answer", type: "assistant_message", text: "The shared API is ready. Next, we’re building a **private workspace** for conversations, live responses, and approvals.\n\nEverything runs in the same Shepherd host." },
] }]]]);
function previewText(item: HistoryItem | undefined): string {
  const part = item?.type === "user_message" ? item.content[0] : undefined;
  return part?.type === "text" ? part.text : "New conversation";
}
/** Save an item to history and deliver the same record live, as adapters do. */
const complete = (threadId: string, turn: HistoryTurn, item: HistoryItem) => { turn.items.push(item); publish(threadId, "item.completed", { turnId: turn.id, item }); };
const names = new Map<string, string>();
const archivedIds = new Set<string>();
const stored = (): StoredThreadSummary[] => [...histories.entries()].map(([threadId, turns]) => ({ threadId, provider: threadProviders.get(threadId) ?? "codex", canUnarchive: true, name: names.get(threadId) ?? (threadId === "stored" ? "A new home for Shepherd" : null), preview: previewText(turns[0]?.items[0]), archived: archivedIds.has(threadId), cwd: "~", createdAt: 1, updatedAt: 2 }));
h.application.conversation.listStoredThreads = async (request) => ({ threads: stored().filter((thread) => thread.archived === Boolean((request as { archived?: boolean }).archived)), nextCursor: null, backwardsCursor: null });
histories.set("paged", Array.from({ length: 35 }, (_, index): HistoryTurn => ({ id: `paged-${index}`, status: "completed", itemsView: "full", error: null, startedAt: index, completedAt: index + 1, durationMs: 1000, items: [
  { id: `paged-user-${index}`, type: "user_message", content: [{ type: "text", text: `History turn ${index}` }] },
  { id: `paged-agent-${index}`, type: "assistant_message", phase: "final", text: `History response ${index}` },
] })));
names.set("paged", "Paginated history");
histories.set("attachments", [{ id: "toString", status: "completed", itemsView: "full", error: null, startedAt: 1, completedAt: 2, durationMs: null, items: [{ id: "local:attachment", type: "user_message", content: [{ type: "attachment", name: "recording.wav", path: "/tmp/recording.wav" }] }] }]);
names.set("attachments", "Attachment history");
h.application.conversation.listThreadTurns = async (threadId, request) => {
  const turns = [...(histories.get(threadId) ?? [])].reverse();
  const offset = Number(request.cursor?.replace("fixture:", "") ?? 0);
  const end = offset + (request.limit ?? 30);
  return { data: turns.slice(offset, end), nextCursor: end < turns.length ? `fixture:${end}` : null, backwardsCursor: null };
};
let sequence = 0;
Object.assign(h.application, {
  clearSurfaceThread: (id: string) => h.bindings.delete(id),
  async forkSurfaceThread(id: string, source: string) {
    const threadId = `fork-${++sequence}`;
    threadProviders.set(threadId, threadProviders.get(source) ?? "codex");
    histories.set(threadId, structuredClone(histories.get(source) ?? []));
    names.set(threadId, "Fork copy"); h.bindings.set(id, threadId); h.active.set(threadId, null);
    return threadId;
  },
});
Object.assign(h.application.conversation, {
  async setThreadName(threadId: string, { name }: { name: string }) { names.set(threadId, name); return { ok: true }; },
  async archiveThread(threadId: string) { archivedIds.add(threadId); return { ok: true }; },
  async unarchiveThread(threadId: string) { archivedIds.delete(threadId); return { ok: true }; },
});
const timers = new Set<ReturnType<typeof setTimeout>>();
const listeners = new Map<string, Set<(event: BridgeEvent) => void>>();
const watchConversation = {
  getSurfaceThread: (_adapter: string, id: string) => h.bindings.get(id) ?? null,
  async getThreadCwd() { return "/fixture"; },
  getThreadState: h.context.ingress.getThreadState,
  getThreadSurface(threadId: string) {
    const surfaceId = [...h.bindings].find(([, thread]) => thread === threadId)?.[0];
    return surfaceId ? { adapter: "web", surfaceId } : null;
  },
  subscribeToThreadEvents(threadId: string, listener: (event: BridgeEvent) => void) {
    const set = listeners.get(threadId) ?? new Set();
    listeners.set(threadId, set); set.add(listener);
    return () => { set.delete(listener); if (!set.size) listeners.delete(threadId); };
  },
};
const signalDispatcher = new SignalDispatcher(new ConversationSignalExecutor({
  ...watchConversation, submitTurn: (threadId, request) => h.context.ingress.submitTurn(threadId, request),
}));
const threadWatches = new ThreadWatchService({ conversation: watchConversation, dispatcher: signalDispatcher });
const publish = (threadId: string, type: BridgeEvent["type"], payload: unknown) => {
  const id = [...h.bindings].find(([, thread]) => thread === threadId)?.[0];
  if (!id) return;
  const event = { id: `fixture-${++sequence}`, type, threadId, sessionId: "fixture", ts: new Date().toISOString(), payload } as BridgeEvent;
  h.publish(id, event);
  for (const listener of [...listeners.get(threadId) ?? []]) listener(event);
};
function later(ms: number, run: () => void) { const timer = setTimeout(() => { timers.delete(timer); run(); }, ms); timers.add(timer); }
function finish(threadId: string, status: "completed" | "interrupted" = "completed", reportedTurnId?: string | null) {
  const history = histories.get(threadId)!;
  const turn = history.at(-1)!;
  turn.status = status;
  turn.durationMs = 1000;
  h.active.set(threadId, null);
  publish(threadId, "turn.completed", { turnId: reportedTurnId === undefined ? turn.id : reportedTurnId });
}
function finishWatchWorker(threadId: string) {
  const turn = histories.get(threadId)!.at(-1)!;
  complete(threadId, turn, { id: `reply-${turn.id}`, type: "assistant_message", phase: "final", text: "Check complete." });
  finish(threadId);
}
h.context.ingress.submitTurn = async (threadId, request) => {
  const text = request.input.filter((item) => item.type === "text").map((item) => (item as { text: string }).text).join("\n");
  const portable = text.startsWith("portable stream ");
  const repeated = text.startsWith("opaque repeated stream ");
  const turnId = repeated ? text.endsWith("one") ? "constructor" : "__proto__" : `turn-${++sequence}`;
  const itemId = portable ? "answer" : `agent-${sequence}`;
  const content = request.input.map((part) => part.type === "text" ? { type: "text" as const, text: part.text } : part.type === "image" ? { type: "image" as const, url: part.url } : { type: "attachment" as const, name: null, path: null });
  const turn: HistoryTurn = { id: turnId, status: "in_progress", itemsView: "full", error: null, startedAt: Date.now() / 1000, completedAt: null, durationMs: null, items: [{ id: repeated ? "local:native" : portable ? "user" : `user-${sequence}`, type: "user_message", content, ...(request.source ? { source: request.source } : {}) }] };
  histories.set(threadId, [...(histories.get(threadId) ?? []), turn]);
  h.active.set(threadId, turnId); publish(threadId, "turn.started", { turnId });
  if (request.source === "thread_watch" && watchSmokeManagers.has(threadId)) {
    publish(threadId, "item.completed", { turnId, item: turn.items[0] });
    for (const worker of watchSmokeManagers.get(threadId)!.splice(0)) finishWatchWorker(worker);
    finish(threadId);
    return { ok: true, turnId };
  }
  if (managerHandler && text === "Run five watcher checks.") {
    const lateWorkers: string[] = [];
    watchSmokeManagers.set(threadId, lateWorkers);
    for (const name of ["Luna", "README", "Package", "Workspace", "Tests"]) {
      const { threadId: worker } = await managerHandler({ threadId, turnId, callId: crypto.randomUUID(), namespace: "shepherd", tool: "swarm_delegate", arguments: {
        name, assignment: `Watcher smoke check for ${name}.`, requestId: `watch-${name}`, model: "large",
      } }) as { threadId: string };
      if (name === "Workspace" || name === "Tests") lateWorkers.push(worker);
      else finishWatchWorker(worker);
    }
    finish(threadId);
    return { ok: true, turnId };
  }
  if (managerHandler && (text === "Follow up with Luna." || text === "Finish Luna's follow-up.")) {
    const invoke = (tool: string, args: import("../../shared/protocol/dynamic_tools.js").JsonValue) =>
      managerHandler!({ threadId, turnId, callId: crypto.randomUUID(), namespace: "shepherd", tool, arguments: args });
    const { group } = await invoke("swarm_status", {}) as { group: { members: Array<{ name: string; threadId: string }> } };
    const worker = group.members.find(member => member.name === "Luna")!.threadId;
    if (text === "Follow up with Luna.") await invoke("swarm_send", { threadId: worker, message: "Watcher smoke check for Luna's follow-up.", requestId: "watch-Luna-follow-up" });
    else finishWatchWorker(worker);
    finish(threadId);
    return { ok: true, turnId };
  }
  if (request.source === "swarm_assignment" && text.startsWith("Watcher smoke check for ")) {
    if (!text.endsWith("follow-up.") && (request.model !== "large" || histories.get(threadId)?.length !== 1)) {
      throw new Error("Expected the selected model on the fresh worker's first assignment");
    }
    return { ok: true, turnId };
  }
  if (managerHandler && text === "Yes, use that team.") {
    const invoke = (tool: string, args: import("../../shared/protocol/dynamic_tools.js").JsonValue) => managerHandler!({ threadId, turnId, callId: crypto.randomUUID(), namespace: "shepherd", tool, arguments: args });
    await invoke("swarm_status", {});
    await invoke("swarm_rename", { name: "Improve the inbox" });
    for (const [name, assignment] of [["Solu", "Review responsive spacing."], ["Nala", "Review labels and keyboard navigation."], ["Nari", "Review the conversation workflow."]]) await invoke("swarm_delegate", { name, assignment, requestId: `demo-${name}` });
    complete(threadId, turn, { id: itemId, type: "assistant_message", phase: "final", text: "The team is working. I’ll review their findings and verify the final changes." });
    finish(threadId);
    return { ok: true, turnId };
  }
  if (managerHandler && text === "Review the inbox with a small team.") {
    complete(threadId, turn, { id: itemId, type: "assistant_message", phase: "final", text: "I suggest Solu for responsive spacing, Nala for labels and keyboard navigation, and Nari for the conversation workflow. Shall we use that team?" });
    finish(threadId);
    return { ok: true, turnId };
  }
  if (repeated) {
    const first = { id: "first", type: "assistant_message" as const, phase: "final" as const, text: "Repeated prefix" };
    turn.items.push(first);
    publish(threadId, "item.completed", { turnId, item: { id: first.id, type: "assistant_message", text: first.text, ...(first.phase ? { phase: first.phase } : {}) } });
    later(100, () => publish(threadId, "item.delta", { turnId: null, itemId: null, channel: "message", delta: first.text, phase: "final" }));
    later(500, () => publish(threadId, "item.completed", { turnId, item: { id: first.id, type: "assistant_message", text: first.text, ...(first.phase ? { phase: first.phase } : {}) } }));
    later(1500, () => {
      const second = { id: "second", type: "assistant_message" as const, phase: "final" as const, text: "Repeated prefix again" };
      turn.items.push(second);
      publish(threadId, "item.completed", { turnId: null, item: { id: second.id, type: "assistant_message", text: second.text, ...(second.phase ? { phase: second.phase } : {}) } });
      finish(threadId, "completed", null);
    });
    return { ok: true, turnId };
  }
  if (text.includes("live steps")) {
    // Reasoning and command output stream into running steps before their items complete.
    const reasoning = { id: `reasoning-${sequence}`, type: "reasoning" as const, form: "summary" as const, parts: ["Reading the failing test.", "Running it again."] };
    const command = { id: `command-${sequence}`, type: "activity" as const, activity: { kind: "command" as const, command: "bun test", cwd: null } };
    later(50, () => {
      publish(threadId, "item.delta", { turnId, itemId: reasoning.id, channel: "reasoning", delta: "Reading the ", phase: null, part: 0 });
      publish(threadId, "item.delta", { turnId, itemId: reasoning.id, channel: "reasoning", delta: "failing test.", phase: null, part: 0 });
      publish(threadId, "item.delta", { turnId, itemId: reasoning.id, channel: "reasoning", delta: "Running it again.", phase: null, part: 1 });
      publish(threadId, "item.started", { turnId, item: { ...command, status: "started" } });
      publish(threadId, "item.delta", { turnId, itemId: command.id, channel: "output", delta: "streamed output line\n", phase: null });
    });
    later(2500, () => {
      if (h.active.get(threadId) !== turnId) return;
      complete(threadId, turn, reasoning);
      complete(threadId, turn, { ...command, status: "completed" });
      complete(threadId, turn, { id: `final-${sequence}`, type: "assistant_message", phase: "final", text: "Live steps finished." });
      finish(threadId, "completed", turnId);
    });
    return { ok: true, turnId };
  }
  const progress = { id: portable ? "progress" : `progress-${sequence}`, type: "assistant_message" as const, phase: "interim" as const, text: "I’ll check the project first." };
  turn.items.push(progress);
  publish(threadId, "item.completed", { turnId, item: { id: progress.id, type: "assistant_message", text: progress.text, ...(progress.phase ? { phase: progress.phase } : {}) } });
  if (text.includes("provider question")) {
    const userInput = { threadId, turnId, itemId: `question-${sequence}`, isBlocking: true, questions: [{
      id: "provider", header: "Provider", multiSelect: text.includes("multi select"), question: "How should users select the agent provider?", isOther: true, isSecret: false,
      options: [
        { label: "Select per conversation (Recommended)", description: "Keep Codex as the default and choose Claude when creating a conversation." },
        { label: "Set one provider for the entire server", description: "All conversations use the same provider." },
      ],
    }] };
    const approval = { approvalId: `question-${sequence}`, kind: "question",
      choices: [{ value: crypto.randomUUID(), label: "Submit answers", intent: "answer" }, { value: crypto.randomUUID(), label: "Skip questions", intent: "cancel" }], userInput };
    const record = h.approvals.create(approval, { threadId, sessionId: "fixture" });
    publish(threadId, "approval.requested", record);
    return { ok: true, turnId };
  }
  const markdownResponse = "## Streaming Markdown\n\n**Formatted while writing.**\n\n```ts\nconst answer = 42;\n```";
  const mermaidResponse = "```mermaid\nflowchart LR\n A[Start] --> B[Ship]\n```";
  const response = portable ? `Portable answer: ${text}` : text.includes("mermaid streaming") ? mermaidResponse : text.includes("markdown streaming") ? markdownResponse : text.includes("generate unicorn") ? "Your unicorn is ready." : text.includes("answer screenshot")
    ? `Here is the desktop view:\n\n![Desktop view](${viewedImagePath})\n\n[Open the original screenshot](${viewedImagePath})`
    : "Let’s make it happen.\n\nI’ll keep the UI connected to the same shared core, with a clear path back to your conversation if the connection drops.\n\n```ts\nconst surface = \"web\";\n```";
  later(120, () => {
    if (h.active.get(threadId) !== turnId) return;
    if (text.includes("generate unicorn")) {
      const image = { itemId: `generated-${sequence}`, turnId, path: generatedImagePath, prompt: "A white unicorn in an enchanted meadow" };
      const item = { id: image.itemId, type: "image" as const, image: { ...image, kind: "generated" as const } };
      turn.items.push(item);
      publish(threadId, "item.completed", { turnId, item });
    } else publish(threadId, "item.delta", { turnId: portable ? null : turnId, itemId: portable ? null : itemId, channel: "message", delta: portable ? response : text.includes("mermaid streaming") ? mermaidResponse.slice(0, mermaidResponse.indexOf("Ship")) : text.includes("markdown streaming") ? markdownResponse.slice(0, markdownResponse.indexOf("42")) : "Let’s make it happen.", phase: "final" });
  });
  if (text.includes("markdown streaming")) later(350, () => {
    if (h.active.get(threadId) === turnId) publish(threadId, "item.delta", { turnId, itemId, channel: "message", delta: "42;\n", phase: "final" });
  });
  if (text.includes("mermaid streaming")) later(350, () => {
    if (h.active.get(threadId) === turnId) publish(threadId, "item.delta", { turnId, itemId, channel: "message", delta: "Ship]\n", phase: "final" });
  });
  later(portable ? 1500 : 650, () => {
    if (!h.active.get(threadId)) return;
    turn.items.push({ id: itemId, type: "assistant_message", phase: "final", text: response });
    if (portable) publish(threadId, "item.completed", { turnId: null, item: { id: progress.id, type: "assistant_message", text: progress.text } });
    publish(threadId, "item.completed", { turnId: portable ? null : turnId, item: { id: itemId, type: "assistant_message", text: response, ...(portable ? {} : { phase: "final" as const }) } });
    if (text.includes("view screenshot") || text.includes("answer screenshot")) {
      const image = { id: `view-${sequence}`, path: viewedImagePath };
      publish(threadId, "item.started", { turnId, item: { id: image.id, type: "activity", status: "started", activity: { kind: "image", action: "view", path: image.path, prompt: null } } });
      complete(threadId, turn, { id: image.id, type: "image", image: { itemId: image.id, turnId, path: image.path, kind: "viewed" } });
    }
    if (text.includes("parity")) {
      const tool = { id: `tool-${sequence}`, command: "bun test" };
      complete(threadId, turn, { id: tool.id, type: "activity", status: "failed", activity: { kind: "command", command: tool.command, cwd: null, result: { output: "1 pass\n1 fail: parser drops empty lines", exitCode: 1 } } });
      const image = { id: `image-${sequence}`, prompt: "Fixture image" };
      complete(threadId, turn, { id: image.id, type: "image", image: { itemId: image.id, turnId, path: imagePath, prompt: image.prompt, kind: "generated" } });
      complete(threadId, turn, { id: `final-${sequence}`, type: "assistant_message", phase: "final", text: "Second final answer part." });
    }
    if (text.includes("background wake")) {
      // After this turn ends, the agent's background work wakes the conversation on its own.
      later(500, () => {
        const wakeId = `wake-${sequence}`;
        const wake: HistoryTurn = { id: wakeId, trigger: "background", status: "in_progress", itemsView: "full", error: null, startedAt: Date.now() / 1000, completedAt: null, durationMs: null, items: [] };
        histories.get(threadId)!.push(wake);
        h.active.set(threadId, wakeId);
        publish(threadId, "turn.started", { turnId: wakeId, trigger: "background" });
        complete(threadId, wake, { id: `wake-answer-${sequence}`, type: "assistant_message", phase: "final", text: "Background result ready." });
        finish(threadId, "completed", wakeId);
      });
    }
    if (text.includes("subagent")) {
      // A background subagent reports inside its delegation, including after the turn ends.
      const parentItemId = `agent-${sequence}`;
      complete(threadId, turn, { id: parentItemId, type: "activity", status: "completed", activity: { kind: "delegation", description: "Survey the repo" } });
      complete(threadId, turn, { id: `sub-text-${sequence}`, type: "assistant_message", phase: "interim", text: "Subagent is looking around.", parentItemId });
      complete(threadId, turn, { id: `sub-tool-${sequence}`, type: "activity", status: "completed", activity: { kind: "command", command: "ls subagent", cwd: null }, parentItemId });
      later(400, () => complete(threadId, turn, { id: `sub-late-${sequence}`, type: "assistant_message", phase: "interim", text: "Subagent finished late.", parentItemId }));
    }
    if (text.includes("approval")) {
      const approval = { approvalId: `approval-${sequence}`, kind: "permission", activity: { kind: "command", command: "bun test", cwd: "~/project" }, reason: "Shepherd wants to run the project’s test suite.", choices: [{ value: crypto.randomUUID(), label: "Allow once", intent: "allow" }, { value: crypto.randomUUID(), label: "Decline", intent: "deny" }] } as const;
      const record = h.approvals.create(approval, { threadId, sessionId: "fixture" });
      publish(threadId, "approval.requested", record);
    } else finish(threadId, "completed", portable ? null : turnId);
  });
  return { ok: true, turnId };
};
Object.assign(h.application.conversation, {
  async revertThread(threadId: string, { beforeTurnId }: { beforeTurnId: string }) {
    const turns = histories.get(threadId) ?? [];
    const index = turns.findIndex((turn) => turn.id === beforeTurnId);
    if (index < 0) throw new Error("Unknown revert turn.");
    histories.set(threadId, turns.slice(0, index));
    publish(threadId, "thread.reverted", {});
    return { thread: { id: threadId, turns: [] }, turnsBackwardsCursor: null, itemsBackwardsCursor: null };
  },
  async compactThread(threadId: string) {
    const turnId = `compact-${++sequence}`;
    const itemId = `compaction-${sequence}`;
    const compaction = { id: itemId, type: "activity" as const, status: "started" as "started" | "completed", activity: { kind: "other" as const, title: "Compacting context", detail: null } };
    const turn: HistoryTurn = { id: turnId, status: "in_progress", itemsView: "full", error: null, startedAt: Date.now() / 1000, completedAt: null, durationMs: null, items: [compaction] };
    histories.set(threadId, [...(histories.get(threadId) ?? []), turn]);
    h.active.set(threadId, turnId);
    publish(threadId, "turn.started", { turnId });
    publish(threadId, "item.started", { turnId, item: { ...compaction } });
    later(1000, () => {
      compaction.status = "completed";
      publish(threadId, "item.completed", { turnId, item: compaction });
      finish(threadId);
    });
    return { ok: true };
  },
});
h.application.conversation.interruptTurn = async (threadId) => {
  for (const approval of h.approvals.expireUserInput(threadId)) publish(threadId, "approval.expired", { approvalId: approval.approvalId });
  finish(threadId, "interrupted");
};
h.context.approvals.applyApprovalDecision = async (threadId, id, decision) => {
  const request = h.approvals.listByThread(threadId).find(a => a.approvalId === id);
  h.approvals.markDecided(threadId, id, decision); h.approvals.markApplied(threadId, id);
  if (request?.userInput) {
    const turn = histories.get(threadId)!.at(-1)!;
    const text = request.choices.find(choice => choice.value === decision.decision)?.intent === "cancel" ? "Questions skipped. No provider choice was submitted." : `Thanks. I’ll use your answer: **${decision.answers?.provider?.[0]}**.`;
    const message = { id: `answer-${++sequence}`, type: "assistant_message" as const, phase: "final" as const, text };
    turn.items.push(message);
    publish(threadId, "item.completed", { turnId: turn.id, item: { id: message.id, type: "assistant_message", text, phase: "final" } });
  }
  publish(threadId, "approval.applied", { approvalId: id }); finish(threadId);
};
let fixtureCheckout = "fixture-initial";
let fixtureRunning = fixtureCheckout;
let fixtureDeploying = false;
function restartFixture() {
  h.context.isQuiescing = () => true;
  later(1500, () => { void (async () => {
    await adapter.stop(); fixtureRunning = fixtureCheckout;
    h.context.isQuiescing = () => false;
    adapter = makeAdapter();
    await adapter.start();
  })(); });
}
h.application.runtimeLifecycle = {
  async runningCommit() { return fixtureRunning; },
  async deploymentStatus() { return { deployedCommit: fixtureCheckout, matchingRemoteRefs: ["origin/main"], deploymentInProgress: fixtureDeploying }; },
  async restart({ announce }) {
    await announce({ action: "restart" }); restartFixture();
    return { type: "restart-requested", action: "restart" };
  },
  async deploy({ announce, onDeploymentStarted, target = { kind: "main" } }) {
    fixtureDeploying = true; await onDeploymentStarted?.();
    await new Promise((resolve) => setTimeout(resolve, 2500)); fixtureDeploying = false;
    if (target.kind === "branch" && target.branch === "fail-validation") return { type: "deployment-failed", message: "Validation failed: fixture test failed; restored fixture-initial. Shepherd remains online." };
    const deployment = { previousCommit: fixtureCheckout, deployedCommit: "fixture-updated", target, changed: true };
    fixtureCheckout = deployment.deployedCommit;
    await announce({ action: "deploy", deployment }); restartFixture();
    return { type: "restart-requested", action: "deploy", deployment };
  },
};
let adapter = makeAdapter();
await adapter.start();
console.log(adapter.url());
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, async () => {
  for (const timer of timers) clearTimeout(timer);
  threadWatches.dispose(); signalDispatcher.dispose();
  await adapter.stop(); h.api.dispose(); if (swarmDirectory) await rm(swarmDirectory, { recursive: true, force: true }); await rm(imageDir, { recursive: true, force: true }); await rm(uploadDir, { recursive: true, force: true }); process.exit(0);
});
