import { ApplicationActionError } from "../server/core/common/action_error.js";
import { expect, test } from "bun:test";
import { webHarness } from "./helpers/web_harness.js";
import { readWebConfig } from "../server/adapters/shared/browser_config.js";

test("web configuration requires exact safe origins and a valid port", () => {
  for (const origin of ["*", "null", "http://remote.test", "https://site.test/path", "https://user:pass@site.test", "https://*.test"]) {
    expect(() => readWebConfig({ SHEPHERD_WEB_ORIGINS: origin })).toThrow("ORIGINS");
  }
  for (const port of ["0", "65536", "no", "1.5"]) expect(() => readWebConfig({ SHEPHERD_WEB_PORT: port })).toThrow("PORT");
  expect(readWebConfig({ SHEPHERD_WEB_ORIGINS: "http://localhost:3000" })).toMatchObject({ hostname: "127.0.0.1", port: 8788 });
});

test("private network clients can use the API without credentials", async () => {
  const h = webHarness();
  try {
    for (const path of ["/health", "/threads", "/conversations"]) {
      const response = await h.request(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.has("www-authenticate")).toBe(false);
    }
    expect((await h.request("/conversations", "POST", { project: "~" })).status).toBe(201);
  } finally { h.api.dispose(); }
});

test("browser origin and preflight rules reject unapproved cross-origin access", async () => {
  const h = webHarness();
  try {
    expect((await h.request("/health", "GET", undefined, { origin: "https://evil.test" })).status).toBe(403);
    expect((await h.request("/conversations", "POST", { project: "~" }, { origin: "https://evil.test" })).status).toBe(403);
    expect((await h.request("/health", "GET", undefined, { origin: "null" })).status).toBe(403);
    expect(h.calls).toEqual([]);
    const allowed = await h.request("/health", "GET", undefined, { origin: "https://ui.example.test" });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://ui.example.test");
    expect(allowed.headers.has("access-control-allow-credentials")).toBe(false);
    const preflight = await h.request("/conversations", "OPTIONS", undefined, { origin: "https://ui.example.test", "access-control-request-method": "POST", "access-control-request-headers": "content-type" });
    expect(preflight.status).toBe(204);
    expect((await h.request("/conversations", "OPTIONS", undefined, { origin: "https://ui.example.test", "access-control-request-method": "POST", "access-control-request-headers": "x-unsupported" })).status).toBe(403);
  } finally { h.api.dispose(); }
});

test("create, resume, list, send/steer, history, interrupt and detach use shared ports", async () => {
  const h = webHarness();
  try {
    const conversation = await h.create();
    const path = `/conversations/${conversation.id}`;
    expect((await (await h.request("/conversations")).json()).conversations).toEqual([conversation]);
    expect((await (await h.request(path)).json()).state.threadId).toBe(conversation.threadId);
    expect((await (await h.request(`${path}/messages`, "POST", { text: "hello" })).json()).type).toBe("submit");
    expect((await (await h.request("/conversations")).json()).conversations[0].activity).toBe("running");
    expect((await (await h.request(`${path}/messages`, "POST", { text: "follow up" })).json()).type).toBe("steer");
    expect((await h.request(`${path}/interrupt`, "POST", {})).status).toBe(200);
    expect(h.active.get(conversation.threadId)).toBeNull();
    expect((await (await h.request("/conversations")).json()).conversations[0].activity).toBe(undefined);
    expect((await h.request(`${path}/turns?limit=10`)).status).toBe(200);
    expect((await h.request("/threads?limit=10")).status).toBe(200);
    expect((await h.request(path, "DELETE")).status).toBe(200);
    expect((await h.request(path)).status).toBe(404);
    expect(h.bindings.size).toBe(0);
    expect((await h.create({ project: "~", threadId: "stored" })).threadId).toBe("stored");
    expect(h.calls).toContain("resume");
  } finally { h.api.dispose(); }
});

test("exclusive thread conflicts clean provisional web state", async () => {
  const h = webHarness();
  try {
    const response = await h.request("/conversations", "POST", { project: "~", threadId: "discord-thread" });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("thread_in_use");
    expect((await (await h.request("/conversations")).json()).conversations).toEqual([]);
    expect(h.calls.some((s) => s.startsWith("dispose:"))).toBe(true);
  } finally { h.api.dispose(); }
});

test("approval choices are validated without consuming invalid requests; duplicate decisions conflict", async () => {
  const h = webHarness();
  try {
    const c = await h.create(); const path = `/conversations/${c.id}/approvals`;
    const approval = h.approvals.create({ approvalId: "approval:1", kind: "permission", activity: { kind: "command", command: "Allow?", cwd: null }, reason: null, choices: [{ value: "accept", label: "Accept", intent: "allow" }] }, { threadId: c.threadId, sessionId: "session" });
    expect((await (await h.request(path)).json()).approvals[0].status).toBe("pending");
    expect((await (await h.request("/conversations")).json()).conversations[0].activity).toBe("review");
    expect((await h.request(`${path}/${approval.approvalId}`, "POST", { decision: "bogus" })).status).toBe(400);
    expect(h.approvals.listByThread(c.threadId)[0]!.status).toBe("pending");
    expect((await h.request(`${path}/${approval.approvalId}`, "POST", { decision: "accept" })).status).toBe(200);
    expect((await h.request(`${path}/${approval.approvalId}`, "POST", { decision: "accept" })).status).toBe(409);
    expect((await h.request(`${path}/unknown`, "POST", { decision: "accept" })).status).toBe(404);
  } finally { h.api.dispose(); }
});

test("malformed requests and oversized bodies never invoke conversation creation", async () => {
  const h = webHarness();
  try {
    for (const data of [null, [], {}, { project: "" }, { project: "~", sandbox: "unrestricted" }, { project: "~", threadId: " stored " }, { threadId: "stored\u0000" }]) {
      expect((await h.request("/conversations", "POST", data)).status).toBe(400);
    }
    expect((await h.request("/conversations", "POST", { project: "~" }, { "content-type": "text/plain" })).status).toBe(415);
    expect((await h.request("/conversations", "POST", { project: "x".repeat(70_000) })).status).toBe(413);
    const invalid = await h.api.fetch(new Request("http://localhost/api/conversations", { method: "POST", headers: { "content-type": "application/json" }, body: "{" }));
    expect(invalid.status).toBe(400);
    expect(h.calls).toEqual([]);
    expect((await h.request("/threads?limit=101")).status).toBe(400);
  } finally { h.api.dispose(); }
});

test("simultaneous mutations conflict rather than duplicating a turn", async () => {
  const h = webHarness();
  try {
    const c = await h.create();
    let release!: () => void; let entered!: () => void;
    const entry = new Promise<void>((resolve) => { entered = resolve; });
    h.context.ingress.submitTurn = async () => { entered(); await new Promise<void>((resolve) => { release = resolve; }); return { ok: true, turnId: "turn" }; };
    const first = h.request(`/conversations/${c.id}/messages`, "POST", { text: "one" });
    await entry;
    expect((await h.request(`/conversations/${c.id}/messages`, "POST", { text: "two" })).status).toBe(409);
    release(); expect((await first).status).toBe(200);
  } finally { h.api.dispose(); }
});

test("shutdown during project preparation does not create a thread or retain navigation state", async () => {
  const h = webHarness();
  let release!: () => void; let entered!: () => void;
  const entry = new Promise<void>((resolve) => { entered = resolve; });
  h.application.setSurfaceProject = async () => { entered(); await new Promise<void>((resolve) => { release = resolve; }); return { repoSlug: "~" }; };
  const pending = h.request("/conversations", "POST", { project: "~" });
  await entry;
  h.abort.abort(); h.api.dispose(); release();
  expect((await pending).status).toBe(503);
  expect(h.calls).not.toContain("create");
  expect(h.bindings.size).toBe(0);
});

test("conversation navigation is bounded and slots are released on detach", async () => {
  const h = webHarness();
  try {
    const first = await h.create();
    for (let i = 1; i < 32; i++) await h.create();
    expect((await h.request("/conversations", "POST", { project: "~" })).status).toBe(429);
    await h.request(`/conversations/${first.id}`, "DELETE");
    expect((await h.request("/conversations", "POST", { project: "~" })).status).toBe(201);
  } finally { h.api.dispose(); }
});

test("cleanup attempts every conversation even when one binding release fails", async () => {
  const h = webHarness();
  const first = await h.create();
  const second = await h.create();
  const released: string[] = [];
  const dispose = h.application.disposeSurface;
  h.application.disposeSurface = (id) => {
    released.push(id);
    dispose(id);
    if (id === first.id) throw new Error("release failed");
  };
  expect(() => h.api.dispose()).toThrow("cleanup failed");
  expect(released).toEqual([first.id, second.id]);
  expect(h.bindings.size).toBe(0);
  h.api.dispose();
});


test("resume needs only a thread ID and ignores legacy project overrides", async () => {
  const h = webHarness();
  try {
    const resumed = await h.create({ threadId: "stored", project: "owner/wrong-project" });
    expect(resumed.project).toBe("/saved/workspace");
    expect(h.calls.some((call) => call.startsWith("project:"))).toBe(false);
    await h.request(`/conversations/${resumed.id}`, "DELETE");
    expect((await h.create({ threadId: "stored" })).threadId).toBe("stored");
    expect((await h.request("/conversations", "POST", {})).status).toBe(400);
  } finally { h.api.dispose(); }
});


test("missing saved workspace returns a recoverable error and releases the web handle", async () => {
  const h = webHarness();
  h.application.switchSurfaceThread = async () => { throw new ApplicationActionError({ code: "workspace_unavailable" }); };
  try {
    const response = await h.request("/conversations", "POST", { threadId: "stored" });
    expect(response.status).toBe(409);
    expect((await response.json()).error.code).toBe("workspace_unavailable");
    expect((await (await h.request("/conversations")).json()).conversations).toEqual([]);
    expect(h.calls.some((call) => call.startsWith("dispose:"))).toBe(true);
  } finally { h.api.dispose(); }
});


test("stored conversation pages explicitly use most recently updated first", async () => {
  const h = webHarness(); const requests: unknown[] = [];
  h.application.conversation.listStoredThreads = async (request) => { requests.push(request); return { threads: [], nextCursor: null, backwardsCursor: null }; };
  try {
    expect((await h.request("/threads?limit=30&archived=false")).status).toBe(200);
    expect((await h.request("/threads?limit=30&cursor=next&archived=true")).status).toBe(200);
    expect(requests).toEqual([
      { limit: 30, archived: false, sortKey: "updated_at", sortDirection: "desc" },
      { limit: 30, cursor: "next", archived: true, sortKey: "updated_at", sortDirection: "desc" },
    ]);
  } finally { h.api.dispose(); }
});


test("conversation creation passes the provider and rejects provider changes on resume", async () => {
  const h = webHarness(); const providers: unknown[] = [];
  const create = h.application.createSurfaceThread;
  h.application.createSurfaceThread = async (id: string, provider?: string) => { providers.push(provider); return create(id); };
  try {
    expect((await h.request("/conversations", "POST", { project: "~", provider: "fixture" })).status).toBe(201);
    expect(providers).toEqual(["fixture"]);
    expect((await h.request("/conversations", "POST", { project: "~", provider: "unknown" })).status).toBe(400);
    expect((await h.request("/conversations", "POST", { threadId: "stored", provider: "fixture" })).status).toBe(400);
    expect(providers).toHaveLength(1);
  } finally { h.api.dispose(); }
});


test("ordinary web messages preserve the thread policy instead of applying the host default", async () => {
  const h = webHarness(); let sent: unknown;
  const submit = h.context.ingress.submitTurn;
  h.context.ingress.getThreadState = (id) => ({ threadId: id, sessionId: "saved", provider: "fixture", capabilities: h.application.conversation.listProviders()[0]!.capabilities, approvalPolicy: "bypass", activeTurnId: null });
  h.context.ingress.submitTurn = async (id, request) => { sent = request; return submit(id, request); };
  try {
    const c = await h.create({ threadId: "saved", project: "~" });
    expect((await h.request(`/conversations/${c.id}/messages`, "POST", { text: "continue" })).status).toBe(200);
    expect(sent).toMatchObject({ input: [{ type: "text", text: "continue" }] });
    expect((sent as { approvalPolicy?: string }).approvalPolicy).toBeUndefined();
  } finally { h.api.dispose(); }
});

test("a message sent while a restart drains is refused with a reason, not as a backend failure", async () => {
  const h = webHarness();
  try {
    const conversation = await h.create();
    h.context.ingress.submitTurn = async () => { throw new ApplicationActionError({ code: "restart_pending" }); };
    const response = await h.request(`/conversations/${conversation.id}/messages`, "POST", { text: "new work" });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: "restart_pending", message: expect.stringContaining("restarting once running work finishes") } });
  } finally { h.api.dispose(); }
});
