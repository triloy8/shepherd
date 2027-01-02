import { BoardSubscriptions } from "../server/core/surface/board_subscriptions";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { configureLogbook } from "../server/adapters/web/logbook";
import { WebChatApi } from "../server/adapters/web/api";
import { boardRegistrations } from "../server/core/surface/board_tools";
import { DynamicToolRegistry } from "../server/core/conversation/dynamic_tool_registry";
import { SqliteSwarmStore } from "../server/storage/swarm_store";
import { webHarness } from "./helpers/web_harness";
import type { BoardDraft } from "../server/ports/project_board";
import type { JsonValue } from "../shared/protocol/dynamic_tools";

const cleanup: (() => void)[] = [];
afterEach(() => { while (cleanup.length) cleanup.pop()!(); });

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "board-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  const requests: { method: string; url: URL; token: string | null; key: string | null }[] = [];
  const posts: (BoardDraft & { id: number })[] = [];
  const keys = new Map<string, number>();
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
    const url = new URL(request.url);
    const token = request.headers.get("authorization"), key = request.headers.get("idempotency-key");
    requests.push({ method: request.method, url, token, key });
    if (request.method === "POST") {
      if (!key || token !== "Bearer test-private" || url.pathname !== "/api/posts") return new Response(null, { status: 403 });
      const draft = await request.json() as BoardDraft;
      const id = keys.get(key);
      if (id) return Response.json(posts[id - 1]);
      posts.push({ ...draft, id: posts.length + 1 });
      keys.set(key, posts.length);
      return Response.json(posts.at(-1), { status: 201 });
    }
    const preview = (post: BoardDraft & { id: number }) => ({ ...post, created_at: "2027-01-01T10:00:00Z", excerpt: post.body.slice(0, 100) });
    if (url.pathname === "/api/boards") return Response.json({ boards: posts.length ? [{ board: "demo", latest_id: posts.length }] : [] });
    if (url.pathname === "/api/threads") return Response.json({
      threads: posts.filter(p => !p.thread_id).map(p => ({ ...preview(p), replies: posts.filter(r => r.thread_id === p.id).length })),
      next_cursor: 0, has_more: false,
    });
    if (url.pathname === "/api/posts/1/backlinks") return Response.json({
      posts: [...posts.slice(1).map(preview), { board: "other", title: "hidden", body: "secret" }], next_cursor: 0, has_more: false,
    });
    if (url.pathname === "/api/posts") return Response.json({
      posts: posts.slice(Number(url.searchParams.get("after"))).map(preview), next_cursor: posts.length, has_more: !!url.searchParams.get("q"),
    });
    if (url.pathname === "/api/posts/77") return Response.json({ id: 77, board: "other", body: "out-of-scope" });
    if (url.pathname === "/api/posts/78") return new Response("test-private", { status: 500 });
    if (url.pathname === "/api/posts/79") return Response.redirect(url.origin + "/api/posts/1");
    return Response.json({ ...posts[Number(url.pathname.split("/").pop()) - 1], created_at: "2027-01-01T10:00:00Z" });
  } });
  cleanup.push(() => server.stop(true));
  const path = join(directory, "private.env");
  writeFileSync(path, `LOGBOOK_URL=${server.url.origin}\nLOGBOOK_WRITE_TOKEN=test-private\n`, { mode: 0o600 });
  const env = { SHEPHERD_LOGBOOK_CONFIG: path, SHEPHERD_LOGBOOK_PROJECTS: '{"owner/repo":"demo"}', SHEPHERD_LOGBOOK_WRITES: "true" };
  const registry = new DynamicToolRegistry();
  const h = webHarness();
  let handler!: import("../server/ports/swarm_runtime").SwarmManagerHandler;
  h.context.swarmManager = { connect: fn => { handler = fn; return () => {}; }, watch: async () => { throw Error("Unexpected watch"); } };
  h.context.connectBoard = (board, active, subscriptions) => {
    const removers = boardRegistrations(board, active, subscriptions).map(tool => registry.register(tool));
    return () => removers.forEach(remove => remove());
  };
  const store = new SqliteSwarmStore(directory);
  cleanup.push(() => store.close());
  const api = new WebChatApi(h.context, h.config, store, configureLogbook(env));
  cleanup.push(() => { api.dispose(); h.api.dispose(); });
  async function create(project = "owner/repo") {
    const { threadId } = await api.browser.create(project);
    h.active.set(threadId, "turn");
    return threadId;
  }
  async function call(threadId: string, tool: string, args: JsonValue = {}) {
    const response = await registry.execute({ namespace: "shepherd", tool, arguments: args, threadId, turnId: "turn", callId: crypto.randomUUID() });
    const text = response.contentItems[0].text;
    if (!response.success) throw new Error(text);
    return JSON.parse(text);
  }
  return { handler, create, call, env, requests, posts, h, api };
}

const draft = { kind: "finding", title: "Alignment", body: "Use 16 bytes", requestId: "first" };

test("Logbook is opt-in and writes require an explicit host setting", () => {
  expect(configureLogbook({})).toBeUndefined();
  const { env } = fixture();
  const reader = configureLogbook({ ...env, SHEPHERD_LOGBOOK_WRITES: "false" })!;
  expect(boardRegistrations(reader, () => undefined).map(t => t.name)).toEqual(["board_search", "board_read"]);
  expect(configureLogbook({ ...env, SHEPHERD_POLICY: "read_only" })?.publish).toBeUndefined();
  expect(() => configureLogbook({ ...env, SHEPHERD_LOGBOOK_PROJECTS: '[]' })).toThrow("Map exact");
  expect(() => configureLogbook({ ...env, SHEPHERD_LOGBOOK_CONFIG: "relative" })).toThrow("absolute");
});

test("a fresh conversation retrieves an attributed handoff and can reply without copying a transcript", async () => {
  const { create, call, requests, posts, h } = fixture();
  const author = await create();
  const root = await call(author, "board_publish", draft);
  expect(root.reference).toBe("board:demo:1");
  expect(await call(author, "board_publish", draft)).toEqual(root);
  expect(posts).toHaveLength(1);
  h.active.set(author, null);
  const reader = await create();
  const found = await call(reader, "board_search", { query: "16 & bytes", after: 0, thread: root.reference });
  expect(found.posts[0]).toMatchObject({ author, reference: root.reference, excerpt: draft.body });
  expect(found.nextCursor).toBe(1);
  expect(requests[2].url.searchParams.get("q")).toBe("16 & bytes");
  expect(requests[2].url.searchParams.get("board")).toBe("demo");
  expect(requests[2].url.searchParams.get("thread_id")).toBe("1");
  expect(await call(reader, "board_read", { reference: ">>1" })).toMatchObject({ author, body: draft.body });
  await call(reader, "board_reply", { ...draft, thread: root.reference, body: "See board:demo:1" });
  expect(posts[1]).toMatchObject({ agent_id: reader, thread_id: 1, body: "See >>1" });
  expect(requests[0].key).not.toEqual(requests.at(-1)?.key);
  expect(requests.filter(r => r.method === "GET").every(r => !r.token)).toBe(true);
});

test("board calls reject forged authors, unrelated projects, stale turns and foreign posts", async () => {
  const { create, call, h, requests } = fixture();
  const id = await create();
  await expect(call(id, "board_publish", { ...draft, agent_id: "fake" })).rejects.toThrow("Unexpected");
  await expect(call(await create("other/project"), "board_search")).rejects.toThrow("No board");
  await expect(call(id, "board_read", { reference: "board:other:1" })).rejects.toThrow("current project");
  expect(requests).toHaveLength(0);
  await expect(call(id, "board_read", { reference: "77" })).rejects.toThrow("unavailable");
  await expect(call(id, "board_read", { reference: "78" })).rejects.toThrow("HTTP 500");
  await expect(call(id, "board_read", { reference: "79" })).rejects.toThrow("unavailable");
  h.active.set(id, "different");
  await expect(call(id, "board_publish", draft)).rejects.toThrow("No board");
  expect(requests).toHaveLength(3);
});

test("web Logbook reads mapped threads and filters foreign backlinks without a team or active turn", async () => {
  const { api, call, requests, h } = fixture();
  const c = await api.browser.create("owner/repo");
  const read = (suffix: string, id = c.id) => api.fetch(new Request("http://127.0.0.1/api/conversations/" + id + "/logbook" + suffix));
  h.active.set(c.threadId, "turn");
  await call(c.threadId, "board_publish", draft);
  await call(c.threadId, "board_reply", { ...draft, title: "Agreed", body: "See >>1", thread: ">>1", requestId: "reply" });
  h.active.set(c.threadId, null);
  const calls = h.calls.slice();
  const count = requests.length;
  expect(await (await read("")).json()).toMatchObject({ board: "demo", posts: [{ title: "Alignment", replies: 1 }] });
  const result = await (await read("?post=1")).json();
  expect(result).toMatchObject({ post: { body: draft.body }, posts: [{ title: "Agreed", thread: 1 }] });
  expect(JSON.stringify(result)).not.toContain("hidden");
  expect(JSON.stringify(result)).not.toContain("test-private");
  expect(result.posts[0].body).toBeUndefined();
  expect((await (await read("?thread=1")).json()).posts).toHaveLength(2);
  expect((await read("?kind=finding&q=16")).status).toBe(200);
  expect(requests.at(-1)?.url.searchParams.get("kind")).toBe("finding");
  expect((await read("?post=77")).status).toBe(502);
  expect(requests.slice(count).every(r => r.method === "GET" && !r.token)).toBe(true);
  expect(h.calls).toEqual(calls);
  const other = await api.browser.create("elsewhere/repo");
  expect((await read("", other.id)).status).toBe(404);
  expect((await read("", "unknown")).status).toBe(404);
});

test("following from the tip separates workspace observation, explicit collection and context digests without wakes", async () => {
  const { api, h, create, call, handler } = fixture();
  const writer = await create();
  const root = await call(writer, "board_publish", draft);
  const c = await api.browser.create("owner/repo");
  const threadId = c.threadId;
  h.active.set(threadId, "turn");
  const context = () => handler({ namespace: "shepherd", tool: "agent_context", arguments: {}, threadId, turnId: "turn", callId: "c" });
  const workspace = async (data?: object) => {
    const response = await api.fetch(new Request("http://127.0.0.1/api/conversations/" + c.id + "/logbook/subscriptions",
      data && { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) }));
    expect(response.status).toBe(200);
    return response.json();
  };
  await workspace({ action: "observe" });
  await expect(call(threadId, "board_subscribe", { mode: "wake" })).rejects.toThrow("mode");
  await expect(call(threadId, "board_subscribe", { thread: "board:else:1" })).rejects.toThrow("current project");
  const filter = { mode: "notify", thread: root.reference, author: writer, kinds: ["finding"] };
  await call(threadId, "board_subscribe", filter);
  await call(threadId, "board_subscribe", { mode: "notify", kinds: ["finding"] });
  await call(threadId, "board_subscribe");
  await call(threadId, "board_publish", draft);
  await call(writer, "board_reply", { ...draft, requestId: "r", thread: root.reference });
  await call(writer, "board_publish", { ...draft, requestId: "n", kind: "note" });
  const calls = h.calls.slice();
  const duplicate = await call(threadId, "board_subscribe", filter);
  expect(duplicate.subscriptions).toHaveLength(4);
  expect(duplicate.subscriptions[1].cursor).toBe(1);
  expect((await workspace()).pending).toEqual({ observe: [3, 4], notify: [3], digest: [3, 4] });
  expect(await context()).toMatchObject({ boardDigest: { references: ["board:demo:3", "board:demo:4"], more: false } });
  expect(await context()).not.toHaveProperty("boardDigest");
  await call(threadId, "board_subscriptions");
  const collect = () => call(threadId, "board_subscriptions", { collect: true });
  expect((await collect()).references).toEqual(["board:demo:3"]);
  expect((await collect()).references).toEqual([]);
  await workspace({ action: "seen", through: 3 });
  expect((await workspace()).pending.observe).toEqual([4]);
  const id = duplicate.subscriptions[0].id;
  await call(writer, "board_unsubscribe", { id });
  expect((await workspace()).pending.observe).toEqual([4]);
  await workspace({ action: "remove", id });
  expect((await workspace()).pending.observe).toEqual([]);
  expect(h.calls).toEqual(calls);
});

test("failed, malformed or revoked reads leave the previous cursor intact and remaps isolate notices", async () => {
  const store = new SqliteSwarmStore(null);
  cleanup.push(() => store.close());
  let mapped = "demo", active = true;
  let failure = "offline";
  const service = new BoardSubscriptions({
    origin: "https://example.test", resolve: () => mapped, tip: async () => 1,
    read: async () => { throw Error("Unexpected read"); },
    async search(board, query, after) {
      expect(query).toBe("");
      if (failure === "offline") throw Error("Disconnected");
      if (failure === "retired") active = false;
      if (failure === "remapped") mapped = "other";
      const post = { board, id: 2, kind: "note", agent_id: "peer", thread_id: null, title: "", created_at: "", excerpt: "" };
      return { posts: after === 2 ? [] : [post], has_more: false, next_cursor: failure === "cursor" ? 9 : 2 };
    },
  }, store.watches);
  const scope = () => service.forConversation("reader", () => active ? "owner/repo" : undefined);
  const watches = scope();
  await watches.subscribe({});
  await expect(watches.read()).rejects.toThrow("Disconnected");
  failure = "cursor";
  await expect(watches.read()).rejects.toThrow("cursor");
  failure = "retired";
  await expect(watches.read()).rejects.toThrow("access");
  expect(scope).toThrow("unavailable");
  active = true;
  failure = "remapped";
  await expect(watches.read()).rejects.toThrow("access");
  expect((await scope().read()).subscriptions).toEqual([]);
  mapped = "demo";
  failure = "";
  expect((await scope().read()).pending.digest).toEqual([2]);
  mapped = "other";
  expect((await scope().read("digest")).pending.digest).toEqual([]);
  mapped = "demo";
  expect((await scope().read("digest")).pending.digest).toEqual([2]);
});
