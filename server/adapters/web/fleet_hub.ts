import type { MailEndpoint, MailFrame } from "../../ports/agent_mail.js";
import { mailPrefix, readMail } from "./fleet_mail.js";
import { isIP } from "node:net";
import { FleetCoordinator, memberByAddress } from "../../core/surface_api.js";
import type { FleetDiscovery, FleetPeer } from "../../ports/fleet.js";
import { RemoteDevice, failure, frameLimit, type Link } from "./fleet_transport.js";

type Socket = Link & { terminate(): void; data: { id: string } };
type Connection = { socket: Socket; remote: RemoteDevice };

function unavailable(req: Request): Response {
  const message = "Fleet discovery is temporarily unavailable. Retry shortly. If this persists, check Tailscale on the hub.";
  const headers = { "cache-control": "no-store", "retry-after": "10" };
  // Only retry a dashboard navigation. Never refresh an API request or a mutation.
  const path = new URL(req.url).pathname;
  if (req.method === "GET" && (path === "/" || path === "/index.html") && req.headers.get("accept")?.includes("text/html")) {
    return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="10"><title>Shepherd</title><p>${message}</p><p>Retrying in 10 seconds…</p>`, {
      status: 503, headers: { ...headers, "content-type": "text/html; charset=utf-8", "content-security-policy": "default-src 'none'; frame-ancestors 'none'" },
    });
  }
  return Response.json({ error: { code: "fleet_unavailable", message } }, { status: 503, headers });
}

export class FleetHub {
  private readonly host: string;
  private readonly fleet: FleetCoordinator<Connection>;

  constructor(discovery: FleetDiscovery) {
    this.host = new URL(discovery.initial.self.origin).host;
    this.fleet = new FleetCoordinator(discovery, ({ remote, socket }) => {
      remote.close();
      // Bun 1.3.14 leaks its pending socket count on a server-initiated close.
      // Let cooperative peers close first.
      socket.send("disconnect");
      setTimeout(() => socket.terminate(), 1500).unref();
    });
  }

  // This listener must be loopback-only, directly behind private Tailscale Serve.
  // Serve replaces X-Forwarded-For with the authenticated peer's single address.
  private source(req: Request): FleetPeer | Response | undefined {
    const view = this.fleet.membership;
    const ip = req.headers.get("x-forwarded-for");
    if (
      !ip ||
      !isIP(ip) ||
      req.headers.get("x-forwarded-proto") !== "https" ||
      new URL(req.url).host !== this.host
    )
      return;
    if (!view) return this.fleet.unavailable ? unavailable(req) : undefined;
    return memberByAddress(view, ip);
  }

  authorize(req: Request): Request | Response | null {
    const hostname = new URL(req.url).hostname;
    if (hostname === "127.0.0.1" || hostname === "localhost")
      return !req.headers.has("x-forwarded-for") && !req.headers.has("x-forwarded-proto") ? req : null;
    const peer = this.source(req);
    if (peer instanceof Response) return peer;
    if (!peer) return null;
    // Event streams outlive the access check on the initial HTTP request.
    if (req.method !== "GET" || !new URL(req.url).pathname.endsWith("/events")) return req;
    return new Request(req, { signal: AbortSignal.any([req.signal, this.fleet.accessSignal(peer.id)]) });
  }

  dispose() {
    this.fleet.dispose();
  }

  private endpoint?: MailEndpoint;

  bindMail(endpoint: MailEndpoint) {
    this.endpoint = endpoint;
    endpoint.connectMail(frame => {
      if (frame.source === this.fleet.membership?.self.id) this.relay(frame);
    });
  }

  private relay(frame: MailFrame) {
    const view = this.fleet.membership;
    if (!view) return;
    if (frame.destination === view.self.id) this.endpoint?.receiveMail(frame);
    else this.fleet.connection(frame.destination)?.socket.send(mailPrefix + JSON.stringify(frame));
  }

  readonly websocket = {
    idleTimeout: 45,
    maxPayloadLength: frameLimit,
    backpressureLimit: frameLimit,
    closeOnBackpressureLimit: true,
    open: (socket: Socket) => {
      const { id } = socket.data;
      if (!this.fleet.attach(id, { socket, remote: new RemoteDevice(socket) })) return socket.close();
      socket.send("ready");
    },
    message: (socket: Socket, data: string | Buffer) => {
      const active = this.fleet.connection(socket.data.id);
      if (active?.socket !== socket || typeof data !== "string") return socket.close();
      if (!data.startsWith(mailPrefix)) return active.remote.message(data);
      const frame = readMail(data);
      if (frame?.source === socket.data.id) this.relay(frame);
    },
    close: (socket: Socket) => {
      const active = this.fleet.connection(socket.data.id);
      if (active?.socket !== socket) return;
      this.fleet.detach(socket.data.id, active);
      active.remote.close();
    },
  };

  connect(req: Request, upgrade: (id: string) => boolean) {
    if (req.headers.has("origin") || req.method !== "GET")
      return failure(403, "A same-owner Shepherd node is required.");
    const peer = this.source(req);
    if (peer instanceof Response) return peer;
    if (peer?.role !== "node")
      return failure(403, "A same-owner Shepherd node is required.");
    if (this.fleet.connection(peer.id)) return failure(409, "Device already connected.");
    if (!upgrade(peer.id)) return failure(400, "WebSocket required.");
  }

  async fetch(req: Request) {
    const path = new URL(req.url).pathname;
    if (req.method !== "GET" && !req.headers.has("origin")) return failure(403, "Browser origin required.");
    if (path === "/api/fleet") {
      if (req.method !== "GET") return failure(405, "Fleet membership is managed by Tailscale.");
      return Response.json(this.fleet.roster(), { headers: { "cache-control": "no-store" } });
    }
    const match = /^\/api\/fleet\/([A-Za-z0-9_-]{1,128})(\/.*)$/.exec(path);
    if (!match) return failure(404, "Unknown fleet route.");
    const device = this.fleet.connection(match[1]);
    return device ? device.remote.fetch(req, "/api" + match[2]) : failure(503, "Selected device is offline.");
  }
}
