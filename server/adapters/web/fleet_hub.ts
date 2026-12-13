import { isIP } from "node:net";
import type { FleetDiscovery, FleetPeer, FleetView } from "../../ports/fleet.js";
import { RemoteDevice, failure, frameLimit, type Link } from "./fleet_transport.js";

type Socket = Link & { terminate(): void; data: { id: string } };
type Connection = { socket: Socket; remote: RemoteDevice };

export class FleetHub {
  private view: FleetView | null;
  private readonly connected = new Map<string, Connection>();
  private readonly streams = new Map<string, AbortController>();
  private readonly unwatch: () => void;

  constructor(discovery: FleetDiscovery) {
    this.view = discovery.initial;
    this.unwatch = discovery.watch((view) => {
      this.view = view;
      for (const [id, controller] of this.streams) {
        if (view?.self.id === id || view?.peers.some((p) => p.id === id && p.operator)) continue;
        controller.abort();
        this.streams.delete(id);
      }
      for (const id of this.connected.keys()) if (!this.node(id)) this.disconnect(id);
    });
  }

  private node(id: string) {
    return this.view?.peers.find((peer) => peer.id === id && peer.role === "node");
  }

  // This listener must be loopback-only, directly behind private Tailscale Serve.
  // Serve replaces X-Forwarded-For with the authenticated peer's single address.
  private source(req: Request): FleetPeer | undefined {
    const view = this.view;
    const ip = req.headers.get("x-forwarded-for");
    if (
      !view ||
      !ip ||
      !isIP(ip) ||
      req.headers.get("x-forwarded-proto") !== "https" ||
      new URL(req.url).host !== new URL(view.self.origin).host
    )
      return;
    if (view.self.addresses.includes(ip)) return view.self;
    return view.peers.find((peer) => peer.addresses.includes(ip));
  }

  authorize(req: Request): Request | null {
    const hostname = new URL(req.url).hostname;
    if (hostname === "127.0.0.1" || hostname === "localhost")
      return !req.headers.has("x-forwarded-for") && !req.headers.has("x-forwarded-proto") ? req : null;
    const peer = this.source(req);
    if (!peer || (peer.id !== this.view?.self.id && !peer.operator)) return null;
    // Event streams outlive the access check on the initial HTTP request.
    if (req.method !== "GET" || !new URL(req.url).pathname.endsWith("/events")) return req;
    const controller = this.streams.get(peer.id) ?? new AbortController();
    this.streams.set(peer.id, controller);
    return new Request(req, { signal: AbortSignal.any([req.signal, controller.signal]) });
  }

  private disconnect(id: string) {
    const active = this.connected.get(id);
    this.connected.delete(id);
    active?.remote.close();
    if (active) {
      // Detach first. Bun 1.3.14 leaks its pending socket count on a
      // server-initiated close, so let cooperative peers close first.
      active.socket.send("disconnect");
      setTimeout(() => active.socket.terminate(), 1500).unref();
    }
  }

  dispose() {
    this.unwatch();
    this.view = null;
    for (const controller of this.streams.values()) controller.abort();
    this.streams.clear();
    for (const id of this.connected.keys()) this.disconnect(id);
  }

  readonly websocket = {
    idleTimeout: 45,
    maxPayloadLength: frameLimit,
    backpressureLimit: frameLimit,
    closeOnBackpressureLimit: true,
    open: (socket: Socket) => {
      const { id } = socket.data;
      if (!this.node(id) || this.connected.has(id)) return socket.close();
      this.connected.set(id, { socket, remote: new RemoteDevice(socket) });
      socket.send("ready");
    },
    message: (socket: Socket, data: string | Buffer) => {
      const active = this.connected.get(socket.data.id);
      if (active?.socket === socket && typeof data === "string") active.remote.message(data);
      else socket.close();
    },
    close: (socket: Socket) => {
      const active = this.connected.get(socket.data.id);
      if (active?.socket !== socket) return;
      this.connected.delete(socket.data.id);
      active.remote.close();
    },
  };

  connect(req: Request, upgrade: (id: string) => boolean) {
    const peer = this.source(req);
    if (!peer || peer.role !== "node" || req.headers.has("origin") || req.method !== "GET")
      return failure(403, "Tagged node required.");
    if (this.connected.has(peer.id)) return failure(409, "Device already connected.");
    if (!upgrade(peer.id)) return failure(400, "WebSocket required.");
  }

  async fetch(req: Request) {
    const path = new URL(req.url).pathname;
    if (req.method !== "GET" && !req.headers.has("origin")) return failure(403, "Browser origin required.");
    if (path === "/api/fleet") {
      if (req.method !== "GET") return failure(405, "Fleet membership is managed by Tailscale.");
      const devices = [...this.connected.keys()].map((id) => ({ id, name: this.node(id)!.name }));
      return Response.json({ devices }, { headers: { "cache-control": "no-store" } });
    }
    const match = /^\/api\/fleet\/([A-Za-z0-9_-]{1,128})(\/.*)$/.exec(path);
    if (!match) return failure(404, "Unknown fleet route.");
    const device = this.connected.get(match[1]);
    return device ? device.remote.fetch(req, "/api" + match[2]) : failure(503, "Selected device is offline.");
  }
}
