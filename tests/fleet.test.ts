import { expect, test } from "bun:test";
import { createWebAdapter } from "../server/adapters/shared/browser_server";
import { NodeRequests, RemoteDevice } from "../server/adapters/web/fleet_transport";
import { FleetHub } from "../server/adapters/web/fleet_hub";
import { discoverHub, FleetCoordinator } from "../server/core/surface_api";
import { fleetNode } from "../server/adapters/web/fleet_node";
import type { FleetDiscovery, FleetView } from "../server/ports/fleet";
import { discovery, networkView, statusCommand } from "../server/infrastructure/tailscale";
import { fleetEnvironment } from "../server/runtime/fleet_environment";
import { webHarness } from "./helpers/web_harness";

const machine = (id: string, ip: string, name: string) => ({
  ID: id,
  DNSName: name + ".example.ts.net.",
  Online: true,
  UserID: 123,
  TailscaleIPs: [ip],
});
const phone = machine("phone", "100.65.0.1", "shepherd-host");
const laptop = machine("laptop", "100.65.0.2", "shepherd-laptop");
const operator = machine("control", "100.65.0.3", "control");
const status = { BackendState: "Running", MagicDNSSuffix: "example.ts.net", Self: phone, Peer: { laptop, operator } };
const seenByHub = networkView(status);
const seenByNode = networkView({ ...status, Self: laptop, Peer: { phone } });
const assets = async () => new Map([["/index.html", { body: new Uint8Array(), contentType: "text/html" }]]);

function watch(initial: FleetView) {
  let listener: (view: FleetView | null) => void = () => {};
  const source: FleetDiscovery = {
    initial,
    watch(update) {
      listener = update;
      return () => {
        listener = () => {};
      };
    },
  };
  return { source, set: (view: FleetView | null) => listener(view) };
}

test("coordination rejects duplicate workers and ignores stale closes after reconnection", () => {
  const network = watch(seenByHub);
  const closed: string[] = [];
  const fleet = new FleetCoordinator<string>(network.source, connection => closed.push(connection));
  expect(fleet.attach("control", "operator")).toBe(false);
  expect(fleet.attach("laptop", "first")).toBe(true);
  expect(fleet.attach("laptop", "duplicate")).toBe(false);
  const access = fleet.accessSignal("control");
  network.set(null);
  expect(access.aborted).toBe(true);
  expect(closed).toEqual(["first"]);
  expect(fleet.roster().devices).toEqual([]);
  expect(fleet.attach("laptop", "offline")).toBe(false);
  network.set(seenByHub);
  expect(fleet.attach("laptop", "second")).toBe(true);
  fleet.detach("laptop", "first");
  expect(fleet.connection("laptop")).toBe("second");
  expect(fleet.roster().devices).toEqual([{ id: "laptop", name: "shepherd-laptop" }]);
  fleet.dispose();
  expect(closed).toEqual(["first", "second"]);
});

test("Tailscale derives one role, discovers a unique live hub and ignores foreign or expired peers", () => {
  expect(seenByHub.self.role).toBe("hub");
  expect(seenByNode.self.role).toBe("node");
  expect(discoverHub(seenByNode)?.origin).toBe("https://shepherd-host.example.ts.net");
  for (const UserID of [0, -1, undefined, 1.5, Number.MAX_SAFE_INTEGER + 1])
    expect(() => networkView({ ...status, Self: { ...phone, UserID } })).toThrow("user identity");
  for (const change of [
    { Tags: ["tag:server"] },
    { DNSName: "control.example.ts.net." },
    { DNSName: "shepherd-.example.ts.net." },
  ])
    expect(() => networkView({ ...status, Self: { ...phone, ...change } })).toThrow("user-owned");
  for (const change of [
    { Online: false },
    { Expired: true },
    { InNetworkMap: false },
    { DNSName: "other.foreign.ts.net." },
    { UserID: 999 },
    { UserID: undefined },
    { ShareeNode: true },
    { Tags: ["tag:server"] },
    { DNSName: "shepherd-host-1.example.ts.net." },
  ]) {
    expect(discoverHub(networkView({ ...status, Self: laptop, Peer: { phone: { ...phone, ...change } } }))).toBeUndefined();
  }
  expect(discoverHub({ ...seenByNode, peers: [...seenByNode.peers, { ...seenByHub.self, id: "other" }] })).toBeUndefined();
  expect(statusCommand({}, "6.18-microsoft-standard-WSL2")[0]).toEndWith("tailscale.exe");
  expect(fleetEnvironment({ SHEPHERD_POLICY: "bypass", SHEPHERD_SURFACES: "discord" }, seenByNode)).toMatchObject({
    SHEPHERD_POLICY: "read_only",
    SHEPHERD_SURFACES: "web",
    SHEPHERD_SIGNAL_WEBHOOK_ENABLED: "false",
  });
  expect(fleetEnvironment({}, seenByHub).SHEPHERD_SURFACES).toBe("web");
});

test("discovery fails closed on identity and role changes or command failure", async () => {
  for (const read of [
    async () => seenByNode,
    async () => ({ ...seenByHub, owner: 456 }),
    async () => {
      throw Error("offline");
    },
    async () => ({ ...seenByHub, self: { ...seenByHub.self, id: "other" } }),
  ]) {
    const source = discovery(seenByHub, read, 1);
    const value = await new Promise((resolve) => {
      const stop = source.watch((view) => {
        stop();
        resolve(view);
      });
    });
    expect(value).toBeNull();
  }
});

test("active same-owner dashboard peers survive stale presence without admitting offline workers", () => {
  const active = { ...operator, Online: false, InNetworkMap: true, Active: true };
  const peers = (change: Partial<typeof active> & { Expired?: boolean; Tags?: string[]; ShareeNode?: boolean }) =>
    networkView({ ...status, Peer: { operator: { ...active, ...change } } }).peers;
  expect(peers({})).toEqual([expect.objectContaining({ id: operator.ID, role: null })]);
  for (const change of [
    { Active: false }, { InNetworkMap: false }, { Expired: true }, { UserID: 456 },
    { Tags: ["tag:other"] }, { ShareeNode: true }, { DNSName: laptop.DNSName }, { DNSName: phone.DNSName },
  ]) expect(peers(change)).toEqual([]);
});

test("Serve peer identity, not a claimed node ID, controls WebSocket and operator admission", () => {
  const membership = watch(seenByHub);
  const hub = new FleetHub(membership.source);
  const request = (ip: string, extra = {}) =>
    new Request(seenByHub.self.origin + "/api/fleet/connect", {
      headers: { "x-forwarded-for": ip, "x-forwarded-proto": "https", "x-node-id": "laptop", ...extra },
    });
  const denied = () => {
    throw Error("unexpected upgrade");
  };
  for (const ip of ["100.65.0.3", "100.65.0.4", "100.65.0.2, 100.65.0.3", ""]) {
    expect(hub.connect(request(ip), denied)?.status).toBe(403);
  }
  expect(hub.connect(request("100.65.0.2", { origin: seenByHub.self.origin }), denied)?.status).toBe(403);
  expect(hub.connect(request("100.65.0.2", { "x-forwarded-proto": "http" }), denied)?.status).toBe(403);
  expect(hub.authorize(request("100.65.0.2"))).toBeInstanceOf(Request);
  expect(hub.authorize(request("100.65.0.4"))).toBeNull();
  expect(hub.authorize(request("100.65.0.3"))).toBeInstanceOf(Request);
  expect(hub.authorize(new Request("http://127.0.0.1/"))).toBeInstanceOf(Request);
  const stream = hub.authorize(
    new Request(seenByHub.self.origin + "/api/swarms/events", {
      headers: request("100.65.0.3").headers,
    }),
  );
  expect(stream?.signal.aborted).toBe(false);
  membership.set(
    networkView({ ...status, Peer: { laptop: { ...laptop, UserID: 456 }, operator: { ...operator, UserID: 456 } } }),
  );
  expect(hub.connect(request("100.65.0.2"), denied)?.status).toBe(403);
  expect(hub.authorize(request("100.65.0.2"))).toBeNull();
  expect(stream?.signal.aborted).toBe(true);
  membership.set(null);
  expect(hub.authorize(request("100.65.0.3"))).toBeNull();
  hub.dispose();
});

test("headless node routes conversation, streams, steering, disappears and rediscovers", async () => {
  const local = webHarness(),
    remote = webHarness();
  const membership = watch(seenByHub),
    network = watch(seenByNode);
  const hub = new FleetHub(membership.source);
  const adapter = createWebAdapter(
    local.context,
    { ...local.config, origins: [seenByHub.self.origin], port: 0 },
    undefined,
    assets,
    {
      extension: hub,
    },
  );
  let node;
  try {
    await adapter.start();
    const origin = adapter.url()!;
    const call = (path: string, data?: unknown, signal?: AbortSignal) =>
      fetch(origin + "/api/fleet" + path, {
        method: data ? "POST" : "GET",
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(data),
        signal,
      });
    expect((await (await call("")).json()).hostName).toBe("shepherd-host");
    const roster = async () => (await (await call("")).json()).devices;
    async function waitForNode() {
      for (let i = 0; i < 60 && !(await roster()).length; i++) await Bun.sleep(25);
      expect(await roster()).toEqual([{ name: "shepherd-laptop", id: "laptop" }]);
    }
    const prefix = "/laptop";
    expect((await call(prefix + "/conversations", { project: "~" })).status).toBe(503);
    expect(
      (
        await fetch(origin + "/api/threads", {
          headers: { host: "shepherd-host.example.ts.net", "x-forwarded-for": "100.65.0.4", "x-forwarded-proto": "https" },
        })
      ).status,
    ).toBe(403);
    const urls: string[] = [];
    node = fleetNode(remote.context, remote.api, network.source, false, (url) => {
      urls.push(url);
      return new WebSocket(origin.replace("http:", "ws:") + "/api/fleet/connect", {
        headers: { Host: "shepherd-host.example.ts.net", "x-forwarded-proto": "https", "x-forwarded-for": "100.65.0.2" },
      });
    });
    await node.start();
    await waitForNode();
    expect(urls).toEqual(["wss://shepherd-host.example.ts.net/api/fleet/connect"]);
    expect((await (await call(prefix + "/host")).json()).available).toBe(false);
    expect((await call(prefix + "/host/actions", { requestId: "test", action: "restart" })).status).toBe(403);
    expect((await call(prefix + "/host/battery")).status).toBe(403);
    expect((await call(prefix + "/limits/reset", {})).status).toBe(403);
    const created = await call(prefix + "/conversations", { project: "~" });
    expect(created.status).toBe(201);
    const conversation = await created.json();
    const path = prefix + "/conversations/" + conversation.id;
    const abort = new AbortController();
    const stream = await call(path + "/events", undefined, abort.signal);
    const reader = stream.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(": connected");
    expect((await call(path + "/messages", { text: "hello" })).status).toBe(200);
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("turn.started");
    expect((await call(path + "/messages", { text: "steer" })).status).toBe(200);
    expect(remote.calls).toContain("steer:" + conversation.threadId);
    expect(local.calls).not.toContain("create");
    abort.abort();
    await reader.cancel().catch(() => {});
    membership.set(networkView({ ...status, Peer: { laptop: { ...laptop, UserID: 456 } } }));
    expect(await roster()).toEqual([]);
    expect((await call(path + "/messages", { text: "never" })).status).toBe(503);
    network.set(null);
    membership.set(seenByHub);
    network.set(seenByNode);
    await waitForNode();
    await adapter.stop();
  } finally {
    await node?.stop();
    await adapter.stop();
    local.api.dispose();
    remote.api.dispose();
  }
}, 15000);

test("remote lifecycle requires local supervision, targets only the worker and never replays requests", async () => {
  const operations: string[] = [];
  const worker = webHarness({
    runningCommit: async () => "worker-commit",
    deploymentStatus: async () => ({ deployedCommit: "worker-commit", matchingRemoteRefs: [], deploymentInProgress: false }),
    restart: async () => { operations.push("restart"); return { type: "restart-requested", action: "restart" }; },
    deploy: async ({ target }) => {
      operations.push(target?.kind === "branch" ? target.branch : "main");
      return { type: "deployment-failed", action: "deploy", message: "test validation" };
    },
  });
  const remote = new RemoteDevice({ send: frame => { void requests.message(frame); }, close() {} });
  const link = { send: (frame: string) => remote.message(frame), close() {} };
  let requests = new NodeRequests(link, worker.api);
  const call = (path: string, data?: unknown) => remote.fetch(new Request("http://localhost" + path, data ? {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data),
  } : {}), path);
  const deploy = { requestId: "one", action: "deploy", branch: "feature/fleet" };
  try {
    expect((await (await call("/api/host")).json()).available).toBe(false);
    expect((await call("/api/host/actions", deploy)).status).toBe(403);
    requests.close();
    requests = new NodeRequests(link, worker.api, true);
    expect(await (await call("/api/host")).json()).toMatchObject({ runningCommit: "worker-commit", available: true });
    expect((await call("/api/host/actions", { ...deploy, branch: "--bad" })).status).toBe(400);
    expect((await call("/api/host/actions", deploy)).status).toBe(202);
    expect((await call("/api/host/actions", deploy)).status).toBe(202);
    for (let i = 0; i < 50 && !operations.length; i++) await Bun.sleep(5);
    expect(operations).toEqual(["feature/fleet"]);
    expect((await call("/api/host/actions", { requestId: "two", action: "restart" })).status).toBe(202);
    for (let i = 0; i < 50 && operations.length < 2; i++) await Bun.sleep(5);
    expect(operations).toEqual(["feature/fleet", "restart"]);
    expect((await call("/api/limits/reset", {})).status).toBe(403);
  } finally { requests.close(); remote.close(); worker.api.dispose(); }
});
