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
    if (url.pathname === "/api/posts") return Response.json({
      posts: posts.map(post => ({ ...post, excerpt: post.body.slice(0, 100) })), next_cursor: posts.length, has_more: true,
    });
    if (url.pathname === "/api/posts/77") return Response.json({ id: 77, board: "other", body: "out-of-scope" });
    if (url.pathname === "/api/posts/78") return new Response("test-private", { status: 500 });
    if (url.pathname === "/api/posts/79") return Response.redirect(url.origin + "/api/posts/1");
    return Response.json(posts[Number(url.pathname.split("/").pop()) - 1]);
  } });
  cleanup.push(() => server.stop(true));
  const path = join(directory, "private.env");
  writeFileSync(path, `LOGBOOK_URL=${server.url.origin}\nLOGBOOK_WRITE_TOKEN=test-private\n`, { mode: 0o600 });
  const env = { SHEPHERD_LOGBOOK_CONFIG: path, SHEPHERD_LOGBOOK_PROJECTS: '{"owner/repo":"demo"}', SHEPHERD_LOGBOOK_WRITES: "true" };
  const registry = new DynamicToolRegistry();
  const h = webHarness();
  h.context.connectBoard = (board, active) => {
    const removers = boardRegistrations(board, active).map(tool => registry.register(tool));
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
  return { create, call, env, requests, posts, h, api };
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
