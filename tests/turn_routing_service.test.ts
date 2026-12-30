import { expect, mock, test } from "bun:test";
import { classifySurfaceInput } from "../server/core/surface/turn_routing_policy.js";
import { executeTurnRouting, type TurnRoutingExecutionInput } from "../server/core/surface/turn_routing_service.js";
import { toTextUserInput } from "../shared/protocol/user_input.js";
import { descriptor } from "./helpers/independent_provider.js";

const surface = {
  adapter: "discord", surfaceId: "chan-1", content: "hello",
  input: [toTextUserInput("hello")], isCommand: false, isDirectAddressed: true,
};

test("classification trims commands and ignores empty or unaddressed messages", () => {
  const indirect = { ...surface, isDirectAddressed: false };
  expect(classifySurfaceInput(indirect)).toEqual({ type: "ignore" });
  expect(classifySurfaceInput({ ...surface, content: "  ", input: [] })).toEqual({ type: "ignore" });
  const command = { ...indirect, content: " !models ", input: [toTextUserInput("!models")], isCommand: true };
  expect(classifySurfaceInput(command)).toEqual({ type: "process", surface: { ...command, content: "!models" } });
});

function router(activeTurnId: string | null) {
  const submitTurn = mock(async () => ({ ok: true as const, turnId: "submitted" }));
  const steerTurn = mock(async () => ({ ok: true as const, turnId: "steered" }));
  const conversation = {
    getThreadState: (threadId: string) => ({ threadId, sessionId: "session", activeTurnId, policy: null, provider: descriptor.id, capabilities: descriptor.capabilities }),
    submitTurn, steerTurn,
  };
  const route = (changes: Partial<TurnRoutingExecutionInput> = {}) => executeTurnRouting({ conversation }, {
    surface, handled: false, threadId: "thread", input: [toTextUserInput("processed")], ...changes,
  });
  return { route, submitTurn, steerTurn };
}

test("handled or incomplete messages never submit or steer", async () => {
  const { route, submitTurn, steerTurn } = router("active");
  for (const change of [{ handled: true }, { threadId: null }, { input: null }, { input: [] }]) {
    expect(await route(change)).toEqual({ type: "ignore" });
  }
  expect(submitTurn).not.toHaveBeenCalled();
  expect(steerTurn).not.toHaveBeenCalled();
});

test("only a direct message during an active turn steers, using the processed input", async () => {
  const { route, submitTurn, steerTurn } = router("active");
  expect(await route()).toEqual({ type: "steer", threadId: "thread", turnId: "steered" });
  expect(steerTurn.mock.calls).toEqual([["thread", { input: [toTextUserInput("processed")], turnId: "active" }]]);
  expect(submitTurn).not.toHaveBeenCalled();
});

test("idle threads, commands and accepted indirect input submit a new turn", async () => {
  for (const [active, flags] of [[null, {}], ["active", { isCommand: true }], ["active", { isDirectAddressed: false }]] as const) {
    const { route, submitTurn, steerTurn } = router(active);
    expect(await route({ surface: { ...surface, ...flags } })).toEqual({ type: "submit", threadId: "thread", turnId: "submitted" });
    expect(submitTurn.mock.calls).toEqual([["thread", { input: [toTextUserInput("processed")] }]]);
    expect(steerTurn).not.toHaveBeenCalled();
  }
});
