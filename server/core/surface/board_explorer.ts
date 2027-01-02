import type { BoardPost, ProjectBoard } from "../../ports/project_board.js";
import { postKinds, type LogbookPage, type LogbookPost } from "../../../shared/protocol/logbook.js";

function number(value: string | null) {
  if (value === null) return 0;
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw Error("Invalid post ID.");
  return Number(value);
}

// Only project-scoped, explicitly selected fields leave the host. Logbook's
// global backlink index can also contain posts from unmapped boards.
export function projectPost(scope: string, post: BoardPost): LogbookPost {
  if (post.board !== scope || !Number.isSafeInteger(post.id) || post.id <= 0 ||
      (post.thread_id !== null && (!Number.isSafeInteger(post.thread_id) || post.thread_id <= 0)) ||
      ![post.title, post.agent_id, post.kind, post.created_at].every(v => typeof v === "string")) {
    throw Error("Invalid project post.");
  }
  return { id: post.id, thread: post.thread_id ?? post.id, title: post.title,
    author: post.agent_id, kind: post.kind, createdAt: post.created_at };
}

export async function exploreBoard(board: ProjectBoard, scope: string, params: URLSearchParams): Promise<LogbookPage> {
  const postId = number(params.get("post")), thread = number(params.get("thread")), cursor = number(params.get("cursor"));
  const q = params.get("q")?.trim() ?? "", kind = params.get("kind") ?? "";
  if (q.length > 500 || (kind && !postKinds.some(k => k === kind)) || (postId && thread)) throw Error("Invalid query.");
  let post: LogbookPost | undefined;
  if (postId) {
    const record = await board.read(postId);
    if (record.id !== postId || typeof record.body !== "string") throw Error("Invalid post.");
    post = { ...projectPost(scope, record), body: record.body };
  }
  const browse = !post && !q && !kind && !thread && board.threads;
  const page = post ? await board.backlinks?.(post.id, cursor)
    : browse ? await browse(scope, cursor) : await board.search(scope, q, cursor, thread || undefined, kind || undefined);
  const posts = (page?.posts ?? []).filter(p => !post || p.board === scope).map(p => {
    const item = projectPost(scope, p);
    if (typeof p.excerpt !== "string" || (thread && item.thread !== thread)) throw Error("Invalid project result.");
    return { ...item, excerpt: p.excerpt, ...(Number.isSafeInteger(p.replies) ? { replies: p.replies } : {}) };
  });
  const next = page?.has_more ? page.next_cursor : undefined;
  if (next !== undefined && (!Number.isSafeInteger(next) || next <= 0 || (browse && cursor ? next >= cursor : next <= cursor))) {
    throw Error("Invalid Logbook cursor.");
  }
  return { board: scope, post, posts, next };
}
