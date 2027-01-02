import { describe, expect, test } from "bun:test";

import { ShepherdRuntime } from "../server/runtime/shepherd_runtime.js";

function makeRuntime(options: { restartDelayMs?: number; shutdownTimeoutMs?: number; exitProcess?: (code: number) => void } = {}) {
  return new ShepherdRuntime({
    restartDelayMs: options.restartDelayMs,
    shutdownTimeoutMs: options.shutdownTimeoutMs,
    exitProcess: options.exitProcess,
    deployment: {
      isDeploymentInProgress: () => false,
      async deploy() {
        throw new Error("not used");
      },
      async readStatus() {
        return {
          deployedCommit: "1111111111111111111111111111111111111111",
          matchingRemoteRefs: [],
          deploymentInProgress: false,
        };
      },
    },
  });
}

describe("ShepherdRuntime", () => {
  test("runs shutdown hooks once and quiesces ingress", async () => {
    const runtime = makeRuntime();
    const calls: string[] = [];
    runtime.registerShutdownHook(async () => {
      calls.push("adapter");
    });

    expect(runtime.isQuiescing()).toBe(false);
    const first = runtime.shutdown();
    const second = runtime.shutdown();

    expect(first).toBe(second);
    await first;
    expect(runtime.isQuiescing()).toBe(true);
    expect(calls).toEqual(["adapter"]);
  });

  test("continues shutdown after a hook fails", async () => {
    const runtime = makeRuntime();
    const calls: string[] = [];
    runtime.registerShutdownHook(() => {
      calls.push("first");
      throw new Error("hook failed");
    });
    runtime.registerShutdownHook(() => {
      calls.push("second");
    });

    await expect(runtime.shutdown()).rejects.toThrow("hook failed");
    expect(calls).toEqual(["first", "second"]);
  });

  test("quiesces adapters and exits after a lifecycle restart", async () => {
    const exits: number[] = [];
    const calls: string[] = [];
    const runtime = makeRuntime({
      restartDelayMs: 0,
      exitProcess: (code) => exits.push(code),
    });
    runtime.registerShutdownHook(() => {
      calls.push("adapter");
    });

    await expect(runtime.lifecycle.restart({
      announce: async () => {
        calls.push("announce");
      },
    })).resolves.toEqual({ type: "restart-requested", action: "restart" });
    expect(runtime.isQuiescing()).toBe(true);

    for (let attempt = 0; attempt < 20 && exits.length === 0; attempt += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    expect(calls).toEqual(["announce", "adapter"]);
    expect(exits).toEqual([0]);
  });

  test("reopens ingress when a restart announcement fails", async () => {
    const runtime = makeRuntime();
    await expect(runtime.lifecycle.restart({
      announce: async () => {
        throw new Error("announcement failed");
      },
    })).rejects.toThrow("announcement failed");
    expect(runtime.isQuiescing()).toBe(false);
    await runtime.shutdown();
  });

  test("awaits async provider teardown and bounds hung shutdowns", async () => {
    const events: string[] = [];
    const runtime = makeRuntime({ shutdownTimeoutMs: 80 });
    runtime.conversation.stopAll = async () => {
      await new Promise<void>(resolve => setTimeout(resolve, 25));
      events.push("providers-stopped");
    };
    await runtime.shutdown();
    expect(events).toEqual(["providers-stopped"]);

    const hung = makeRuntime({ shutdownTimeoutMs: 40 });
    hung.conversation.stopAll = () => new Promise<void>(() => {});
    const started = Date.now();
    await hung.shutdown();
    expect(Date.now() - started).toBeLessThan(500);
  });
});

test("restart reaches provider cleanup and exits once even if a surface never stops", async () => {
  const calls: string[] = [];
  const runtime = makeRuntime({ shutdownTimeoutMs: 40, restartDelayMs: 1,
    exitProcess: code => calls.push("exit:" + code) });
  runtime.registerShutdownHook(() => new Promise<void>(() => {}));
  runtime.registerShutdownHook(() => { calls.push("next"); });
  runtime.conversation.stopAll = async () => { calls.push("providers"); };
  await runtime.lifecycle.restart({ announce: async () => {} });
  for (let i = 0; i < 50 && !calls.includes("exit:0"); i++) await Bun.sleep(10);
  expect(calls).toEqual(["next", "providers", "exit:0"]);
  await runtime.shutdown();
  expect(calls).toHaveLength(3);
});
