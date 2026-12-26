import { expect, test } from "bun:test";
import { apiFor } from "../ui/src/api";
import { sharedRead } from "../ui/src/shared-read";
import { snapshotRefresh } from "../ui/src/snapshot-refresh";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test("shared metadata readers cancel independently and never reuse settled responses", async () => {
  const calls: AbortSignal[] = [];
  const response = deferred<number>();
  const settings = sharedRead((_id, signal) => { calls.push(signal); return response.promise; });
  const a = new AbortController();
  const b = new AbortController();
  const first = settings.read("a", a.signal).catch(error => error.name);
  const second = settings.read("a", b.signal);
  const other = settings.read("b", b.signal);
  expect(calls.length).toBe(2);
  a.abort();
  expect(await first).toBe("AbortError");
  expect(calls[0].aborted).toBe(false);
  response.resolve(42);
  expect(await Promise.all([second, other])).toEqual([42, 42]);
  await settings.read("a");
  expect(calls.length).toBe(3);
});

test("invalidation and last-reader cancellation suppress late metadata", async () => {
  const old = deferred<number>();
  const fresh = deferred<number>();
  const calls: AbortSignal[] = [];
  const settings = sharedRead((_id, signal) => {
    calls.push(signal);
    return calls.length === 1 ? old.promise : fresh.promise;
  });
  const published: (number | null)[] = [];
  const close = settings.observe("a", value => published.push(value));
  const pending = settings.read("a").catch(error => error.name);
  settings.invalidate("a");
  expect(calls[0].aborted).toBe(true);
  const abort = new AbortController();
  const cancelled = settings.read("a", abort.signal).catch(error => error.name);
  abort.abort();
  expect(calls[1].aborted).toBe(true);
  const replacement = settings.read("a");
  fresh.resolve(2);
  expect(await replacement).toBe(2);
  old.resolve(1);
  expect(await pending).toBe("AbortError");
  expect(await cancelled).toBe("AbortError");
  expect(published).toEqual([2]);
  close();
  await settings.read("a");
  expect(published).toEqual([2]);
});

test("polls join, stream changes and writes share a trailing snapshot and wait for its outcome", async () => {
  const initial = deferred<"success">();
  const final = deferred<"failure">();
  let calls = 0;
  const queue = snapshotRefresh(new AbortController().signal, () => ++calls === 1 ? initial.promise : final.promise);
  const first = queue.refresh();
  expect(queue.refresh(false)).toBe(first);
  queue.soon();
  queue.soon();
  const write = queue.refresh();
  initial.resolve("success");
  await initial.promise;
  expect(calls).toBe(2);
  expect(queue.refresh(false)).toBe(write);
  final.resolve("failure");
  expect(await write).toBe(false);
  expect(calls).toBe(2);
});

test("passive checks alone never schedule a trailing snapshot", async () => {
  let calls = 0;
  const queue = snapshotRefresh(new AbortController().signal, async () => { calls++; return "success"; });
  await Promise.all([queue.refresh(), queue.refresh(false), queue.refresh(false)]);
  expect(calls).toBe(1);
});

test("history replacements abort obsolete snapshots while preserving waiting callers", async () => {
  const owner = new AbortController();
  const signals: AbortSignal[] = [];
  const queue = snapshotRefresh(owner.signal, async signal => {
    signals.push(signal);
    if (signals.length > 1) return "success";
    await new Promise(resolve => signal.addEventListener("abort", resolve));
    return "failure";
  });
  const pending = queue.refresh();
  const recovery = queue.replace();
  expect(signals[0].aborted).toBe(true);
  expect(await pending).toBe(true);
  expect(await recovery).toBe(true);
  expect(signals.length).toBe(2);
  owner.abort();
  expect(await queue.refresh()).toBe(false);
});

test("history conflicts exhaust bounded exponential retries and a later refresh can recover", async () => {
  let conflict = true;
  let calls = 0;
  const waits: number[] = [];
  const queue = snapshotRefresh(new AbortController().signal,
    async () => { calls++; return conflict ? "conflict" : "success"; },
    async ms => { waits.push(ms); });
  expect(await queue.refresh()).toBe(false);
  expect(calls).toBe(4);
  expect(waits).toEqual([200, 400, 800]);
  conflict = false;
  expect(await queue.refresh()).toBe(true);
});

test("model and effort writes invalidate only the owning device's outstanding settings", async () => {
  const original = globalThis.fetch;
  try {
    for (const kind of ["model", "effort"]) {
      const delayed = deferred<Response>();
      let requests = 0;
      globalThis.fetch = (async (path: string, init?: RequestInit) => {
        if (init?.method === "POST") return Response.json({});
        if (path.includes("/fleet/")) return Response.json({ model: { currentModel: "remote" } });
        if (++requests === 1) return delayed.promise;
        return Response.json({ model: { currentModel: "fresh" } });
      }) as typeof fetch;
      const local = apiFor("");
      const remote = apiFor("laptop");
      const stale = local.settings("same").catch(error => error.name);
      const other = remote.settings("same");
      if (kind === "model") await local.setModel("same", "fresh");
      else await local.setEffort("same", null);
      const [panel, composer] = await Promise.all([local.settings("same"), local.settings("same")]);
      expect(panel).toBe(composer);
      expect(requests).toBe(2);
      expect(panel.model.currentModel).toBe("fresh");
      delayed.resolve(Response.json({ model: { currentModel: "stale" } }));
      expect(await stale).toBe("AbortError");
      expect((await other).model.currentModel).toBe("remote");
    }
  } finally { globalThis.fetch = original; }
});

test("reconnecting during conflict backoff immediately starts a fresh snapshot", async () => {
  let calls = 0;
  let waiting: AbortSignal | undefined;
  const queue = snapshotRefresh(new AbortController().signal,
    async () => ++calls === 1 ? "conflict" : "success",
    async (_ms, signal) => {
      waiting = signal;
      await new Promise(resolve => signal.addEventListener("abort", resolve));
    });
  const result = queue.refresh();
  await Promise.resolve();
  expect(waiting?.aborted).toBe(false);
  expect(queue.replace()).toBe(result);
  expect(waiting?.aborted).toBe(true);
  expect(await result).toBe(true);
  expect(calls).toBe(2);
});
