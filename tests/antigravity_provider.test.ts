import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConversationService } from "../server/core/conversation/conversation_service.js";
import { AntigravityProvider } from "../server/providers/antigravity/provider.js";
import { antigravityConfig, profileContents, profileFile } from "../server/providers/antigravity/config.js";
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
    await expect(app.createThread({ cwd: workspace, policy: POLICY_PRESETS.read_only })).rejects.toThrow();
    const { threadId } = await app.createThread({ cwd: workspace, instructions: "manager guidance" });
    expect(threadId).toStartWith("shepherd-thread:");
    expect((await app.listModels({ threadId })).data[0]?.id).toBe("example-model");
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
    const allow = first.payload.choices.find(choice => choice.intent === "allow")!;
    expect(allow.value).not.toBe("yes");
    await app.applyApprovalDecision(threadId, first.payload.approvalId, { decision: allow.value });
    expect((await until("turn.completed")).payload.turnId).toBe(turnId);
    expect(app.getThreadModel(threadId).currentModel).toBe("example-model");
    expect((await app.getThreadEffort(threadId)).currentEffort).toBe("high");
    const completed = (await app.listThreadTurns(threadId, {})).data[0]!;
    expect(completed.items.map(item => item.type)).toEqual(["user_message", "assistant_message", "activity", "assistant_message"]);
    expect(completed.items.at(-1)).toMatchObject({ text: "done", phase: "final" });

    await app.submitTurn(threadId, { input: [{ type: "text", text: "cancel a probe" }] });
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
    await app.resumeThread(threadId, { cwd: workspace, instructions: "resumed guidance" });
    const saved = await app.listThreadTurns(threadId, {});
    expect(saved.data[0]?.status).toBe("interrupted");
    expect(saved.data[1]).toEqual(completed);
    expect((await app.listThreadItems(threadId, { turnId: turnId! })).data.map(row => row.item)).toEqual(completed.items);

    unsubscribe = watch();
    await app.submitTurn(threadId, { input: [{ type: "text", text: "exit process" }] });
    expect((await until("turn.failed")).payload.message).toMatch(/ACP (process exited|input closed)/);
    await app.submitTurn(threadId, { input: [{ type: "text", text: "run a probe again" }] });
    const last = await until("approval.requested");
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
  } finally { app.stopAll(); rmSync(root, { force: true, recursive: true }); }
}, 18_000);
