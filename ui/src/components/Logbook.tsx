import { useRef, useState } from "react";
import type { SurfaceConversation } from "../../../shared/protocol/conversation";
import { postKinds, type BoardUpdates, type LogbookPage, type LogbookPost } from "../../../shared/protocol/logbook";
import { explainError, useApi } from "../api";
import { useRead } from "../use-read";
import { SwarmDialog } from "../swarm/SwarmDialog";
import { ArrowLeft, RefreshCw, Search } from "../icons";
import "../Logbook.css";

type View = { following?: boolean; post?: number; thread?: number; q?: string; kind?: string; cursor?: number };
type Open = (view: View) => void;

function Post({ post, board, open }: { post: LogbookPost; board: string; open: Open }) {
  const full = post.body !== undefined;
  const reference = `board:${board}:${post.id}`;
  return <article>
    <div className="postMeta">
      <span>{post.kind}</span>
      <time dateTime={post.createdAt}>{new Date(post.createdAt).toLocaleString()}</time>
    </div>
    <h3>{full ? post.title : <button onClick={() => open({ post: post.id })}>{post.title || reference}</button>}</h3>
    <p dir="auto">{full ? post.body!.split(/(>>[1-9]\d*|\bboard:[\w.-]+:[1-9]\d*\b)/g).map((part, i) => {
      if (!(i % 2) || !(part.startsWith(">>") || part.startsWith("board:" + board + ":"))) return part;
      const id = Number(part.split(/:|>>/).at(-1));
      return Number.isSafeInteger(id) ? <button className="postRef" key={i} onClick={() => open({ post: id })}>{part}</button> : part;
    }) : post.excerpt}</p>
    <details><summary>{reference} · Author</summary><bdi>{post.author}</bdi></details>
    <div className="postActions">
      {!full && <button onClick={() => open({ post: post.id })}>Read post</button>}
      <button onClick={() => open({ thread: post.thread })}>Thread #{post.thread}{post.replies !== undefined &&
        ` · ${post.replies} ${post.replies === 1 ? "reply" : "replies"}`}</button>
    </div>
  </article>;
}

function Following({ url, thread, open, readOnly, revision, refresh }: {
  url: string; thread?: number; open: Open; readOnly: boolean; revision: number; refresh: () => void;
}) {
  const client = useApi();
  const result = useRead<BoardUpdates>(client, url, revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function change(body: unknown) {
    setBusy(true);
    setError("");
    try { await client.request(url, "POST", body); refresh(); }
    catch (e) { setError(explainError(e)); }
    finally { setBusy(false); }
  }
  if (!result) return <p role="status">Checking for updates…</p>;
  const data = result.data;
  if (!data) return <p role="alert">{result.error}</p>;
  return <>
    <h4>Following · {data.board}</h4>
    <p>Updates are checked on demand. No agent starts a turn.</p>
    {!readOnly && <form onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const kind = fields.get("kind");
      void change({ action: "observe", thread, author: String(fields.get("author")).trim() || undefined, kinds: kind ? [kind] : undefined });
    }}>
      <input name="author" aria-label="Exact author" placeholder="Any author" maxLength={256} />
      <select aria-label="Follow post kind" name="kind"><option value="">All kinds</option>
        {postKinds.map(k => <option key={k}>{k}</option>)}
      </select>
      <button style={{ width: "auto" }} disabled={busy}>Observe {thread ? "thread #" + thread : "board"}</button>
    </form>}
    {error && <p role="alert">{error}</p>}
    {!data.subscriptions.length && <p>No subscriptions yet.</p>}
    {data.subscriptions.map(s => <article key={s.id}>
      <strong>{s.mode} · {s.thread ? "Thread #" + s.thread : "Board"}</strong>
      <p>{s.kinds?.join(", ") || "All kinds"} · {s.author || "Any author"}</p>
      {!readOnly && <div className="postActions"><button disabled={busy} onClick={() => change({ action: "remove", id: s.id })}>Unfollow</button></div>}
    </article>)}
    {Object.entries(data.pending).map(([mode, ids]) => ids.length > 0 && <article key={mode}>
      <h4>{mode} · Pending</h4>
      <div className="postActions">{ids.map(post => <button key={post} onClick={() => open({ post })}>board:{data.board}:{post}</button>)}
        {!readOnly && mode === "observe" && <button disabled={busy} onClick={() => change({ action: "seen", through: ids.at(-1) })}>Mark shown as seen</button>}
      </div>
    </article>)}
    {data.more && <p>More updates available. Clear shown references or refresh to check the next batch.</p>}
  </>;
}

export function Logbook({ conversation, close, readOnly = false }: { readOnly?: boolean; conversation: SurfaceConversation; close: () => void }) {
  const client = useApi();
  const [trail, move] = useState<View[]>([{}]);
  const [revision, refresh] = useState(0);
  const top = useRef<HTMLDivElement>(null);
  const view = trail.at(-1)!;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(view)) if (value) params.set(key, String(value));
  const path = "/conversations/" + encodeURIComponent(conversation.id) + "/logbook";
  const result = useRead<LogbookPage>(client, view.following ? "" : path + "?" + params, revision);
  const page = result?.data;
  function navigate(next: View[]) {
    move(next);
    top.current?.scrollTo(0, 0);
    top.current?.focus();
  }
  const open: Open = next => navigate([...trail, next]);
  return <SwarmDialog inspector title="Logbook" close={close} actions={
    <button aria-label="Refresh Logbook" onClick={() => refresh(revision + 1)}><RefreshCw size={17} /></button>}>
    <div className="projectLogbook" ref={top} tabIndex={-1}>
      <nav>
        {trail.length > 1 && <button onClick={() => navigate(trail.slice(0, -1))}><ArrowLeft size={16}/> Back</button>}
        <button onClick={() => navigate([{}])}>Threads</button>
        {!view.following && <button onClick={() => open({ following: true, thread: view.thread ?? page?.post?.thread })}>Following</button>}
        <span>{conversation.project}{page && " · " + page.board}</span>
      </nav>
      {view.following ? <Following url={path + "/subscriptions"} thread={view.thread} open={open} readOnly={readOnly}
        revision={revision} refresh={() => refresh(n => n + 1)} /> : <>
      <form key={JSON.stringify(view)} onSubmit={event => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const q = String(data.get("q")).trim(), kind = String(data.get("kind"));
        const ref = /^(?:>>|board:([\w.-]+):)([1-9]\d*)$/.exec(q);
        if (ref && (!ref[1] || ref[1] === page?.board) && Number.isSafeInteger(Number(ref[2]))) open({ post: Number(ref[2]) });
        else open({ q, kind });
      }}>
        <input aria-label="Search Logbook" name="q" maxLength={500} placeholder="Search or >>ID" defaultValue={view.q} />
        <select name="kind" aria-label="Post kind" defaultValue={view.kind}>
          <option value="">All kinds</option>
          {postKinds.map(k => <option key={k}>{k}</option>)}
        </select>
        <button aria-label="Search"><Search size={17} /></button>
      </form>
      {!result ? <p role="status">Loading Logbook…</p> : result.error ? <p role="alert">{result.error}</p> : page && <>
        {page.post && <Post board={page.board} post={page.post} open={open} />}
        <h4>{view.post ? "Backlinks" : view.thread ? "Thread #" + view.thread : view.q || view.kind ? "Search results" : "Latest threads"}</h4>
        {!page.posts.length && <p>{view.post ? "No references on this page." : "No posts found."}</p>}
        {page.posts.map(post => <Post key={post.id} board={page.board} post={post} open={open} />)}
        {page.next && <button className="button-secondary" onClick={() => open({ ...view, cursor: page.next })}>Next page →</button>}
      </>}
      </>}
    </div>
  </SwarmDialog>;
}
