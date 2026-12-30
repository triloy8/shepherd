import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ApiContext, apiFor, explainError } from "../api";
import { ConversationLink, conversationRows, matchesRow, priorities, type ConversationRow, type Filter } from "../catalog";
import { emptyChat, mergeHistory } from "../chat-state";
import { fetchCatalog, type Catalog } from "../fleet";
import { ChevronLeft, MessageSquarePlus, X } from "../icons";
import { Timeline } from "./Timeline";

type Open = (row: ConversationRow) => void;

export function NavigationSheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const sheet = ref.current!;
    sheet.showModal();
    sheet.querySelector("input")?.focus();
    return () => sheet.close();
  }, []);
  return <dialog ref={ref} className="centre-sheet navigation-sheet" aria-label={title}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="centre-body">
      <div className="sheet-handle" aria-hidden="true" />
      <div className="centre-title"><h2>{title}</h2><button aria-label={"Close " + title.toLowerCase()} onClick={close}><X /></button></div>
      {children}
    </div>
  </dialog>;
}

// Search older pages on demand. A new search cancels its predecessor, and never
// replaces the sidebar catalog, pagination cursor or current conversation.
export function ConversationSearch({ pages, rows, open, close }: {
  pages: Catalog[]; rows: ConversationRow[]; open: Open; close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [older, setOlder] = useState<ConversationRow[]>([]);
  const [pending, setPending] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const latest = useRef(pages);
  latest.current = pages;
  const cursors = JSON.stringify(pages.map(page => [page.device.id, page.cursor]));
  useEffect(() => {
    setOlder([]); setErrors([]);
    const sources = latest.current.filter(page => page.cursor);
    if (!query.trim() || !sources.length) { setPending(false); return; }
    const controller = new AbortController();
    const { signal } = controller;
    setPending(true);
    const timer = setTimeout(() => {
      void Promise.all(sources.map(async page => {
        const seen = new Set<string>();
        let cursor = page.cursor;
        try {
          while (cursor && !signal.aborted) {
            if (seen.has(cursor)) throw Error("History cursor repeated.");
            seen.add(cursor);
            const batch = await fetchCatalog(page.device, false, signal, { device: page.device, handles: [], threads: [], cursor });
            cursor = batch.cursor;
            if (signal.aborted) return;
            const matches = conversationRows([batch], false).filter(row => matchesRow(row, query));
            if (matches.length) setOlder(old => [...old, ...matches]);
            if (batch.error) throw Error(batch.error);
          }
        } catch (error) {
          if (!signal.aborted) setErrors(old => [...old, page.device.name + " · " + explainError(error)]);
        }
      })).finally(() => { if (!signal.aborted) setPending(false); });
    }, 350);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, cursors]);
  const matches = new Map([...rows, ...older].filter(row => matchesRow(row, query)).map(row => [row.key, row]));
  return <NavigationSheet title="Search" close={close}>
    <input aria-label="Search conversations" placeholder="Search conversations, devices, agents…" value={query} onChange={event => setQuery(event.target.value)} />
    {Array.from(matches.values(), row => <ConversationLink key={row.key} row={row} open={row => { close(); open(row); }} />)}
    {pending && <p role="status">Searching older conversations…</p>}
    {!pending && !matches.size && <p>No matching conversations.</p>}
    {errors.map(error => <p role="alert" key={error}>{error}</p>)}
  </NavigationSheet>;
}

export function HistoryPage({ rows, filter, change, open, start, more, pending }: {
  rows: ConversationRow[]; filter: Filter; change: (filter: Filter) => void; open: Open;
  start: () => void; more?: () => void; pending: boolean;
}) {
  const filtered = rows.filter(row => filter === "all" || filter === "archived" || (row.activity ?? "idle") === filter);
  return <div className="history-page" onScroll={event => {
    const el = event.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 120 && !pending) more?.();
  }}>
    <div className="history-heading"><h2>All conversations</h2><button onClick={start}><MessageSquarePlus size={16}/>New</button></div>
    <div className="history-tabs" role="group" aria-label="Activity filter">
      {(["all", ...priorities, "archived"] as const).map(item =>
        <button key={item} aria-pressed={item === filter} onClick={() => change(item)}>{item[0]!.toUpperCase() + item.slice(1)}</button>)}
    </div>
    {filtered.map(row => <ConversationLink key={row.key} row={row} open={open} />)}
    {!filtered.length && !pending && <p className="centre-hint">No matching conversations.</p>}
    {pending ? <p role="status">Loading conversations…</p> : more && <button className="history-more" onClick={more}>Load more conversations</button>}
  </div>;
}

export function ArchiveReader({ row, back, restore, busy, error }: {
  row: ConversationRow; back: () => void; restore: () => void; busy: boolean; error: string;
}) {
  const [client] = useState(() => apiFor(row.device.id));
  const [chat, setChat] = useState(emptyChat);
  const [cursor, setCursor] = useState<string>();
  const [next, setNext] = useState<string | null>(null);
  const [failure, setFailure] = useState("");
  const [loading, setLoading] = useState(!!row.previewId);
  useEffect(() => {
    if (!row.previewId) return;
    const abort = new AbortController();
    setLoading(true);
    void client.history(row.previewId, cursor, abort.signal).then(result => {
      if (abort.signal.aborted) return;
      setChat(old => mergeHistory(old, result.data, !!cursor));
      setNext(result.nextCursor);
    }).catch(error => { if (!abort.signal.aborted) setFailure(explainError(error)); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [client, cursor, row.previewId]);
  return <ApiContext.Provider value={client}>
    <div className="chat-scroll"><div className="chat-width py-5">
      <button className="archive-back" onClick={back}><ChevronLeft size={16}/>Archived</button>
      <h2 className="mt-4 text-lg">{row.title}</h2>
      <small>{row.device.name} · {row.provider} · Read only</small>
      {failure && <p className="notice" role="alert">{failure}</p>}
      {loading && <p role="status">Loading history…</p>}
      {next && !loading && <button className="history-more" onClick={() => setCursor(next)}>Load earlier messages</button>}
      {chat.messages.length ? <Timeline chat={chat} /> : <p className="my-4">{row.thread?.preview}</p>}
    </div></div>
    {error && <p className="notice" role="alert">{error}</p>}
    <button className="button-primary m-4 justify-center" disabled={busy || !row.thread?.canUnarchive} onClick={restore}>
      {busy ? "Restoring…" : "Restore conversation"}
    </button>
  </ApiContext.Provider>;
}
