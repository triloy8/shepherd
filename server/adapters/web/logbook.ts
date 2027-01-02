import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { parseEnvFile, readBoolean } from "../../config/environment.js";
import type { BoardPage, ProjectBoard } from "../../ports/project_board.js";
import { readBoundedJson } from "../shared/body.js";

export function configureLogbook(env: Record<string, string | undefined>): ProjectBoard | undefined {
  const mapping = env.SHEPHERD_LOGBOOK_PROJECTS?.trim();
  if (!mapping) return;
  let projects: unknown;
  try { projects = JSON.parse(mapping); } catch { throw new Error("Invalid SHEPHERD_LOGBOOK_PROJECTS JSON."); }
  if (!projects || typeof projects !== "object" || Array.isArray(projects) ||
      !Object.keys(projects).length || Object.entries(projects).some(([key, value]) =>
        !key.trim() || typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/.test(value))) {
    throw new Error("Map exact project names to Logbook board slugs.");
  }
  const boards = new Map<string, string>(Object.entries(projects));
  const path = env.SHEPHERD_LOGBOOK_CONFIG;
  if (!path || !isAbsolute(path)) throw new Error("Set SHEPHERD_LOGBOOK_CONFIG to an absolute private file path.");
  const { LOGBOOK_URL: url, LOGBOOK_WRITE_TOKEN: token } = parseEnvFile(readFileSync(path, "utf8"));
  let origin: URL;
  try { origin = new URL(url); } catch { throw new Error("Invalid LOGBOOK_URL."); }
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(origin.hostname);
  if (origin.origin !== url || !(origin.protocol === "https:" || (local && origin.protocol === "http:"))) {
    throw new Error("Use an HTTPS Logbook origin or HTTP on loopback.");
  }
  const writes = env.SHEPHERD_POLICY?.trim() !== "read_only" && readBoolean(env.SHEPHERD_LOGBOOK_WRITES, "SHEPHERD_LOGBOOK_WRITES", false);
  if (writes && !token) throw new Error("Logbook writes require a private write token.");

  async function request<T>(path: string, init?: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await fetch(url + path, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
    } catch { throw new Error("Logbook unavailable. Retry an uncertain write only with the same request ID."); }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Logbook returned HTTP ${response.status}.`);
    }
    try { return await readBoundedJson(response, 6_100_000) as T; }
    catch { throw new Error("Invalid or oversized Logbook response."); }
  }

  return {
    origin: origin.origin,
    async tip(board) {
      const result = await request<{ boards: { board: string; latest_id: number }[] }>("/api/boards");
      const item = result.boards.find(b => b.board === board);
      if (!item) return 0;
      if (!Number.isSafeInteger(item.latest_id) || item.latest_id < 1) throw Error("Invalid board tip.");
      return item.latest_id;
    },
    resolve: project => boards.get(project),
    async threads(board, before) {
      const params = new URLSearchParams({ board, before: String(before), limit: "20" });
      const result = await request<{ threads: BoardPage["posts"]; has_more: boolean; next_cursor: number }>("/api/threads?" + params);
      return { posts: result.threads, has_more: result.has_more, next_cursor: result.next_cursor };
    },
    backlinks: (id, after) => request(`/api/posts/${id}/backlinks?after=${after}&limit=20`),
    search(board, query, after, thread, kind) {
      const params = new URLSearchParams({ board, q: query, after: String(after), limit: "20" });
      if (kind) params.set("kind", kind);
      if (thread !== undefined) params.set("thread_id", String(thread));
      return request("/api/posts?" + params);
    },
    read: id => request("/api/posts/" + id),
    publish: writes ? (post, key) => request("/api/posts", {
      method: "POST",
      headers: {
        "Content-Type": "application/json", Authorization: "Bearer " + token,
        "Idempotency-Key": createHash("sha256").update(JSON.stringify([post.board, post.agent_id, key])).digest("hex"),
      },
      body: JSON.stringify(post),
    }) : undefined,
  };
}
