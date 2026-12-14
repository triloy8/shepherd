import { randomUUID } from "node:crypto";

export type Link = { send(frame: string): number | void; close(): void };
type Call = { id: string; method: string; path: string; body?: string; cursor?: string };
type Reply = { id: string; status?: number; stream?: boolean; text?: string; end?: boolean };
export const frameLimit = 32 * 1024 * 1024;
const maxCalls = 64;
export const failure = (status: number, message: string) =>
  Response.json({ error: { code: "fleet_error", message } }, { status, headers: { "cache-control": "no-store" } });

function allowed(method: string, url: URL) {
  if (url.pathname === "/api/host") return method === "GET";
  if (url.pathname === "/api/host/actions") return method === "POST";
  return (
    ["GET", "POST", "DELETE"].includes(method) &&
    /^\/api\/(conversations|threads|providers|models|limits|swarms)(\/|$)/.test(url.pathname) &&
    (method === "GET" || !url.pathname.startsWith("/api/limits"))
  );
}

function send(link: Link, frame: Call | Reply | { cancel: string }) {
  const data = JSON.stringify(frame);
  if (Buffer.byteLength(data) > frameLimit || link.send(data) === 0) throw Error("Fleet delivery failed");
}

// One instance per authenticated socket. Never queue mutations for replay.
export class RemoteDevice {
  private calls = new Map<string, { receive(reply: Reply): void; fail(): void }>();
  private closed = false;
  constructor(private link: Link) {}

  close() {
    this.closed = true;
    for (const call of this.calls.values()) call.fail();
  }

  message(data: string) {
    if (data === "ping") return void this.link.send("pong");
    try {
      const reply = JSON.parse(data);
      this.calls.get(reply.id)?.receive(reply);
    } catch {
      this.link.close();
    }
  }

  async fetch(req: Request, path: string) {
    const url = new URL(req.url);
    url.pathname = path;
    if (!allowed(req.method, url)) return failure(403, "Unavailable on a remote device.");
    if (req.body && req.headers.get("content-type")?.split(";")[0] !== "application/json") return failure(415, "Expected JSON.");
    const body = req.body ? await req.text() : undefined;
    if (this.closed || req.signal.aborted) return failure(503, "Device disconnected.");
    if (this.calls.size >= maxCalls) return failure(429, "Device busy.");
    const id = randomUUID();
    return new Promise<Response>((resolve) => {
      let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
      const clean = () => {
        clearTimeout(timer);
        req.signal.removeEventListener("abort", cancel);
        return this.calls.delete(id);
      };
      const fail = () => {
        if (!clean()) return;
        if (controller) {
          try {
            controller.close();
          } catch {
            /* Already cancelled. */
          }
        } else resolve(failure(503, "Device unavailable. Check its state before retrying."));
      };
      const cancel = () => {
        fail();
        try {
          send(this.link, { cancel: id });
        } catch {
          this.link.close();
        }
      };
      const timer = setTimeout(cancel, 55_000);
      req.signal.addEventListener("abort", cancel, { once: true });
      this.calls.set(id, {
        fail,
        receive(reply) {
          clearTimeout(timer);
          if (reply.end && controller) {
            clean();
            controller.close();
            return;
          }
          if (controller) {
            if (typeof reply.text !== "string" || (controller.desiredSize ?? 0) <= 0) return cancel();
            controller.enqueue(new TextEncoder().encode(reply.text));
            return;
          }
          const status = reply.status;
          if (!status || !Number.isInteger(status) || status < 200 || status > 599) return cancel();
          const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
          if (reply.stream && status === 200 && url.pathname.endsWith("/events")) {
            const stream = new ReadableStream<Uint8Array>(
              {
                start(c) {
                  controller = c;
                },
                cancel,
              },
              { highWaterMark: 512 * 1024, size: (chunk) => chunk.byteLength },
            );
            resolve(new Response(stream, { headers: { ...headers, "content-type": "text/event-stream", "x-accel-buffering": "no" } }));
          } else {
            const response = new Response([204, 205, 304].includes(status) ? null : (reply.text ?? ""), {
              status,
              headers: { ...headers, "content-type": "application/json" },
            });
            clean();
            resolve(response);
          }
        },
      });
      try {
        send(this.link, {
          id,
          path: url.pathname + url.search,
          method: req.method,
          body,
          cursor: req.headers.get("last-event-id") ?? undefined,
        });
      } catch {
        cancel();
      }
    });
  }
}

// Dispatch in process. There is no node HTTP listener or arbitrary URL forwarding.
export class NodeRequests {
  private active = new Map<string, AbortController>();
  constructor(
    private link: Link,
    private api: { fetch(req: Request): Promise<Response> },
    private managedWorker = false,
  ) {}
  close() {
    for (const abort of this.active.values()) abort.abort();
    this.active.clear();
  }
  async message(data: string) {
    let call: Call & { cancel?: string };
    try {
      call = JSON.parse(data);
    } catch {
      return this.link.close();
    }
    if (call?.cancel) return this.active.get(call.cancel)?.abort();
    if (
      typeof call?.id !== "string" ||
      this.active.has(call.id) ||
      this.active.size >= maxCalls ||
      typeof call.path !== "string" ||
      !call.path.startsWith("/api/")
    )
      return this.link.close();
    const { id } = call;
    const abort = new AbortController();
    this.active.set(id, abort);
    const reply = (frame: Omit<Reply, "id">) => {
      if (!abort.signal.aborted) send(this.link, { id, ...frame });
    };
    try {
      const url = new URL(call.path, "http://localhost");
      if (!allowed(call.method, url)) return reply({ status: 403 });
      if (url.pathname === "/api/host/actions" && !this.managedWorker) return reply({ status: 403,
        text: JSON.stringify({ error: { message: "Install the worker supervisor to enable remote actions." } }) });
      const headers = new Headers({ "content-type": "application/json" });
      if (call.cursor) headers.set("last-event-id", call.cursor);
      const response = await this.api.fetch(new Request(url, { method: call.method, headers, body: call.body, signal: abort.signal }));
      if (url.pathname === "/api/host" && response.ok) {
        const status = await response.json() as import("../../../shared/protocol/host.js").WebHostStatus;
        return reply({ status: 200, text: JSON.stringify({ ...status, available: this.managedWorker && status.available }) });
      }
      if (response.headers.get("content-type") !== "text/event-stream" || !response.body)
        return reply({ status: response.status, text: await response.text() });
      reply({ status: response.status, stream: true });
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      try {
        while (!abort.signal.aborted) {
          const chunk = await reader.read();
          if (chunk.done) break;
          reply({ text: decoder.decode(chunk.value, { stream: true }) });
        }
        reply({ end: true });
      } finally {
        await reader.cancel();
      }
    } catch {
      try {
        reply({ status: 502, text: '{"error":{"message":"Device request failed."}}' });
      } catch {
        this.link.close();
      }
    } finally {
      this.active.delete(id);
    }
  }
}
