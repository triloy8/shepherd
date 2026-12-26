import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationService } from "../server/core/conversation/conversation_service.js";
import { AntigravityAccount, mapAntigravityUsage } from "../server/providers/antigravity/account.js";
import { parseAntigravityModels } from "../server/providers/antigravity/models.js";
import { AntigravityProvider } from "../server/providers/antigravity/provider.js";
import { antigravityConfig, profileContents, profileFile } from "../server/providers/antigravity/config.js";
import { ProviderUnavailableError } from "../server/ports/provider_session.js";
import { assembleProviderServices } from "../server/runtime/provider_registration.js";
import { POLICY_PRESETS } from "../shared/protocol/execution_policy.js";
import type { BridgeEvent, BridgeEventType } from "../shared/protocol/events.js";

test("Antigravity uses the normal provider boundary for approvals, streaming, model settings and restart history", async () => {
  const root = mkdtempSync(join(tmpdir(), "shepherd-antigravity-"));
  const home = join(root, "home"), workspace = join(root, "workspace"), executable = join(root, "agy");
  mkdirSync(workspace);
  const fixture = join(import.meta.dir, "fixtures", "antigravity_acp.ts");
  writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o700 });
  const config = { ...antigravityConfig({ AGY_EXECUTABLE: executable, DISCORD_BOT_TOKEN: "test-token" }), home };
  function service(policy: typeof POLICY_PRESETS.bypass | null = null) {
    const provider = new AntigravityProvider(join(root, "history"), config);
    return new ConversationService({
      providers: assembleProviderServices([{ id: "antigravity", displayName: "Antigravity", provider, capabilities: provider.capabilities,
        hasStoredThreads: () => true, ownsStoredThread: id => provider.ownsStoredThread(id) }], join(root, "bindings"), "antigravity"),
      threadDefaults: { policy },
    });
  }
  let app = service();
  try {
    // Provider-scoped model discovery works before any conversation exists.
    const preCatalog = await app.listModels({ provider: "antigravity" });
    expect(preCatalog.data.map(model => model.id)).toEqual(["example-model", "gemini-4-neon"]);
    expect(preCatalog.data.find(model => model.isDefault)?.id).toBe("gemini-4-neon");
    expect(preCatalog.data.find(model => model.id === "gemini-4-neon")?.supportedEfforts?.map(e => e.value)).toEqual(["medium", "high"]);

    await expect(app.createThread({ cwd: workspace, policy: POLICY_PRESETS.read_only })).rejects.toThrow();
    const { threadId } = await app.createThread({ cwd: workspace, instructions: "manager guidance" });
    expect(threadId).toStartWith("shepherd-thread:");
    const catalog = await app.listModels({ threadId });
    expect(catalog.data.map(model => model.id)).toEqual(["example-model", "gemini-4-neon"]);
    expect(catalog.data.find(model => model.isDefault)?.id).toBe("gemini-4-neon");
    expect(app.getThreadModel(threadId).currentModel).toBe("gemini-4-neon");
    expect((await app.getThreadEffort(threadId)).currentEffort).toBe("medium");
    expect(await Bun.file(join(home, profileFile)).text()).toBe(profileContents);
    const events: BridgeEvent[] = [];
    let listener: (() => void) | undefined;
    const watch = () => app.subscribeToThreadEvents(threadId, event => {
      events.push(event);
      listener?.();
    }, { replay: false });
    let unsubscribe = watch();
    const until = async <K extends BridgeEventType>(type: K) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await new Promise<Extract<BridgeEvent, { type: K }>>((resolve, reject) => {
          const find = () => {
            const index = events.findIndex(event => event.type === type);
            if (index >= 0) resolve(events.splice(index, 1)[0] as Extract<BridgeEvent, { type: K }>);
          };
          timer = setTimeout(() => reject(new Error(`Missing ${type}`)), 4000);
          listener = find;
          find();
        });
      } finally { clearTimeout(timer); listener = undefined; }
    };
    await expect(app.submitTurn(threadId, { input: [{ type: "text", text: "/swarm" }] })).rejects.toThrow("slash commands");
    const { turnId } = await app.submitTurn(threadId, { effort: "high", input: [{ type: "text", text: "run a probe" }] });
    const first = await until("approval.requested");
    expect((await app.readThread(threadId, false)).thread.name).toBe("Original ACP title");
    await app.setThreadName(threadId, { name: "Saved probe" });
    const allow = first.payload.choices.find(choice => choice.intent === "allow")!;
    expect(allow.value).not.toBe("yes");
    await app.applyApprovalDecision(threadId, first.payload.approvalId, { decision: allow.value });
    expect((await until("turn.completed")).payload.turnId).toBe(turnId);
    expect(app.getThreadModel(threadId).currentModel).toBe("gemini-4-neon");
    expect((await app.getThreadEffort(threadId)).currentEffort).toBe("high");
    expect((await app.readThreadTokenUsage(threadId)).tokenUsage).toEqual({
      last: { inputTokens: 1450, cacheReadInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 50, reasoningOutputTokens: 10, totalTokens: 1500 },
      total: { inputTokens: 1450, cacheReadInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 50, reasoningOutputTokens: 10, totalTokens: 1500 },
      contextWindow: 1048576,
    });
    const completed = (await app.listThreadTurns(threadId, {})).data[0]!;
    expect(completed.items.map(item => item.type)).toEqual(["user_message", "assistant_message", "activity", "assistant_message"]);
    expect(completed.items.at(-1)).toMatchObject({ text: "done", phase: "final" });

    await app.submitTurn(threadId, { effort: "medium", input: [{ type: "text", text: "cancel a probe" }] });
    await until("approval.requested");
    await expect(app.steerTurn(threadId, { input: [{ type: "text", text: "steer input" }] })).rejects.toThrow("pending tool approval");
    await app.interruptTurn(threadId);
    expect((await until("turn.completed")).payload.interrupted).toBe(true);
    expect(app.listApprovals(threadId).map(approval => approval.status)).toContain("expired");
    unsubscribe();
    app.stopAll();

    app = service();
    const page = await app.listStoredThreads({ cwd: workspace, searchTerm: "run a probe" });
    expect(page.threads.map(thread => thread.threadId)).toEqual([threadId]);
    expect(page.threads[0]?.name).toBe("Saved probe");
    await app.resumeThread(threadId, { cwd: workspace, instructions: "resumed guidance" });
    expect(app.getLoadedThreadName(threadId)).toBe("Saved probe");
    // Resuming restores saved model and effort even when ACP resets to its native defaults on reconnect.
    expect(app.getThreadModel(threadId).currentModel).toBe("gemini-4-neon");
    expect((await app.getThreadEffort(threadId)).currentEffort).toBe("medium");
    expect((await app.readThreadTokenUsage(threadId)).tokenUsage?.contextWindow).toBe(1048576);
    expect((await app.readThreadTokenUsage(threadId)).tokenUsage?.last?.totalTokens).toBe(1500);
    const saved = await app.listThreadTurns(threadId, {});
    expect(saved.data[0]?.status).toBe("interrupted");
    expect(saved.data[1]).toEqual(completed);
    expect((await app.listThreadItems(threadId, { turnId: turnId! })).data.map(row => row.item)).toEqual(completed.items);

    unsubscribe = watch();
    await app.submitTurn(threadId, { input: [{ type: "text", text: "exit process" }] });
    expect((await until("turn.failed")).payload.message).toMatch(/ACP (process exited|input closed)/);
    await app.submitTurn(threadId, { input: [{ type: "text", text: "run a probe again" }] });
    const last = await until("approval.requested");
    expect((await app.readThread(threadId, false)).thread.name).toBe("Saved probe");
    await app.applyApprovalDecision(threadId, last.payload.approvalId, { decision: last.payload.choices.find(choice => choice.intent === "deny")!.value });
    expect((await until("turn.completed")).payload.interrupted).toBeUndefined();
    const steered = await app.submitTurn(threadId, { input: [{ type: "text", text: "initial stream" }] });
    await app.steerTurn(threadId, { input: [{ type: "text", text: "steer input" }], turnId: steered.turnId! });
    expect((await until("turn.completed")).payload.turnId).toBe(steered.turnId);
    expect((await app.listThreadTurns(threadId, {})).data[0]?.items.at(-1)).toMatchObject({ text: "steering received", phase: "final" });
    unsubscribe();
    app.stopAll();

    // Bypass policy passes --dangerously-skip-permissions so tool calls run without approval prompts.
    app = service(POLICY_PRESETS.bypass);
    const bypass = await app.createThread({ cwd: workspace, instructions: "manager guidance" });
    const bypassDone = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Missing bypass turn.completed")), 4000);
      const stop = app.subscribeToThreadEvents(bypass.threadId, event => {
        if (event.type === "approval.requested") { clearTimeout(timer); stop(); reject(new Error("Unexpected approval under bypass policy")); }
        if (event.type === "turn.completed") { clearTimeout(timer); stop(); resolve(); }
      }, { replay: false });
    });
    await app.submitTurn(bypass.threadId, { input: [{ type: "text", text: "run a probe" }] });
    await bypassDone;
    expect((await app.listThreadTurns(bypass.threadId, {})).data[0]?.items.at(-1)).toMatchObject({ text: "done", phase: "final" });
    // Multi-step turn keeps usage_update.used as context fill while total records the full turn sum.
    const bypassUsage = (await app.readThreadTokenUsage(bypass.threadId)).tokenUsage;
    expect(bypassUsage?.last?.totalTokens).toBe(2148);
    expect(bypassUsage?.total?.totalTokens).toBe(4500);
    expect(bypassUsage?.contextWindow).toBe(1048576);
  } finally { app.stopAll(); rmSync(root, { force: true, recursive: true }); }
}, 18_000);

test("Antigravity supports AGY_MODEL/AGY_EFFORT overrides, MCP tools, inline images, profile conflict and auth errors", async () => {
  const root = mkdtempSync(join(tmpdir(), "shepherd-antigravity-extra-"));
  const home = join(root, "home"), workspace = join(root, "workspace"), executable = join(root, "agy");
  mkdirSync(workspace);
  mkdirSync(join(home, ".agents", "skills", "message-board"), { recursive: true });
  writeFileSync(join(home, ".agents", "skills", "message-board", "SKILL.md"), "---\nname: message-board\ndescription: Shared board API\n---\n");
  mkdirSync(join(home, ".gemini", "config", "rules"), { recursive: true });
  writeFileSync(join(home, ".gemini", "config", "rules", "git.md"), "---\ntrigger: always_on\n---\nKeep agent attribution out of commits.\n");
  const fixture = join(import.meta.dir, "fixtures", "antigravity_acp.ts");
  writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "${fixture}" "$@"\n`, { mode: 0o700 });
  const config = { ...antigravityConfig({ AGY_EXECUTABLE: executable, AGY_MODEL: "example-model", AGY_EFFORT: "high" }), home };
  const provider = new AntigravityProvider(join(root, "history"), config);
  const app = new ConversationService({
    providers: assembleProviderServices([{ id: "antigravity", displayName: "Antigravity", provider, capabilities: provider.capabilities,
      hasStoredThreads: () => true, ownsStoredThread: id => provider.ownsStoredThread(id) }], join(root, "bindings"), "antigravity"),
    threadDefaults: { policy: POLICY_PRESETS.bypass },
  });
  app.registerDynamicTool({
    namespace: "shepherd", namespaceDescription: "test", name: "ping", description: "ping",
    inputSchema: { type: "object", properties: { value: { type: "string" } } },
    execute: async ({ arguments: args }) => ({ success: true, contentItems: [{ type: "text", text: `pong:${(args as { value: string }).value}` }] }),
  });
  try {
    // Auth failure maps to ProviderUnavailableError.
    await expect(app.createThread({ cwd: workspace, instructions: "require auth" })).rejects.toBeInstanceOf(ProviderUnavailableError);

    // Env overrides select example-model + high effort and expose MCP tools over loopback.
    const { threadId } = await app.createThread({ cwd: workspace, instructions: "manager guidance" });
    expect(app.getThreadModel(threadId).currentModel).toBe("example-model");
    expect((await app.getThreadEffort(threadId)).currentEffort).toBe("high");

    const waitDone = () => new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Missing turn.completed")), 4000);
      const stop = app.subscribeToThreadEvents(threadId, event => {
        if (event.type === "turn.completed") { clearTimeout(timer); stop(); resolve(); }
      }, { replay: false });
    });

    const mcpDone = waitDone();
    await app.submitTurn(threadId, { input: [{ type: "text", text: "call shepherd tool" }] });
    await mcpDone;
    expect((await app.listThreadTurns(threadId, {})).data[0]?.items.at(-1)).toMatchObject({ text: "pong:ok", phase: "final" });

    // Inline data URL image is accepted; non-data URL is rejected.
    await expect(app.submitTurn(threadId, { input: [{ type: "image", url: "https://example.com/a.png" }] })).rejects.toThrow("inline image");
    const imgDone = waitDone();
    await app.submitTurn(threadId, { input: [{ type: "image", url: "data:image/png;base64,iVBORw0KGgo=" }] });
    await imgDone;
    expect((await app.listThreadTurns(threadId, {})).data[0]?.items.at(-1)).toMatchObject({ text: "image:image/png", phase: "final" });

    // Assistant message followed by reasoning (e.g. background task wakeup) stays final, not buried in interim.
    const wakeDone = waitDone();
    await app.submitTurn(threadId, { input: [{ type: "text", text: "background wakeup" }] });
    await wakeDone;
    const wakeReplies = (await app.listThreadTurns(threadId, {})).data[0]!.items
      .filter((item): item is Extract<typeof item, { type: "assistant_message" }> => item.type === "assistant_message");
    expect(wakeReplies.map(item => ({ text: item.text, phase: item.phase }))).toEqual([
      { text: "progress update", phase: "final" },
      { text: "all checks passed", phase: "final" },
    ]);

    // Workspace shadowing the Shepherd profile is refused.
    const shadowed = join(root, "shadowed");
    mkdirSync(join(shadowed, ".agents", "agents"), { recursive: true });
    writeFileSync(join(shadowed, ".agents", "agents", "shepherd.md"), "shadow");
    await expect(app.createThread({ cwd: shadowed, instructions: "manager guidance" })).rejects.toThrow("conflicting Shepherd Antigravity agent");

    // Read-only skill discovery from ACP available_commands_update.
    const skills = await app.listSkills(threadId, {});
    expect(skills.skills.map(s => ({ name: s.name, description: s.description, enabled: s.enabled }))).toEqual([
      { name: "github", description: "GitHub task execution.", enabled: true },
      { name: "research", description: "Run experiments.", enabled: true },
    ]);

    // Rename, archive/unarchive, and fork parity.
    await app.setThreadName(threadId, { name: "Renamed Antigravity chat" });
    expect((await app.readThread(threadId, false)).thread.name).toBe("Renamed Antigravity chat");

    await app.archiveThread(threadId);
    expect((await app.listStoredThreads({ cwd: workspace, archived: false })).threads.map(t => t.threadId)).not.toContain(threadId);
    expect((await app.listStoredThreads({ cwd: workspace, archived: true })).threads.map(t => t.threadId)).toContain(threadId);

    await app.unarchiveThread(threadId);
    expect((await app.listStoredThreads({ cwd: workspace, archived: false })).threads.map(t => t.threadId)).toContain(threadId);

    const forked = await app.forkThread(threadId, { cwd: workspace, instructions: "forked guidance" });
    expect(forked.threadId).not.toBe(threadId);
    expect(app.getThreadModel(forked.threadId).currentModel).toBe("example-model");
    expect((await app.getThreadEffort(forked.threadId)).currentEffort).toBe("high");
    expect((await app.listThreadTurns(forked.threadId, {})).data.length).toBeGreaterThan(0);
  } finally { app.stopAll(); rmSync(root, { force: true, recursive: true }); }
}, 18_000);

test("Antigravity account usage maps quota windows, filters epoch resets, caches and degrades to stale on error", async () => {
  const sample = {
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              { id: "gemini-weekly", name: "Weekly Limit Remaining", window: "weekly", remaining_fraction: 0.96637, reset_time: "2026-12-12T09:28:35Z" },
              { id: "gemini-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 0.86918, reset_time: "2026-12-05T14:28:35Z" },
            ],
          },
          {
            name: "Claude and GPT models",
            buckets: [
              { id: "3p-5h", name: "Five Hour Limit Remaining", window: "5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z" },
            ],
          },
        ],
      },
    },
  };
  const mapped = mapAntigravityUsage(sample, "Google AI Pro", 1_700_000_000);
  expect(mapped.availability).toBe("available");
  expect(mapped.account.plan).toBe("Google AI Pro");
  expect(mapped.ordinaryUsageAllowed).toBe(true);
  expect(mapped.windows.map(w => ({ id: w.id, subtitle: w.subtitle, usedPercent: w.usedPercent, resetsAt: w.resetsAt }))).toEqual([
    { id: "gemini-5h", subtitle: "5-hour window", usedPercent: 13.1, resetsAt: Date.parse("2026-12-05T14:28:35Z") / 1000 },
    { id: "gemini-weekly", subtitle: "Weekly window", usedPercent: 3.4, resetsAt: Date.parse("2026-12-12T09:28:35Z") / 1000 },
    { id: "3p-5h", subtitle: "5-hour window", usedPercent: 0, resetsAt: null },
  ]);

  let calls = 0;
  let failNext = false;
  const account = new AntigravityAccount(antigravityConfig({ AGY_EXECUTABLE: "/bin/true" }), async () => {
    calls++;
    if (failNext) throw new Error("network down");
    return sample;
  });
  account.observePlan("Google AI Pro");
  const first = await account.read();
  const cached = await account.read();
  expect(calls).toBe(1);
  expect(cached.account.plan).toBe("Google AI Pro");
  expect(first.windows).toHaveLength(3);

  failNext = true;
  const stale = await account.read(true);
  expect(calls).toBe(2);
  expect(stale.stale).toBe(true);
  expect(stale.windows.every(w => w.stale)).toBe(true);
  account.stop();
});

test("parseAntigravityModels groups effort variants, sorts levels, and preserves effort-less models", () => {
  const models = parseAntigravityModels([
    "gemini-4-neon-high             Gemini 4 Neon (High)",
    "gemini-4-neon-xhigh            Gemini 4 Neon (XHigh)",
    "gemini-4-neon-medium           Gemini 4 Neon (Medium)",
    "gemini-4-neon-low              Gemini 4 Neon (Low)",
    "gemini-pro-orchestrator-neon   Orchestrator (Neon)",
    "claude-opus-5-5-high           Claude Opus 5.5 (High)",
    "claude-opus-5-5-low            Claude Opus 5.5 (Low)",
  ].join("\n"), { model: "gemini-4-neon", effort: "medium" });
  expect(models.map(m => ({
    id: m.id, displayName: m.displayName, isDefault: m.isDefault,
    efforts: m.supportedEfforts?.map(e => e.value) ?? null, defaultEffort: m.defaultEffort,
  }))).toEqual([
    { id: "gemini-4-neon", displayName: "Gemini 4 Neon", isDefault: true, efforts: ["low", "medium", "high", "xhigh"], defaultEffort: "medium" },
    { id: "gemini-pro-orchestrator-neon", displayName: "Orchestrator (Neon)", isDefault: false, efforts: null, defaultEffort: null },
    { id: "claude-opus-5-5", displayName: "Claude Opus 5.5", isDefault: false, efforts: ["low", "high"], defaultEffort: "low" },
  ]);
});
