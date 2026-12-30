import { describe, expect, test } from "bun:test";

import { classifySurfaceInput, decideTurnRouting } from "../server/core/surface/turn_routing_policy.js";
import { toTextUserInput } from "../shared/protocol/user_input.js";

describe("TurnRoutingPolicy", () => {
  test("ignores empty surface input", () => {
    expect(
      classifySurfaceInput({
        adapter: "discord",
        surfaceId: "chan-1",
        content: "   ",
        input: [],
        isCommand: false,
        isDirectAddressed: true,
      }),
    ).toEqual({ type: "ignore" });
  });

  test("ignores non-command input that is not direct-addressed", () => {
    expect(
      classifySurfaceInput({
        adapter: "discord",
        surfaceId: "chan-1",
        content: "hello",
        input: [toTextUserInput("hello")],
        isCommand: false,
        isDirectAddressed: false,
      }),
    ).toEqual({ type: "ignore" });
  });

  test("processes command and direct-addressed surface input", () => {
    expect(
      classifySurfaceInput({
        adapter: "discord",
        surfaceId: "chan-1",
        content: " !models ",
        input: [toTextUserInput("!models")],
        isCommand: true,
        isDirectAddressed: false,
      }),
    ).toEqual({
      type: "process",
      surface: {
        adapter: "discord",
        surfaceId: "chan-1",
        content: "!models",
        input: [toTextUserInput("!models")],
        isCommand: true,
        isDirectAddressed: false,
      },
    });

    expect(
      classifySurfaceInput({
        adapter: "discord",
        surfaceId: "chan-1",
        content: "hello",
        input: [toTextUserInput("hello")],
        isCommand: false,
        isDirectAddressed: true,
      }),
    ).toEqual({
      type: "process",
      surface: {
        adapter: "discord",
        surfaceId: "chan-1",
        content: "hello",
        input: [toTextUserInput("hello")],
        isCommand: false,
        isDirectAddressed: true,
      },
    });
  });

  function turn() {
    return {
      handled: false,
      surface: {
        adapter: "discord", surfaceId: "chan-1", content: "continue",
        input: [toTextUserInput("continue")], isCommand: false, isDirectAddressed: true,
      },
      threadId: "thread-1",
      input: [toTextUserInput("continue")],
      activeTurnId: "turn-1",
    };
  }

  test("ignores handled commands and results without a thread or input", () => {
    const command = { ...turn().surface, isCommand: true, isDirectAddressed: false };
    for (const change of [{ handled: true, surface: command }, { threadId: null }, { input: null }, { input: [] }]) {
      expect(decideTurnRouting({ ...turn(), ...change })).toEqual({ type: "ignore" });
    }
  });

  test("only directly addressed messages steer an active turn", () => {
    const submit = { type: "submit", threadId: "thread-1", input: [toTextUserInput("continue")] };
    expect(decideTurnRouting(turn())).toEqual({ ...submit, type: "steer", turnId: "turn-1" });
    expect(decideTurnRouting({ ...turn(), activeTurnId: null })).toEqual(submit);
    expect(decideTurnRouting({ ...turn(), surface: { ...turn().surface, isDirectAddressed: false } })).toEqual(submit);
    expect(decideTurnRouting({ ...turn(), surface: { ...turn().surface, isCommand: true } })).toEqual(submit);
  });

  test("processes image-only input when directly addressed", () => {
    expect(
      classifySurfaceInput({
        adapter: "discord",
        surfaceId: "chan-1",
        content: "",
        input: [{ type: "image", url: "https://example.com/image.png" }],
        isCommand: false,
        isDirectAddressed: true,
      }),
    ).toEqual({
      type: "process",
      surface: {
        adapter: "discord",
        surfaceId: "chan-1",
        content: "",
        input: [{ type: "image", url: "https://example.com/image.png" }],
        isCommand: false,
        isDirectAddressed: true,
      },
    });
  });
});
