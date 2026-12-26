import { expect, test } from "bun:test";
import { apiFor } from "../ui/src/api";
import { fetchCatalog, fleetDevices, host, rowsFor } from "../ui/src/fleet";
import { threadKey } from "../ui/src/device";

const laptop = { id: "node-1", name: "shepherd-laptop" };

test("the hub displays its MagicDNS name and retains local routing", () => {
  expect(fleetDevices("shepherd-host", [laptop])).toEqual([{ id: "", name: "shepherd-host" }, laptop]);
  expect(fleetDevices(undefined, [laptop])).toEqual([host, laptop]);
});

test("fleet sidebar keeps identical thread IDs separate and advances each device's cursor", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async (input: string) => {
      const url = new URL(input, "http://localhost");
      const remote = url.pathname.includes("/fleet/node-1/");
      const cursor = remote ? "remote" : "local";
      if (url.pathname.endsWith("/conversations")) {
        return Response.json({ conversations: remote ? [{ id: "attached", threadId: "same" }] : [] });
      }
      const next = url.searchParams.get("cursor");
      if (next) expect(next).toBe(cursor);
      const threads = [{ threadId: "same", updatedAt: remote ? 10 : 5 }];
      if (next) threads.push({ threadId: next, updatedAt: 1 });
      return Response.json({ threads, nextCursor: next ? null : cursor });
    }) as typeof fetch;
    const signal = new AbortController().signal;
    const pages = await Promise.all([host, laptop].map(d => fetchCatalog(d, false, signal)));
    const rows = rowsFor(pages);
    expect(rows.map(r => [r.device.id, r.handle?.id])).toEqual([[laptop.id, "attached"], ["", undefined]]);
    expect(rows[0]!.key).not.toBe(rows[1]!.key);
    const more = await Promise.all(pages.map(page => fetchCatalog(page.device, false, signal, page)));
    expect(rowsFor(more).map(r => r.thread.threadId)).toEqual(["same", "same", "local", "remote"]);
    expect(rowsFor([more[0]!]).map(r => r.device.id)).toEqual(["", ""]);
  } finally { globalThis.fetch = original; }
});

test("actions and streams stay bound to the owning device even if it goes offline", async () => {
  const original = globalThis.fetch;
  const paths: string[] = [];
  try {
    globalThis.fetch = (async (path: string) => {
      paths.push(path);
      return path.endsWith("/messages") ? new Response("", { status: 503 }) : Response.json({});
    }) as typeof fetch;
    const remote = apiFor(laptop.id);
    const local = apiFor("");
    await remote.create({ threadId: "same" });
    await local.history("same");
    await remote.streamConversation("same", null, new AbortController().signal, () => {}, () => {});
    await remote.decide("same", "a", "accept");
    await remote.restore("same");
    await expect(remote.send("same", "test")).rejects.toMatchObject({ status: 503 });
    expect(paths).toEqual([
      "/api/fleet/node-1/conversations",
      "/api/conversations/same/turns?limit=10",
      "/api/fleet/node-1/conversations/same/events",
      "/api/fleet/node-1/conversations/same/approvals/a",
      "/api/fleet/node-1/threads/same/unarchive",
      "/api/fleet/node-1/conversations/same/messages",
    ]);
    expect(() => apiFor("../")).toThrow();
    expect(threadKey("a", "b.c")).not.toBe(threadKey("a.b", "c"));
  } finally { globalThis.fetch = original; }
});

test("a host returning a repeated empty page fails without an endless history request", async () => {
  const original = globalThis.fetch;
  try {
    let calls = 0;
    globalThis.fetch = (async () => {
      if (++calls > 2) throw Error("Too many requests");
      return Response.json({ threads: [], nextCursor: "loop" });
    }) as typeof fetch;
    await expect(fetchCatalog(host, true, new AbortController().signal)).rejects.toThrow("Repeated conversation cursor");
    expect(calls).toBe(2);
  } finally { globalThis.fetch = original; }
});
