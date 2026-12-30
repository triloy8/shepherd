import { model } from "./helpers/portable_provider.js";
import { describe, expect, test } from "bun:test";

import { executeControlAction, type ControlActionsContext } from "../server/core/surface/control_actions_service.js";

function makeContext(overrides?: {
  activeThreadId?: string | null;
  listModels?: ControlActionsContext["conversation"]["listModels"];
  listSkills?: ControlActionsContext["conversation"]["listSkills"];
}) {
  const modelWrites: Array<{ threadId: string; model: string }> = [];
  const skillWrites: Array<{ threadId: string; path: string; enabled: boolean }> = [];
  const threadNameWrites: Array<{ threadId: string; name: string }> = [];
  const archivedThreads: string[] = [];
  const revertedThreads: Array<{ threadId: string; beforeTurnId: string }> = [];
  const compactedThreads: string[] = [];
  const interruptedThreads: string[] = [];
  const clearedChannels: string[] = [];
  function unexpected(): never {
    throw new Error("Unexpected control action dependency");
  }

  const context: ControlActionsContext = {
    conversation: {
      getThreadState: () => ({ capabilities: { modelCatalog: true, modelCatalogAuthoritative: true, modelSelection: true, skills: true, skillConfig: true } }) as never,
      async getThreadEffort(threadId) {
        return { threadId, model: "model", currentEffort: "medium", pendingEffort: null, inputModalities: ["text", "image"] as const, defaultEffort: "medium", supportedEfforts: [] };
      },
      async setThreadEffort(threadId, effort) {
        return { threadId, model: "model", currentEffort: "medium", pendingEffort: typeof effort === "string" ? effort : null, inputModalities: ["text", "image"] as const, defaultEffort: "medium", supportedEfforts: [] };
      },
      listSkills: overrides?.listSkills ?? unexpected,
      async writeSkillConfig(threadId, request) {
        skillWrites.push({ threadId, path: request.path, enabled: request.enabled });
        return { enabled: request.enabled };
      },
      listModels: overrides?.listModels ?? unexpected,
      getThreadProvider: () => "fixture",
      listProviders: unexpected,
      readAccount: unexpected,
      resetAccount: unexpected,
      readThreadTokenUsage: unexpected,
      getThreadModel: unexpected,
      setThreadModel(threadId, model) {
        modelWrites.push({ threadId, model });
        return {
          threadId,
          currentModel: "o4-mini",
          provider: "fixture",
          pendingModel: model,
        };
      },
      async setThreadName(threadId, request) {
        threadNameWrites.push({ threadId, name: request.name });
        return { ok: true };
      },
      readThread: unexpected,
      async archiveThread(threadId) {
        archivedThreads.push(threadId);
        return { ok: true };
      },
      unarchiveThread: unexpected,
      async revertThread(threadId, request) {
        revertedThreads.push({ threadId, beforeTurnId: request.beforeTurnId });
        return { thread: { id: threadId }, turnsBackwardsCursor: null, itemsBackwardsCursor: null };
      },
      async compactThread(threadId) {
        compactedThreads.push(threadId);
        return { ok: true };
      },
      async interruptTurn(threadId) {
        interruptedThreads.push(threadId);
      },
    },
    getSurfaceThreadId() {
      return overrides?.activeThreadId === undefined ? "thread-1" : overrides.activeThreadId;
    },
    getSurfaceProject: unexpected,
    setSurfaceProject: unexpected,
    clearSurfaceThread(surfaceId) {
      clearedChannels.push(surfaceId);
    },
  };

  return {
    context,
    modelWrites,
    skillWrites,
    threadNameWrites,
    archivedThreads,
    revertedThreads,
    compactedThreads,
    interruptedThreads,
    clearedChannels,
  };
}

describe("ControlActionsService", () => {
  test("continues through model cursors when setting a model", async () => {
    const requests: Array<{ cursor?: string; limit?: number; includeHidden?: boolean }> = [];
    const { context, modelWrites } = makeContext({
      async listModels(request) {
        requests.push(request);
        return request.cursor
          ? {
              data: [model("later-model")],
              nextCursor: null,
            }
          : { data: [], nextCursor: "models-page-2" };
      },
    });

    await expect(executeControlAction(context, {
      type: "model.set",
      surfaceId: "chan-1",
      requestedModel: "later-model",
    })).resolves.toMatchObject({ ok: true, model: "later-model" });
    expect(requests).toEqual([
      { cursor: undefined, limit: 100, includeHidden: true, provider: "fixture", threadId: "thread-1" },
      { cursor: "models-page-2", limit: 100, includeHidden: true, provider: "fixture", threadId: "thread-1" },
    ]);
    expect(modelWrites).toEqual([{ threadId: "thread-1", model: "later-model" }]);
  });

  test("renames the active thread", async () => {
    const { context, threadNameWrites } = makeContext();
    await expect(
      executeControlAction(context, { type: "thread.rename", surfaceId: "chan-1", name: "new-name" }),
    ).resolves.toEqual({
      type: "thread.rename",
      ok: true,
      threadId: "thread-1",
      name: "new-name",
    });
    expect(threadNameWrites).toEqual([{ threadId: "thread-1", name: "new-name" }]);
  });

  test("archives the active thread and clears the active binding", async () => {
    const { context, archivedThreads, clearedChannels } = makeContext();
    await expect(
      executeControlAction(context, { type: "thread.archive", surfaceId: "chan-1" }),
    ).resolves.toEqual({
      type: "thread.archive",
      ok: true,
      threadId: "thread-1",
      clearedActiveBinding: true,
    });
    expect(archivedThreads).toEqual(["thread-1"]);
    expect(clearedChannels).toEqual(["chan-1"]);
  });

  test("reverts before the selected turn", async () => {
    const { context, revertedThreads } = makeContext();
    await expect(
      executeControlAction(context, {
        type: "thread.revert",
        surfaceId: "chan-1",
        beforeTurnId: "turn-2",
      }),
    ).resolves.toEqual({
      type: "thread.revert",
      ok: true,
      threadId: "thread-1",
      beforeTurnId: "turn-2",
    });
    expect(revertedThreads).toEqual([{ threadId: "thread-1", beforeTurnId: "turn-2" }]);
  });

  test("starts compaction for the active thread", async () => {
    const { context, compactedThreads } = makeContext();
    await expect(
      executeControlAction(context, { type: "thread.compact", surfaceId: "chan-1" }),
    ).resolves.toEqual({
      type: "thread.compact",
      ok: true,
      threadId: "thread-1",
    });
    expect(compactedThreads).toEqual(["thread-1"]);
  });

  test("interrupts the active thread", async () => {
    const { context, interruptedThreads } = makeContext();
    await expect(
      executeControlAction(context, { type: "turn.interrupt", surfaceId: "chan-1" }),
    ).resolves.toEqual({
      type: "turn.interrupt",
      ok: true,
      threadId: "thread-1",
    });
    expect(interruptedThreads).toEqual(["thread-1"]);
  });

});

describe("surface-independent failures", () => {
  test("missing bindings reject mutations before calling services", async () => {
    const { context, modelWrites, skillWrites, threadNameWrites, archivedThreads, revertedThreads, compactedThreads, interruptedThreads } = makeContext({ activeThreadId: null });
    const requests = [
      { type: "model.set", requestedModel: "model" },
      { type: "skill.set-enabled", requestedSkill: "skill", enabled: true },
      { type: "thread.rename", name: "name" },
      { type: "thread.archive" },
      { type: "thread.revert", beforeTurnId: "turn-1" },
      { type: "thread.compact" },
      { type: "turn.interrupt" },
    ] as const;
    for (const request of requests) {
      expect(await executeControlAction(context, { ...request, surfaceId: "terminal-session" }))
        .toEqual({ type: request.type, ok: false, error: { code: "thread_required" } });
    }
    expect([modelWrites, skillWrites, threadNameWrites, archivedThreads, revertedThreads, compactedThreads, interruptedThreads].flat()).toEqual([]);
  });

  test("invalid revert turn IDs never reach the conversation", async () => {
    const { context, revertedThreads } = makeContext();
    for (const beforeTurnId of ["", " ", "x".repeat(257)]) {
      expect(await executeControlAction(context, { type: "thread.revert", surfaceId: "terminal-session", beforeTurnId }))
        .toEqual({ type: "thread.revert", ok: false, error: { code: "invalid_turn_id" } });
    }
    expect(revertedThreads).toEqual([]);
  });
});

test("effort actions require a binding and return full core state", async () => {
  const missing = makeContext({ activeThreadId: null }).context;
  let called = false;
  missing.conversation.setThreadEffort = async () => { called = true; throw new Error("must not call"); };
  expect(await executeControlAction(missing, { type: "effort.set", surfaceId: "terminal", effort: "high" }))
    .toEqual({ type: "effort.set", ok: false, error: { code: "thread_required" } });
  expect(called).toBe(false);
  const { context } = makeContext();
  expect(await executeControlAction(context, { type: "effort.get", surfaceId: "terminal" }))
    .toMatchObject({ ok: true, state: { currentEffort: "medium", pendingEffort: null } });
  expect(await executeControlAction(context, { type: "effort.set", surfaceId: "terminal", effort: "high" }))
    .toMatchObject({ ok: true, state: { currentEffort: "medium", pendingEffort: "high" } });
});

test("effort action preserves structured failures and propagates infrastructure errors", async () => {
  const { ApplicationActionError } = await import("../server/core/common/action_error.js");
  const { context } = makeContext();
  context.conversation.getThreadEffort = async () => { throw new ApplicationActionError({ code: "model_unavailable" }); };
  expect(await executeControlAction(context, { type: "effort.get", surfaceId: "terminal" }))
    .toEqual({ type: "effort.get", ok: false, error: { code: "model_unavailable" } });
  context.conversation.setThreadEffort = async () => {
    throw new ApplicationActionError({ code: "unsupported_effort", model: "model", requested: "ultra", available: ["low"] });
  };
  expect(await executeControlAction(context, { type: "effort.set", surfaceId: "terminal", effort: "ultra" }))
    .toMatchObject({ ok: false, error: { code: "unsupported_effort", available: ["low"] } });
  context.conversation.getThreadEffort = async () => { throw new Error("connection closed"); };
  await expect(executeControlAction(context, { type: "effort.get", surfaceId: "terminal" })).rejects.toThrow("connection closed");
});

test("an extensionless catalog path takes precedence over a different skill with that name", async () => {
  const { context, skillWrites } = makeContext({ listSkills: async () => ({ workspacePath: "/workspace", errors: [], skills: [
    { name: "build", path: "instructions", scope: "repo", description: "", enabled: true },
    { name: "instructions", path: "/other/SKILL.md", scope: "user", description: "", enabled: true },
  ] }) });
  expect(await executeControlAction(context, { type: "skill.set-enabled", surfaceId: "chan-1", requestedSkill: "instructions", enabled: false })).toMatchObject({ ok: true });
  expect(skillWrites).toEqual([{ threadId: "thread-1", path: "instructions", enabled: false }]);
});
