import { postKinds, type BoardFilter, type BoardUpdates } from "../../../shared/protocol/logbook.js";
import type { BoardWatchStore, ProjectBoard } from "../../ports/project_board.js";
import { projectPost } from "./board_explorer.js";

export class BoardSubscriptions {
  constructor(private board: ProjectBoard, private store: BoardWatchStore) {}

  forConversation(threadId: string, current: () => string | undefined) {
    const { board, store } = this;
    const project = current();
    const slug = project && board.resolve(project);
    if (!project || !slug || !board.tip || !board.origin) throw Error("Subscriptions unavailable.");
    const scope = JSON.stringify([board.origin, slug, project, threadId]);
    function check() {
      if (current() !== project || board.resolve(project!) !== slug) throw Error("Project access changed.");
    }
    const list = () => store.list(scope);
    return {
      async subscribe({ mode = "digest", author, thread, kinds }: Record<string, unknown>) {
        if (mode !== "observe" && mode !== "digest" && mode !== "notify") throw Error("Invalid subscription mode.");
        const filter: BoardFilter = { mode };
        if (author !== undefined) {
          if (typeof author !== "string" || !author.trim() || author.length > 256) throw Error("Invalid author.");
          filter.author = author.trim();
        }
        if (kinds !== undefined) {
          if (!Array.isArray(kinds) || !kinds.length || kinds.some(k => !postKinds.includes(k))) throw Error("Invalid kinds.");
          filter.kinds = [...new Set<string>(kinds)].sort();
        }
        if (thread !== undefined) {
          if (typeof thread !== "number" || !Number.isSafeInteger(thread) || thread < 1) throw Error("Invalid thread.");
          const root = await board.read(thread);
          check();
          if (root.board !== slug || root.id !== thread || root.thread_id !== null) throw Error("Expected a project thread.");
          filter.thread = thread;
        }
        const cursor = await board.tip!(slug);
        check();
        store.add(scope, filter, cursor);
        return list();
      },
      remove(id: unknown) {
        check();
        if (typeof id !== "string" || !id) throw Error("Invalid subscription ID.");
        store.remove(scope, id);
        return list();
      },
      seen(through: unknown) {
        check();
        if (typeof through !== "number" || !Number.isSafeInteger(through) || through < 1) throw Error("Invalid post ID.");
        store.clear(scope, "observe", through);
      },
      async read(collect?: "digest" | "notify"): Promise<BoardUpdates> {
        check();
        const watches = list();
        let more = false;
        if (watches.length && (!collect || watches.some(w => w.mode === collect))) {
          // Only the unfiltered ascending board feed is a recovery cursor.
          const after = Math.min(...watches.map(w => w.cursor));
          const page = await board.search(slug, "", after);
          check();
          let end = after;
          const posts = page.posts.map(row => {
            const post = projectPost(slug, row);
            if (post.id <= end) throw Error("Invalid post order.");
            end = post.id;
            return post;
          });
          if (page.next_cursor !== end || typeof page.has_more !== "boolean" || (page.has_more && !posts.length)) {
            throw Error("Invalid feed cursor.");
          }
          more = page.has_more;
          store.advance(scope, watches.filter(w => w.cursor < end).map(w => ({
            id: w.id, from: w.cursor, to: end,
            posts: posts.filter(p => p.id > w.cursor && p.author !== threadId &&
              (!w.thread || p.thread === w.thread) && (!w.author || p.author === w.author) &&
              (!w.kinds || w.kinds.includes(p.kind))).map(p => p.id),
          })));
        }
        const pending: BoardUpdates["pending"] = {};
        for (const mode of ["observe", "digest", "notify"] as const) {
          if (collect && mode !== collect) continue;
          const ids = store.pending(scope, mode, 21);
          if (ids.length > 20 && (collect || mode === "observe")) more = true;
          pending[mode] = ids.slice(0, 20);
          if (collect && ids.length) store.clear(scope, mode, pending[mode]!.at(-1)!);
        }
        return { board: slug, subscriptions: list(), pending, more };
      },
    };
  }
}
