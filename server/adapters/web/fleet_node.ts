import type { SurfaceAdapter, SurfaceAdapterContext } from "../../core/surface_api.js";
import type { FleetDiscovery, FleetView } from "../../ports/fleet.js";
import type { WebChatApi } from "./api.js";
import { NodeRequests } from "./fleet_transport.js";

export function discoverHub(view: FleetView | null) {
  const hubs = view?.peers.filter((peer) => peer.role === "hub");
  return hubs?.length === 1 ? hubs[0] : undefined;
}

export function fleetNode(
  context: SurfaceAdapterContext,
  api: Pick<WebChatApi, "fetch" | "dispose" | "presentSignal">,
  discovery: FleetDiscovery,
  dial = (url: string) => new WebSocket(url),
): SurfaceAdapter {
  let target = discoverHub(discovery.initial);
  let unwatch: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let socket: WebSocket | undefined;
  let requests: NodeRequests | undefined;
  let delay = 1000;

  function disconnect() {
    clearTimeout(retry);
    clearInterval(heartbeat);
    requests?.close();
    requests = undefined;
    const old = socket;
    socket = undefined;
    old?.close();
  }

  function reconnect() {
    context.reportHealth({ state: "degraded", detail: "Waiting for fleet hub connection" });
    retry = setTimeout(connect, delay);
    delay = Math.min(delay * 2, 15000);
  }

  function connect() {
    if (!target) {
      context.reportHealth({ state: "degraded", detail: "Waiting for one online shepherd-host owned by this Tailscale user" });
      return;
    }
    const { origin } = target;
    let ws: WebSocket;
    try {
      ws = dial(origin.replace(/^https:/, "wss:") + "/api/fleet/connect");
    } catch {
      reconnect();
      return;
    }
    socket = ws;
    const calls = new NodeRequests(ws, api, discovery.managedWorker);
    requests = calls;
    let last = Date.now();
    let ready = false;
    heartbeat = setInterval(() => {
      if (Date.now() - last > 35000) {
        disconnect();
        reconnect();
      } else if (ws.readyState === WebSocket.OPEN) ws.send("ping");
    }, 10000);
    ws.onmessage = (event) => {
      if (ws !== socket) return;
      last = Date.now();
      if (event.data === "disconnect") {
        ws.close();
        return;
      }
      if (event.data === "ready") {
        ready = true;
        delay = 1000;
        context.reportHealth({ state: "ready", detail: "connected to " + origin });
      } else if (ready && event.data !== "pong") void calls.message(event.data);
    };
    ws.onerror = () => {}; // The close event schedules a single retry.
    ws.onclose = () => {
      if (ws !== socket) return;
      disconnect();
      reconnect();
    };
  }

  return {
    async start() {
      context.reportHealth({ state: "degraded", detail: "Discovering fleet hub" });
      unwatch = discovery.watch((view) => {
        const next = discoverHub(view);
        if (next?.id === target?.id && next?.origin === target?.origin) return;
        disconnect();
        target = next;
        delay = 1000;
        connect();
      });
      connect();
    },
    presentSignal: async (signal) => api.presentSignal(signal),
    async stop() {
      unwatch?.();
      disconnect();
      api.dispose();
    },
  };
}
