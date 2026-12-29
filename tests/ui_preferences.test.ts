import { expect, test } from "bun:test";
import { applyDefaults, initialDefaults, readDefaults } from "../ui/src/preferences";

const defaults = { device: "phone", agent: "fixture", project: "~/test", model: "Large", effort: "high" };

test("new chat preferences apply model before effort only on the chosen host and agent", async () => {
  const calls: string[] = [];
  const client = {
    deviceId: "phone",
    async setModel(id: string, value: string) { calls.push(id + ":" + value); },
    async setEffort(id: string, value: unknown) { calls.push(id + ":" + value); },
  };
  await applyDefaults(client, "other-agent", "another", defaults);
  await applyDefaults({ ...client, deviceId: "" }, "hub", "fixture", defaults);
  await applyDefaults(client, "empty", "fixture", initialDefaults);
  expect(calls).toEqual([]);
  await applyDefaults(client, "new", "fixture", defaults);
  expect(calls).toEqual(["new:Large", "new:high"]);
  await expect(applyDefaults({ ...client, async setModel() { throw Error("offline"); } },
    "failed", "fixture", defaults)).rejects.toThrow("offline");
  expect(calls).toHaveLength(2);
});

test("unusable browser preferences fall back to the current device", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  let stored = JSON.stringify(defaults);
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => stored } });
  try {
    expect(readDefaults()).toEqual(defaults);
    for (stored of ["{", "null", JSON.stringify({ ...defaults, device: "../bad" }), JSON.stringify({ ...defaults, project: 1 })]) {
      expect(readDefaults()).toEqual(initialDefaults);
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});
