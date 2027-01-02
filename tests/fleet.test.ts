import { expect, test } from "bun:test";
import { createWebAdapter } from "../server/adapters/shared/browser_server";
import { NodeRequests, RemoteDevice } from "../server/adapters/web/fleet_transport";
import { FleetHub } from "../server/adapters/web/fleet_hub";
import { discoverHub, FleetCoordinator } from "../server/core/surface_api";
import { fleetNode } from "../server/adapters/web/fleet_node";
import type { FleetDiscovery, FleetView } from "../server/ports/fleet";
import { discovery, networkView, statusCommand } from "../server/infrastructure/tailscale";
import { scopedThreadId } from "../server/runtime/provider_thread_identity";
import { readProviderDefaults } from "../server/config/provider_defaults";
import { POLICY_PRESETS } from "../shared/protocol/execution_policy";
import { fleetEnvironment } from "../server/runtime/fleet_environment";
import { webHarness } from "./helpers/web_harness";

const machine = (id: string, ip: string, name: string) => ({
  ID: id,
  DNSName: name + ".example.ts.net.",
  Online: true,
  InNetworkMap: true,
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
  let listener: Parameters<FleetDiscovery["watch"]>[0] = () => {};
  const source: FleetDiscovery = {
    initial,
    watch(update) {
      listener = update;
      return () => {
        listener = () => {};
      };
    },
  };
  return { source, set: (...args: Parameters<typeof listener>) => listener(...args) };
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
    { Expired: true },
    { KeyExpiry: "2020-01-01T00:00:00Z" },
    { KeyExpiry: "invalid" },
    { InNetworkMap: false },
    { InNetworkMap: undefined },
    { DNSName: "shepherd-.example.ts.net." },
  ])
    expect(() => networkView({ ...status, Self: { ...phone, ...change } })).toThrow("user-owned");
  for (const change of [
    { Online: false },
    { KeyExpiry: "2020-01-01T00:00:00Z" },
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
});

test("workers default to read-only and honor every explicit local policy through normal validation", () => {
  const policy = (value?: string, view = seenByNode) =>
    readProviderDefaults(fleetEnvironment({ SHEPHERD_POLICY: value }, view)).policy;
  for (const value of [undefined, "", "  "]) expect(policy(value)).toEqual(POLICY_PRESETS.read_only);
  for (const [preset, expected] of Object.entries(POLICY_PRESETS)) expect(policy(preset)).toEqual(expected);
  expect(policy(" workspace ")).toEqual(POLICY_PRESETS.workspace);
  expect(policy("provider_default")).toBeNull();
  expect(() => policy("unknown")).toThrow("SHEPHERD_POLICY must be one of");
  expect(policy(undefined, seenByHub)).toBeNull();
  expect(policy("bypass", seenByHub)).toEqual(POLICY_PRESETS.bypass);
  expect(fleetEnvironment({ SHEPHERD_SURFACES: "discord" }, seenByNode)).toMatchObject({
    SHEPHERD_POLICY: "read_only",
    SHEPHERD_SURFACES: "web",
    SHEPHERD_SIGNAL_WEBHOOK_ENABLED: "false",
  });
  expect(fleetEnvironment({}, seenByHub).SHEPHERD_SURFACES).toBe("web");
});

const pollGap = { Online: false, Active: false, InNetworkMap: true };
const duringGap = networkView({ ...status, Self: { ...phone, ...pollGap } });

test("a local control poll gap preserves the mapped hub and worker, including inactive Self", () => {
  expect(duringGap).toEqual(seenByHub);
  expect(networkView({ ...status, Self: { ...laptop, ...pollGap }, Peer: { phone } })).toEqual(seenByNode);
});

test("discovery distinguishes explicit identity loss from unavailable status", async () => {
  const cases: [() => FleetView, string][] = [
    [() => ({ ...seenByHub, owner: 456 }), "denied"],
    [() => ({ ...seenByHub, self: { ...seenByHub.self, id: "other" } }), "denied"],
    [() => ({ ...seenByHub, self: { ...seenByHub.self, role: "node" } }), "denied"],
    [() => ({ ...seenByHub, self: { ...seenByHub.self, origin: "https://shepherd-host.other.ts.net" } }), "denied"],
    [() => networkView({ ...status, BackendState: "NeedsLogin" }), "denied"],
    [() => networkView({ ...status, Self: { ...phone, ...pollGap, Expired: true } }), "denied"],
    [() => networkView({ ...status, BackendState: "Stopped" }), "unavailable"],
    [() => networkView({ ...status, BackendState: "Starting" }), "unavailable"],
    [() => networkView({ ...status, Self: undefined }), "unavailable"],
  ];
  for (const [read, expected] of cases) {
    const source = discovery(seenByHub, async () => read(), 1, () => {});
    const value = await new Promise(resolve => {
      const stop = source.watch((view, failure) => {
        stop();
        resolve([view, failure]);
      });
    });
    expect(value).toEqual([null, expected]);
  }
});

test("failed polls never reuse membership, rate limit safe warnings and recover automatically", async () => {
  const logs: string[] = [];
  let reads = 0;
  const source = discovery(seenByHub, async () => {
    reads++;
    if (reads <= 3) throw Error("private CLI output");
    return duringGap;
  }, 1, message => logs.push(message));
  const results: unknown[] = [];
  await new Promise<void>(resolve => {
    const stop = source.watch((view, failure) => {
      results.push(view ?? failure);
      if (results.length === 5) { stop(); resolve(); }
    });
  });
  expect(results).toEqual(["unavailable", "unavailable", "unavailable", seenByHub, seenByHub]);
  expect(logs).toHaveLength(2);
  expect(logs[0]).toContain("status read failed");
  expect(logs[0]).not.toContain("private");
  expect(logs[1]).toContain("recovered");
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
  if (!(stream instanceof Request)) throw Error("Expected authorized stream");
  membership.set(duringGap);
  expect(stream.signal.aborted).toBe(false);
  membership.set(
    networkView({ ...status, Peer: { laptop: { ...laptop, UserID: 456 }, operator: { ...operator, UserID: 456 } } }),
  );
  expect(hub.connect(request("100.65.0.2"), denied)?.status).toBe(403);
  expect(hub.authorize(request("100.65.0.2"))).toBeNull();
  expect(stream.signal.aborted).toBe(true);
  for (const removed of [true, false]) {
    membership.set(seenByHub);
    const fresh = hub.authorize(new Request(stream.url, { headers: stream.headers }));
    if (!(fresh instanceof Request)) throw Error("Expected fresh stream");
    expect(fresh.signal.aborted).toBe(false);
    if (removed) membership.set(networkView({ ...status, Peer: { laptop } }));
    else membership.set(null, "unavailable");
    expect(fresh.signal.aborted).toBe(true);
    expect(hub.authorize(request("100.65.0.4, 100.65.0.3"))).toBeNull();
  }
  expect(hub.connect(request("100.65.0.2"), denied)?.status).toBe(503);
  expect(hub.connect(request("100.65.0.2", { origin: seenByHub.self.origin }), denied)?.status).toBe(403);
  membership.set(null, "denied");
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
    const forwarded = { host: "shepherd-host.example.ts.net", "x-forwarded-for": "100.65.0.3", "x-forwarded-proto": "https" };
    const dashboard = () => fetch(origin + "/api/fleet", { headers: forwarded });
    expect((await dashboard()).status).toBe(200);
    membership.set(null, "unavailable");
    const unavailable = await dashboard();
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("retry-after")).toBe("10");
    expect(unavailable.headers.get("cache-control")).toBe("no-store");
    expect((await unavailable.json()).error.code).toBe("fleet_unavailable");
    const navigation = await fetch(origin, { headers: { ...forwarded, accept: "text/html" } });
    expect(navigation.status).toBe(503);
    expect(await navigation.text()).toContain('http-equiv="refresh"');
    const write = await fetch(origin + "/api/conversations", {
      method: "POST", headers: { ...forwarded, origin: seenByHub.self.origin, accept: "text/html" },
    });
    expect(write.status).toBe(503);
    expect((await write.json()).error.code).toBe("fleet_unavailable");
    expect((await fetch(origin, { headers: { ...forwarded, origin: "https://unknown.example" } })).status).toBe(403);
    expect((await fetch(origin, { headers: { ...forwarded, "x-forwarded-proto": "http" } })).status).toBe(403);
    expect((await fetch(origin)).status).toBe(200);
    membership.set(null, "denied");
    expect((await dashboard()).status).toBe(403);
    membership.set(seenByHub);
    expect((await dashboard()).status).toBe(200);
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
    const archived = scopedThreadId("antigravity", crypto.randomUUID());
    const restored: string[] = [];
    Object.assign(remote.application.conversation, {
      async unarchiveThread(id: string) { restored.push(id); return { ok: true }; },
    });
    expect((await call(prefix + "/threads/" + encodeURIComponent(archived) + "/unarchive", {})).status).toBe(200);
    expect(restored).toEqual([archived]);
    const override = await call(prefix + "/conversations", { project: "~", policy: POLICY_PRESETS.bypass });
    expect(override.status).toBe(400);
    expect(remote.calls).not.toContain("create");
    const created = await call(prefix + "/conversations", { project: "~" });
    expect(created.status).toBe(201);
    const conversation = await created.json();
    const path = prefix + "/conversations/" + conversation.id;
    const abort = new AbortController();
    const stream = await call(path + "/events", undefined, abort.signal);
    const reader = stream.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain(": connected");
    membership.set(duringGap);
    network.set(networkView({ ...status, Self: { ...laptop, ...pollGap }, Peer: { phone } }));
    expect(urls).toHaveLength(1);
    expect((await call(path + "/messages", { text: "hello" })).status).toBe(200);
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("turn.started");
    expect((await call(path + "/messages", { text: "steer" })).status).toBe(200);
    expect(remote.calls).toContain("steer:" + conversation.threadId);
    expect(local.calls).not.toContain("create");
    const operations = () => remote.calls.filter(call => !call.startsWith("health:"));
    const calls = operations();
    membership.set(null, "unavailable");
    network.set(null, "unavailable");
    expect(await roster()).toEqual([]);
    expect((await call(path + "/messages", { text: "never" })).status).toBe(503);
    membership.set(seenByHub);
    network.set(seenByNode);
    await waitForNode();
    expect(operations()).toEqual(calls);
    expect((await (await call(prefix + "/conversations")).json()).conversations[0].id).toBe(conversation.id);
    abort.abort();
    await reader.cancel().catch(() => {});
    membership.set(networkView({ ...status, Peer: { laptop: { ...laptop, UserID: 456 } } }));
    expect(await roster()).toEqual([]);
    expect((await call(path + "/messages", { text: "never" })).status).toBe(503);
    network.set(null);
    membership.set(seenByHub);
    network.set(seenByNode);
    await waitForNode();
    // A restart can arrive while a browser is still streaming through Fleet.
    const active = await call(path + "/events");
    const open = active.body!.getReader();
    try {
      expect(new TextDecoder().decode((await open.read()).value)).toContain(": connected");
      await adapter.stop();
      expect(adapter.url()).toBeNull();
    } finally { await open.cancel().catch(() => {}); }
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

test("Fleet mail relays between nodes and the hub over real sockets, binding each source to its connection", async () => {
  const desktop = machine("desktop", "100.65.0.4", "shepherd-desktop");
  const machines = { phone, laptop, desktop };
  const membership = (self: typeof phone) => watch(networkView({ ...status, Self: self, Peer: machines }));
  const hubView = membership(phone);
  const local = webHarness();
  const hub = new FleetHub(hubView.source);
  const server = createWebAdapter(local.context, { ...local.config, origins: [seenByHub.self.origin], port: 0 }, undefined, assets, { extension: hub });
  type Frame = import("../server/ports/agent_mail.js").MailFrame;
  const received: Frame[] = [];
  let sendHub!: (frame: Frame) => void;
  hub.bindMail({ connectMail: send => { sendHub = send; }, receiveMail: frame => received.push(frame) });
  const nodes: ReturnType<typeof fleetNode>[] = [];
  const wait = async (condition: () => boolean) => {
    for (let i = 0; i < 80 && !condition(); i++) await Bun.sleep(20);
    expect(condition()).toBe(true);
  };
  async function connect(self: typeof phone) {
    const h = webHarness();
    let socket!: WebSocket;
    let send: ((frame: Frame) => void) | undefined;
    const inbox: Frame[] = [];
    const node = fleetNode(h.context, Object.assign(h.api, {
      receiveMail: (frame: Frame) => inbox.push(frame),
      connectMail: (fn: (frame: Frame) => void) => { send = fn; },
    }), membership(self).source, false, () => {
      socket = new WebSocket(server.url()!.replace("http:", "ws:") + "/api/fleet/connect", {
        headers: { Host: "shepherd-host.example.ts.net", "x-forwarded-proto": "https", "x-forwarded-for": self.TailscaleIPs[0]! },
      });
      return socket;
    });
    nodes.push(node);
    await node.start();
    await wait(() => !!send);
    return { send: send!, socket, inbox };
  }
  try {
    await server.start();
    const a = await connect(laptop), b = await connect(desktop);
    const frame: Frame = { source: "laptop", destination: "desktop", linkId: "link:" + crypto.randomUUID(),
      id: crypto.randomUUID(), event: { kind: "accept" } };
    a.socket.send("shepherd-mail-v1:" + JSON.stringify({ ...frame, source: "phone" }));
    a.send(frame);
    await wait(() => b.inbox.length > 0);
    expect(b.inbox).toEqual([frame]);
    expect(received).toEqual([]);
    b.send({ ...frame, source: "desktop", destination: "phone" });
    await wait(() => received.length === 1);
    sendHub({ ...frame, source: "phone", destination: "laptop" });
    await wait(() => a.inbox.length === 1);
    expect(a.inbox[0]?.source).toBe("phone");
    hubView.set(null);
    sendHub({ ...frame, source: "phone", destination: "laptop" });
    await Bun.sleep(30);
    expect(a.inbox).toHaveLength(1);
  } finally {
    for (const node of nodes) await node.stop();
    await server.stop();
    local.api.dispose();
  }
}, 10000);
