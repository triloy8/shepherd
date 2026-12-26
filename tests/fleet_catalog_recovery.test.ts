import { expect, test } from "bun:test";
import { ApiError } from "../ui/src/api";
import { catalogFailure, host, retainUnavailable, whileAvailable, type Catalog } from "../ui/src/fleet";

const device = { id: "node-1", name: "Laptop" };
const previous: Catalog = {
  device,
  threads: ["one", "two"].map(provider => ({
    threadId: provider, provider, name: null, archived: false, canUnarchive: false,
    preview: "", createdAt: null, updatedAt: null, cwd: null,
  })),
  handles: [{ id: "attached", threadId: "one", project: "~" }],
  cursor: "next",
};

test("a transient catalog failure preserves only this device's rows, handles and pagination", () => {
  for (const error of [new TypeError("fetch failed"), new ApiError(503, "offline", "Offline"), new ApiError(429, "", "Busy")]) {
    const result = catalogFailure(device, previous, error);
    expect(result).toMatchObject(previous);
    expect(result.error).toContain("Showing previous results");
    expect(catalogFailure(host, previous, error)).toMatchObject({ device: host, threads: [], handles: [], cursor: null });
  }
  for (const status of [403, 404, 410]) {
    expect(catalogFailure(device, previous, new ApiError(status, "", "Gone"))).toMatchObject({
      threads: [], handles: [], cursor: null, error: "Gone",
    });
  }
});

test("partial catalogs retain only unavailable agents and an empty successful page clears everything", () => {
  const empty = { device, threads: [], handles: [], cursor: null };
  const partial = { ...empty, unavailableProviders: ["one"], error: "Unavailable agents: one" };
  const retained = retainUnavailable(partial, previous);
  expect(retained.threads).toEqual([previous.threads[0]]);
  expect(retained.handles).toEqual([]);
  expect(retainUnavailable({ ...partial, device: host }, previous).threads).toEqual([]);
  expect(retainUnavailable(empty, retained)).toEqual(empty);
});

test("polling starts once per visible online interval and stops on cleanup", () => {
  const browser = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "hidden" });
  const network = { onLine: true };
  const descriptors = Object.getOwnPropertyDescriptors(globalThis);
  const globals = { window: browser, document: doc, navigator: network };
  try {
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
    const calls: string[] = [];
    const dispose = whileAvailable(() => { calls.push("start"); return () => { calls.push("stop"); }; });
    expect(calls).toEqual([]);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    browser.dispatchEvent(new Event("online"));
    expect(calls).toEqual(["start"]);
    network.onLine = false;
    browser.dispatchEvent(new Event("offline"));
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(calls).toEqual(["start", "stop"]);
    network.onLine = true;
    browser.dispatchEvent(new Event("online"));
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    dispose();
    browser.dispatchEvent(new Event("online"));
    expect(calls).toEqual(["start", "stop", "start", "stop", "start", "stop"]);
  } finally {
    for (const key of Object.keys(globals)) {
      if (descriptors[key]) Object.defineProperty(globalThis, key, descriptors[key]);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
