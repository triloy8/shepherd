import { applyDefaults, readDefaults, storeDefaults, type Defaults } from "./preferences";
import { Notifications } from "./components/Notifications";
import { Menu, PanelLeft, Plus, RefreshCw, Search, X } from "./icons";
import { Activity, conversationRows, matchesRow, type ConversationRow } from "./catalog";
import { Home } from "./Home";
import { DevicePicker } from "./components/DevicePicker";
import { initialDevice, selectionKeyFor, threadKey } from "./device";
import { useFleet } from "./fleet";
import type { ProviderDescriptor } from "../../shared/protocol/providers";
import { createDraftStore, type ThreadDraft } from "./drafts";
import { ControlCentre } from "./components/ControlCentre";
import { ConversationControls } from "./components/ConversationControls";
import { ConversationMenu } from "./components/ConversationMenu";
import { useMemo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type TouchEvent } from "react";
import type { StoredThreadSummary } from "../../shared/protocol/requests";
import type { SurfaceConversation } from "../../shared/protocol/conversation";
import { ApiContext, apiFor, useApi, explainError } from "./api";
import { useConversation } from "./use-conversation";
import { Icon } from "./components/Icon";
import { Timeline } from "./components/Timeline";
import { LocalErrorBoundary } from "./components/LocalErrorBoundary";
import { GlobalSwarms } from "./swarm/GlobalSwarms";
import { Composer } from "./components/Composer";
import { Approvals } from "./components/Approvals";

const label = (thread: StoredThreadSummary) => thread.name || thread.preview?.trim().slice(0, 70) || "Untitled conversation";
const readSelection = (selectionKey: string): SurfaceConversation | null => {
  try {
    const value = JSON.parse(localStorage.getItem(selectionKey) ?? "null");
    return value && [value.id, value.threadId, value.project].every((item) => typeof item === "string" && item.length > 0) ? value : null;
  } catch { return null; }
};

export default function App() {
  const fleet = useFleet();
  const [draftFor] = useState(createDraftStore);
  const [target, setTarget] = useState<{ id: string; handle?: SurfaceConversation; failure?: string }>({ id: initialDevice });
  const client = useMemo(() => apiFor(target.id), [target.id]);
  function switchTo(id: string, handle: SurfaceConversation, failure?: string) {
    const url = new URL(location.href);
    if (id) url.searchParams.set("device", id);
    else url.searchParams.delete("device");
    history.replaceState(null, "", url);
    setTarget({ id, handle, failure });
  }
  return <ApiContext.Provider value={client}>
    <Workspace key={target.id} initial={target.handle} failure={target.failure} fleet={fleet} switchTo={switchTo} draftFor={draftFor} />
  </ApiContext.Provider>;
}

// Remount device-bound effects and streams together. Drafts and pagination live above this boundary.
function Workspace({ initial, failure, fleet, switchTo, draftFor }: {
  initial?: SurfaceConversation; failure?: string; fleet: ReturnType<typeof useFleet>;
  switchTo: (id: string, handle: SurfaceConversation, failure?: string) => void; draftFor: ReturnType<typeof createDraftStore>;
}) {
  const api = useApi();
  const { deviceId } = api;
  const selectionKey = selectionKeyFor(deviceId);
  const savedSelection = () => readSelection(selectionKey);
  const { archived, changeView, devices, pages, recent: refreshRecent, refresh: refreshList, pending } = fleet;
  const currentPage = pages.find(p => p.device.id === deviceId);
  const catalog = useMemo(() => conversationRows(pages, archived), [pages, archived]);
  const [activeOnly, setActiveOnly] = useState(false);
  const [search, setSearch] = useState(false);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  const homeStore = draftFor("home");
  const loading = !!pending && !pages.length;
  const refreshingThreads = pending === "refresh";
  const loadingThreads = pending === "more";
  const [defaults, setDefaults] = useState(readDefaults);
  const [destination, setDestination] = useState(defaults.device ?? deviceId);
  const [notify, setNotify] = useState(() => {
    try { return localStorage.getItem("shepherd.activityNotifications") !== "false"; } catch { return true; }
  });
  function saveDefaults(next: Defaults) {
    storeDefaults(next);
    setDefaults(next);
    setProject(next.project);
    setDestination(next.device ?? deviceId);
    retryProviders(n => n + 1);
  }
  const [names, setNames] = useState(() => new Map<string, string>());
  const [restoring, setRestoring] = useState<string | null>(null);
  const [restoreError, setRestoreError] = useState("");
  const restoreLock = useRef(false);
  const resumes = useRef(new Map<string, Promise<SurfaceConversation>>());
  const selectionVersion = useRef(0);
  const [resuming, setResuming] = useState(false);
  const [selected, setSelected] = useState<SurfaceConversation | null>(initial ?? null);
  const [saved, setSaved] = useState<SurfaceConversation | null>(savedSelection);
  const [drawer, setDrawer] = useState(false);
  const drawerSwipe = useRef<{ id: number; x: number; y: number } | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const sidebarTrigger = useRef<HTMLButtonElement>(null);
  const hadDrawer = useRef(false);
  const [desktop, setDesktop] = useState(() => window.matchMedia("(min-width: 1024px)").matches);
  const [dialog, setDialog] = useState<{ title: string } | null>(null);
  const [project, setProject] = useState(defaults.project);
  const [error, setError] = useState<string | null>(failure ?? null);
  const [creating, setCreating] = useState(false);
  const [detaching, setDetaching] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const [showLatest, setShowLatest] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    // Viewport events fire on every scroll frame. Writing a property on the root restyles the
    // whole page, so write only values that changed.
    const write = (style: CSSStyleDeclaration, name: string, value: string | null) => {
      if (style.getPropertyValue(name) === (value ?? "")) return;
      if (value === null) style.removeProperty(name); else style.setProperty(name, value);
    };
    const size = () => {
      const style = document.documentElement.style;
      // iOS can retain a status-bar offset after rotation. Let 100dvh handle
      // normal resizes and follow visual viewport panning only for the keyboard.
      const keyboard = viewport.scale === 1 && viewport.height < window.innerHeight - 100;
      write(style, "--app-height", keyboard ? `${viewport.height}px` : null);
      write(style, "--app-top", keyboard ? `${viewport.offsetTop}px` : null);
      write(style, "--composer-bottom-gap", keyboard ? "4px" : null);
    };
    size();
    window.addEventListener("resize", size);
    viewport.addEventListener("resize", size);
    viewport.addEventListener("scroll", size);
    return () => {
      window.removeEventListener("resize", size);
      viewport.removeEventListener("resize", size);
      viewport.removeEventListener("scroll", size);
      document.documentElement.style.removeProperty("--app-height");
      document.documentElement.style.removeProperty("--app-top");
      document.documentElement.style.removeProperty("--composer-bottom-gap");
    };
  }, []);
  useEffect(() => {
    const element = composerRef.current;
    if (!element) return;
    const stage = element.parentElement!;
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.borderBoxSize?.[0]?.blockSize ?? element.getBoundingClientRect().height;
      stage.style.setProperty("--composer-space", `${Math.ceil(height) + 20}px`);
    });
    observer.observe(element, { box: "border-box" });
    return () => observer.disconnect();
  }, [selected?.id]);
  const follow = useRef(true);
  const lastScrollTop = useRef(0);
  function scrollToLatest(element: HTMLElement) {
    element.scrollTop = element.scrollHeight;
    lastScrollTop.current = element.scrollTop;
  }
  function handleScroll(element: HTMLElement) {
    // History and images can grow before a programmatic scroll event arrives.
    // Only upward movement should take a reader out of follow mode.
    const top = element.scrollTop;
    const nearBottom = element.scrollHeight - top - element.clientHeight < 120;
    follow.current = nearBottom || (follow.current && top >= lastScrollTop.current);
    lastScrollTop.current = top;
    setShowLatest(!follow.current);
  }
  const initialSelection = useRef(!initial);
  const controller = useConversation(selected);
  const thread = currentPage?.threads.find((item) => item.threadId === selected?.threadId);
  function handleLabel(handle: SurfaceConversation, owner: string) {
    return (owner === deviceId && names.get(handle.threadId)) || handle.name || "New conversation";
  }
  const activeHandle = currentPage?.handles.find(h => h.id === selected?.id) ?? selected;
  const title = thread ? label(thread) : activeHandle ? handleLabel(activeHandle, deviceId) : "Your workspace, in conversation";

  useEffect(() => {
    if (!currentPage || archived || !initialSelection.current || selectionVersion.current) return;
    initialSelection.current = false;
    const handle = currentPage.handles.find(item => item.threadId === saved?.threadId);
    if (handle) { setSelected(handle); setSaved(null); }
  }, [currentPage, archived, saved]);
  useEffect(() => {
    if (!selected) return;
    const timer = setTimeout(refreshRecent, 500);
    return () => clearTimeout(timer);
  }, [selected?.id, controller.chat.activeTurnId, controller.chat.endedTurns.length, refreshRecent]);
  useEffect(() => {
    if (dialog && !dialogRef.current?.open) dialogRef.current?.showModal();
    else if (!dialog && dialogRef.current?.open) dialogRef.current.close();
  }, [dialog]);
  useEffect(() => {
    if (selected) { try { localStorage.setItem(selectionKey, JSON.stringify({ ...selected, name: undefined })); } catch { /* Browser storage may be disabled. */ } }
  }, [selected]);
  useLayoutEffect(() => {
    follow.current = true;
    lastScrollTop.current = 0;
    setShowLatest(false);
  }, [selected?.id]);
  useEffect(() => {
    if (follow.current && scrollRef.current) scrollToLatest(scrollRef.current);
  }, [controller.chat.messages, controller.approvals, controller.chat.activity]);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) scrollToLatest(element);
      setShowLatest(element.scrollHeight - element.scrollTop - element.clientHeight >= 120);
    });
    observer.observe(element);
    const content = element.querySelector(".chat-content");
    // Include the bottom padding reserved for the composer as its draft grows or shrinks.
    if (content) observer.observe(content, { box: "border-box" });
    return () => observer.disconnect();
  }, [selected?.id]);
  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const change = () => setDesktop(query.matches);
    query.addEventListener("change", change); return () => query.removeEventListener("change", change);
  }, []);
  useEffect(() => {
    if (drawer && !search) sidebarRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    else if (!drawer && hadDrawer.current && !desktop) sidebarTrigger.current?.focus();
    hadDrawer.current = drawer;
    const close = (event: KeyboardEvent) => {
      if (document.querySelector("dialog[open]")) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault(); openSearch(); return;
      }
      if (event.key === "Escape" && search) { setSearch(false); setQuery(""); return; }
      if (!drawer || desktop) return;
      if (event.key === "Escape") { setDrawer(false); sidebarTrigger.current?.focus(); }
      if (event.key === "Tab") {
        const items = [...sidebarRef.current!.querySelectorAll<HTMLElement>('a[href], button:not(:disabled), input:not(:disabled)')].filter(item => item.getClientRects().length);
        const first = items[0]; const last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close);
  }, [drawer, desktop, search]);
  function revealList() {
    if (desktop) setSidebarCollapsed(false);
    else setDrawer(true);
  }
  function openSearch() {
    revealList(); setSearch(true);
    requestAnimationFrame(() => searchRef.current?.select());
  }
  function home() {
    if (creating) return;
    selectionVersion.current++;
    setResuming(false);
    if (selected) setSaved(selected);
    setSelected(null); setDrawer(false); setError(null);
    if (archived) changeView(false);
  }
  const closingSwipe = useRef<{ x: number; y: number } | null>(null);

  function startDrawerSwipe(event: TouchEvent<HTMLElement>) {
    drawerSwipe.current = null;
    if (desktop || drawer || event.touches.length !== 1 || (window.visualViewport?.scale ?? 1) !== 1) return;
    if (event.target instanceof Element && event.target.closest("dialog, input, textarea, select, [contenteditable]")) return;
    const touch = event.touches[0]!;
    if (touch.clientX > 24) return;
    drawerSwipe.current = { id: touch.identifier, x: touch.clientX, y: touch.clientY };
  }

  function moveDrawerSwipe(event: TouchEvent<HTMLElement>) {
    const start = drawerSwipe.current;
    if (!start) return;
    const touch = event.touches[0];
    if (event.touches.length !== 1 || touch?.identifier !== start.id) {
      drawerSwipe.current = null;
      return;
    }
    const dx = touch.clientX - start.x;
    const dy = Math.abs(touch.clientY - start.y);
    if (dx < -12 || (dy > 12 && dy >= dx)) drawerSwipe.current = null;
  }

  function finishDrawerSwipe(event: TouchEvent<HTMLElement>) {
    const start = drawerSwipe.current;
    drawerSwipe.current = null;
    const touch = event.changedTouches[0];
    if (!start || desktop || drawer || event.touches.length || touch?.identifier !== start.id) return;
    const dx = touch.clientX - start.x;
    const dy = Math.abs(touch.clientY - start.y);
    if (dx >= 64 && dx >= 2 * dy) setDrawer(true);
  }

  function select(conversation: SurfaceConversation, owner = deviceId) {
    selectionVersion.current++;
    setResuming(false);
    if (owner !== deviceId) { switchTo(owner, conversation); return; }
    setSelected(conversation); setSaved(null); setDrawer(false);
  }
  async function openThread(threadId: string, owner = deviceId, force = false) {
    if (creating) return;
    const existing = pages.find(p => p.device.id === owner)?.handles.find(h => h.threadId === threadId);
    if (existing && !force) { select(existing, owner); return; }
    const version = ++selectionVersion.current;
    setResuming(true); setError(null); setDrawer(false);
    const key = threadKey(owner, threadId);
    const pending = resumes.current.get(key) ?? apiFor(owner).create({ threadId });
    resumes.current.set(key, pending);
    try {
      const conversation = await pending;
      fleet.attached(owner, conversation);
      if (version === selectionVersion.current) select(conversation, owner);
    } catch (error) { if (version === selectionVersion.current) setError(explainError(error)); }
    finally {
      if (resumes.current.get(key) === pending) resumes.current.delete(key);
      if (version === selectionVersion.current) setResuming(false);
    }
  }
  const [providerRevision, retryProviders] = useState(0);
  const [providers, setProviders] = useState<ProviderDescriptor[]>([]);
  const [provider, setProvider] = useState("");
  const needsProviders = !!dialog || !selected;
  useEffect(() => {
    if (!needsProviders) return;
    const abort = new AbortController();
    setProviders([]); setProvider("");
    void apiFor(destination).providers(abort.signal).then(value => {
      if (abort.signal.aborted) return;
      setProviders(value.providers);
      const preferred = destination === defaults.device && defaults.agent;
      const agent = preferred ? value.providers.find(entry => entry.id === preferred)
        : value.providers.find(entry => entry.isDefault) ?? value.providers[0];
      setProvider(agent?.id ?? "");
      if (preferred && !agent) setError("Your default agent is unavailable. Choose another agent.");
    }).catch(failure => { if (!abort.signal.aborted) setError(explainError(failure)); });
    return () => abort.abort();
  }, [destination, needsProviders, providerRevision, defaults]);
  const canCreate = !creating && !!provider && !!project.trim() && devices.some(d => d.id === destination);
  async function createConversation(withTask = false) {
    if ((!dialog && !withTask) || !canCreate) return;
    const task = withTask ? homeStore.snapshot() : null;
    selectionVersion.current++; setResuming(false);
    setCreating(true); setError(null);
    try {
      const client = apiFor(destination);
      const conversation = await client.create({ project: project.trim(), provider });
      let failure: string | undefined;
      let configured = false;
      try {
        await applyDefaults(client, conversation.id, provider, defaults);
        configured = true;
        if (task) await client.send(conversation.id, task.text, task.images.map(image => image.url));
      } catch (error) {
        failure = explainError(error) + (configured
          ? " Your draft is kept. Check the conversation before sending again."
          : " Could not apply your defaults. No message was sent. Check Model and effort before continuing.");
        if (task) draftFor(threadKey(destination, conversation.threadId)).restore(task.text, task.images);
      }
      if (task) homeStore.accepted(task.revision, task.images);
      if (destination !== deviceId) switchTo(destination, conversation, failure);
      else { select(conversation); setError(failure ?? null); }
      setDialog(null); setActiveOnly(false); setQuery(""); setSearch(false); changeView(false);
    } catch (error) { setError(`${explainError(error)} Refresh the conversation list before retrying if the connection dropped.`); }
    finally { setCreating(false); }
  }
  async function restore(owner: string, threadId: string) {
    if (restoreLock.current) return;
    restoreLock.current = true; setRestoring(threadKey(owner, threadId)); setRestoreError("");
    try { await apiFor(owner).restore(threadId); setActiveOnly(false); changeView(false); }
    catch (error) { setRestoreError("Could not restore conversation. " + explainError(error)); }
    finally { restoreLock.current = false; setRestoring(null); }
  }
  async function detach() {
    if (!selected || detaching) return;
    const id = selected.id;
    setDetaching(true);
    try {
      await api.detach(id);
      setSelected((current) => current?.id === id ? null : current);
      setSaved((current) => current?.id === id ? null : current);
      try { if (savedSelection()?.id === id) localStorage.removeItem(selectionKey); } catch { /* Storage is optional. */ }
      await refreshList();
    }
    catch (error) { setError(explainError(error)); }
    finally { setDetaching(false); }
  }

  const active = Boolean(controller.chat.activeTurnId);
  const waitingForAnswer = controller.approvals.some(a => a.userInput?.isBlocking);
  const status = controller.connection === "online" ? waitingForAnswer ? "Waiting for your answer" : active ? "Working" : "Connected" : controller.connection === "detached" ? "Needs attention" : controller.connection === "reconnecting" ? "Reconnecting" : "Connecting";
  const allRows = catalog.map(row => {
    if (row.device.id !== deviceId || !row.handle) return row;
    const title = names.get(row.handle.threadId) || row.title;
    if (row.handle.id !== selected?.id || controller.connection !== "online") return { ...row, title };
    const activity: ConversationRow["activity"] = waitingForAnswer ? "waiting" : controller.approvals.length ? "review" : active ? "running" : undefined;
    return { ...row, title, activity };
  });
  const activeCount = allRows.filter(row => row.activity).length;
  const rows = allRows.filter(row => (archived || !activeOnly || row.activity) && matchesRow(row, query));
  function openRow(row: ConversationRow) {
    setError(null);
    if (row.thread) void openThread(row.thread.threadId, row.device.id);
    else if (row.handle) select(row.handle, row.device.id);
  }
  function changeDevice(id: string) {
    setDestination(id); setProvider(""); setProviders([]); setError(null);
  }
  const currentName = devices.find(d => d.id === deviceId)?.name ?? "Device offline";
  function startConversation() {
    if (selected) { setDestination(defaults.device ?? deviceId); setProject(defaults.project); }
    if (!providers.length) retryProviders(n => n + 1);
    setError(null); setDialog({ title: "New conversation" }); setDrawer(false);
  }
  return <div className="app-shell">
    {drawer && <button className="drawer-backdrop" aria-label="Close conversations" onClick={() => setDrawer(false)} />}
    <aside inert={desktop ? sidebarCollapsed : !drawer} role={!desktop && drawer ? "dialog" : "complementary"} aria-hidden={!desktop && !drawer ? true : undefined} aria-modal={!desktop && drawer ? true : undefined} ref={sidebarRef} className={`sidebar ${drawer ? "sidebar-open" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""}`} aria-label="Conversations"
      onTouchStart={event => {
        const touch = event.touches[0];
        closingSwipe.current = drawer && event.touches.length === 1 && !(event.target as Element).closest("dialog,input,select") ? { x: touch.clientX, y: touch.clientY } : null;
      }}
      onTouchCancel={() => { closingSwipe.current = null; }}
      onTouchEnd={event => {
        const start = closingSwipe.current, touch = event.changedTouches[0];
        closingSwipe.current = null;
        if (start && touch && start.x - touch.clientX >= Math.max(64, 2 * Math.abs(start.y - touch.clientY))) setDrawer(false);
      }}>
      <div className="sidebar-top">
        <button className="brand" aria-label="Shepherd home" onClick={home}>shepherd</button>
        <button className="icon-button" aria-label="Search conversations" onClick={openSearch}><Search size={18} /></button>
        <button className="icon-button" aria-label={desktop ? "Collapse sidebar" : "Close conversations"} onClick={() => desktop ? setSidebarCollapsed(true) : setDrawer(false)}><PanelLeft size={17} /></button>
      </div>
      {search && <div className="search-field">
        <input ref={searchRef} aria-label="Search loaded conversations" placeholder="Search conversations" value={query} onChange={event => setQuery(event.target.value)} />
        <button aria-label="Clear search" onClick={() => { setSearch(false); setQuery(""); }}><X size={16} /></button>
      </div>}
      <div className="sidebar-create">
        <button className="new-conversation" disabled={creating} onClick={startConversation}><Plus size={18} />New conversation</button>
        <GlobalSwarms />
      </div>
      <div className="filters" aria-label="Conversation filter">
        {(["All", "Active", "Archived"] as const).map(filter => <button key={filter} aria-label={filter}
          aria-pressed={archived ? filter === "Archived" : filter === (activeOnly ? "Active" : "All")}
          onClick={() => { setRestoreError(""); setActiveOnly(filter === "Active"); if (archived !== (filter === "Archived")) changeView(!archived); }}>
          {filter}{filter === "Active" && !archived && <span>{activeCount}</span>}
        </button>)}
        <button title="Refresh conversations" aria-label="Refresh conversations" disabled={refreshingThreads} aria-busy={refreshingThreads}
          onClick={() => { setRestoreError(""); setError(null); if (!providers.length) retryProviders(n => n + 1); void refreshList(); }}><RefreshCw size={14} className={refreshingThreads ? "motion-safe:animate-spin" : ""} /></button>
      </div>
      {archived && restoreError && <p role="alert" className="notice mx-4 mb-3">{restoreError}</p>}
      {refreshingThreads && !loading && <p role="status" className="sr-only">Refreshing conversations…</p>}
      <nav className="min-h-0 flex-1 overflow-y-auto">
        {loading && <p className="px-3 py-4 text-sm text-muted">Loading conversations…</p>}
        {!loading && !rows.length && <p className="px-3 py-4 text-sm leading-6 text-dim">{query ? "No matches in loaded conversations." : archived ? "No archived conversations." : activeOnly ? "No active conversations." : "Your conversations will appear here."}</p>}
        {pages.map(page => page.error && <p key={page.device.id} className="notice">{page.device.name} · {page.error}</p>)}
        {rows.map(row => {
          const { key, device, thread, provider, title, handle } = row;
          const detail = [device.name, provider].filter(Boolean).join(" · ");
          const caption = <span className="min-w-0 flex-1 truncate text-left">{title}
            {(devices.length > 1 || archived) && <small className="block truncate text-muted">{detail}</small>}
          </span>;
          return archived && thread ? <div key={key} className="flex items-center gap-2 px-2 py-2 text-sm text-muted">
            {caption}
            <button className="button-secondary" aria-label={`Restore ${title} on ${device.name}`}
              disabled={restoring !== null || !thread.canUnarchive} title={!thread.canUnarchive ? "Restore is unavailable for this agent" : undefined}
              onClick={() => void restore(device.id, thread.threadId)}>{restoring === key ? "Restoring…" : "Restore"}</button>
          </div> : <button key={key} title={title + " · " + detail} aria-label={title} aria-description={detail + (handle ? " · " + (row.activity || "Attached") : "")} disabled={creating}
            className={`thread-button ${device.id === deviceId && selected && selected.threadId === (thread?.threadId ?? handle?.threadId) ? "thread-selected" : ""}`}
            onClick={() => openRow(row)}>{caption}{handle && !row.activity && <span className="status-dot" title="Attached" />}{row.activity && <Activity row={row} />}</button>;
        })}
        {pages.some(page => page.cursor) && <button className="mt-3 w-full rounded-lg py-2 text-xs text-muted hover:text-ink" onClick={() => void refreshList(pages)} disabled={loadingThreads || refreshingThreads}>{loadingThreads ? "Loading…" : "Load more conversations"}</button>}
      </nav>
      <div className="sidebar-footer">
        <ControlCentre rows={allRows} rosterError={fleet.rosterError} start={id => {
          startConversation();
          setDestination(id);
        }} visit={openRow} defaults={defaults} save={saveDefaults} notify={notify}
          setNotify={enabled => {
            setNotify(enabled);
            try { localStorage.setItem("shepherd.activityNotifications", String(enabled)); } catch { /* Optional storage. */ }
          }} defaultProvider={selected?.provider} devices={devices} current={deviceId} onClosed={() => { if (!desktop) sidebarTrigger.current?.focus(); }} onOpen={() => setDrawer(false)} onRecovered={async (target) => {
          if (target !== deviceId) { await refreshList(); return; }
          const previous = selected ?? savedSelection();
          setSelected(null); setSaved(previous);
          const handles = await api.conversations();
          if (previous) {
            const next = handles.conversations.find((item) => item.threadId === previous.threadId)
              ?? await api.create({ threadId: previous.threadId });
            select(next); setSaved(null);
          }
          await refreshList();
        }} />
      </div>
    </aside>
    {/* The open drawer is a modal dialog: it takes focus, traps Tab, closes on Escape, and its
        backdrop blocks the content behind it. Marking that content inert as well restyles the
        whole transcript on every open and close, which stutters on phones. */}
    <main className="main-pane" onTouchStart={startDrawerSwipe} onTouchMove={moveDrawerSwipe} onTouchEnd={finishDrawerSwipe} onTouchCancel={() => { drawerSwipe.current = null; }}>
      <header className={selected ? "main-header" : "main-header home-header"}>
        {deviceId && <span className="max-w-[25%] truncate text-xs text-accent" title={deviceId}>{currentName}</span>}
        <button ref={sidebarTrigger} className="icon-button max-sm:w-5" aria-label="Open conversations" aria-expanded={desktop ? !sidebarCollapsed : drawer} onClick={() => { if (desktop) setSidebarCollapsed(!sidebarCollapsed); else setDrawer(true); }}><Menu size={18} /></button>
        {!selected && <><h1 className="min-w-0 flex-1" aria-label="Workspace"><span className="lg:hidden brand">shepherd</span><span className="hidden lg:inline">Home</span></h1>
          <button className="header-search" onClick={openSearch} aria-label="Search"><Search size={18} /><span>Search</span><kbd>⌘ K</kbd></button>
          <Notifications rows={archived ? [] : allRows} enabled={notify} open={openRow} /></>}
        {selected && <ConversationMenu capabilities={controller.capabilities} key={selected.id} conversation={selected} title={title} status={status} disabled={controller.connection !== "online" || controller.busy || detaching} active={active || controller.approvals.length > 0} detaching={detaching || controller.busy} onDetach={() => void detach()}
          onHistoryChange={controller.refresh}
          onRename={(name) => { setNames(current => new Map(current).set(selected.threadId, name)); void refreshList(); }}
          onArchive={() => { setSelected(null); setSaved(null); try { localStorage.removeItem(selectionKey); } catch {} void refreshList(); }}
          onFork={(conversation) => { select(conversation); changeView(false); }}
        />}
      </header>
      {fleet.rosterError && <p role="status" className="notice mx-5 mt-4">{fleet.rosterError}</p>}
      {resuming && <p role="status" className="notice mx-5 mt-4">Resuming conversation…</p>}
      {error && !dialog && <div className="notice mx-5 mt-4" role="alert">{error}<button className="ml-3 underline" onClick={() => { setError(null); if (!providers.length) retryProviders(n => n + 1); void refreshList(); }}>Refresh</button></div>}
      {!selected ? <Home rows={archived ? [] : allRows} open={openRow} viewAll={only => {
        setQuery(""); setSearch(false); setActiveOnly(only); revealList();
        sidebarRef.current?.querySelector("nav")?.scrollTo(0, 0);
      }} store={homeStore} devices={devices} destination={destination} changeDevice={changeDevice} providers={providers}
        provider={provider} setProvider={setProvider} project={project} setProject={setProject} creating={creating}
        canCreate={canCreate} submit={() => void createConversation(true)} start={startConversation}>
        {saved && <button disabled={creating} onClick={() => openThread(saved.threadId)}>Resume your last conversation</button>}
      </Home> : <section className={`conversation-stage${showLatest ? " reading-history" : ""}`}>
        <div key={selected.id} className="chat-scroll" tabIndex={-1} ref={scrollRef} onScroll={event => handleScroll(event.currentTarget)}>
          <div className="chat-width chat-content pt-4 sm:pt-6">
            {controller.historyCursor && <button className="mb-6 w-full text-xs text-muted hover:text-ink" disabled={controller.loadingHistory} onClick={() => { follow.current = false; void controller.loadOlder(); }}>{controller.loadingHistory ? "Loading…" : "Load earlier messages"}</button>}
            <LocalErrorBoundary label="Conversation timeline">
              <Timeline chat={controller.chat} waitingForAnswer={waitingForAnswer} revertDisabled={!controller.capabilities?.revert || controller.connection !== "online" || controller.busy || detaching || active || controller.approvals.length > 0} replyDisabled={controller.connection !== "online" || controller.busy || (active && controller.capabilities?.steer !== true)} onReply={controller.send} onRevert={controller.revert} onReload={controller.recoverHistory} />
            </LocalErrorBoundary>
            {active && !waitingForAnswer && <div role="status" className="mt-7 flex items-center gap-2 text-xs text-muted"><span className="working-dot" />{controller.chat.activity || "Working"}</div>}
            {controller.chat.error && <p role="alert" className="notice mt-5">{controller.chat.error}</p>}
            <div className="mt-6"><Approvals approvals={controller.approvals} busy={controller.busy || controller.connection !== "online"} decide={(id, choice, answers) => controller.decide(id, choice, answers)} /></div>
          </div>
        </div>
        {showLatest && <div className="latest-dock"><button className="latest-button" aria-label="Go to latest message" title="Go to latest message" onClick={() => {
          follow.current = true;
          if (scrollRef.current) scrollToLatest(scrollRef.current);
          setShowLatest(false);
          scrollRef.current?.focus({ preventScroll: true });
        }}><Icon name="down" className="size-5!" /></button></div>}
        <div ref={composerRef} className="composer-area"><div className="composer-dock">
          {controller.error && <div role="alert" className="notice mb-3">{controller.error}</div>}
          {controller.connection === "detached" && <button className="button-secondary mb-3" onClick={() => { void openThread(selected.threadId, deviceId, true); }}>Resume conversation</button>}
          <DraftEditor key={selected.id} store={draftFor(threadKey(deviceId, selected.threadId))}
            selected={selected} controller={controller} active={active} detaching={detaching} />
        </div></div>
      </section>}
    </main>
    <dialog ref={dialogRef} className="project-dialog conversation-sheet" aria-labelledby="create-title" onCancel={(event) => { if (creating) event.preventDefault(); else setDialog(null); }} onClose={() => { if (!creating) setDialog(null); }}>
      <form onSubmit={(event) => { event.preventDefault(); void createConversation(); }}>
        <div className="mb-6 flex items-center justify-between"><h2 id="create-title" className="text-lg font-medium">{dialog?.title ?? "New conversation"}</h2><button type="button" className="icon-button" aria-label="Close" disabled={creating} onClick={() => setDialog(null)}><Icon name="close" /></button></div>
        <DevicePicker devices={devices} value={destination} disabled={creating}
          onChange={changeDevice} />
        <label htmlFor="provider" className="mb-2 block text-sm font-medium">Agent</label>
        <select id="provider" className="mb-4 block w-full rounded-lg border border-line bg-canvas p-3 text-sm text-ink" value={provider} disabled={creating || !providers.length} onChange={event => setProvider(event.target.value)}>
          {!provider && <option value="" disabled>{providers.length ? "Choose an agent" : "Loading agents…"}</option>}
          {providers.map(entry => <option key={entry.id} value={entry.id}>{entry.displayName}</option>)}
        </select>
        <label htmlFor="project" className="mb-2 block text-sm font-medium">Project</label>
        <input id="project" autoFocus value={project} onChange={(event) => setProject(event.target.value)} placeholder="owner/repo or ~/project" required maxLength={4096} disabled={creating} />
        <p className="mt-3 text-xs leading-6 text-muted">Use a GitHub repository, a path starting with ~/ or ~ for a new local workspace.</p>
        {error && <p className="notice mt-4" role="alert">{error}</p>}
        <button className="button-primary mt-6 w-full justify-center" disabled={!canCreate}>{creating ? "Preparing workspace…" : "Create conversation"}<Icon name="chevron" /></button>
      </form>
    </dialog>
  </div>;
}

function DraftEditor({ store, selected, controller, active, detaching }: {
  store: ThreadDraft;
  selected: SurfaceConversation;
  controller: ReturnType<typeof useConversation>;
  active: boolean;
  detaching: boolean;
}) {
  const draft = useSyncExternalStore(store.subscribe, store.snapshot);
  const { capabilities, modelCapabilities, connection, busy, chat } = controller;
  return <>
    <Composer steerSupported={capabilities?.steer === true} interruptSupported={capabilities?.interrupt === true}
      imageSupported={capabilities?.inputKinds.includes("image") === true && (modelCapabilities?.inputModalities == null || modelCapabilities.inputModalities.includes("image"))}
      images={draft.images} removeImage={store.removeImage} reading={draft.reading} imageError={draft.imageError}
      addFiles={store.addFiles} draft={draft.text} draftRevision={draft.revision} onDraft={store.edit} onAccepted={store.accepted}
      send={controller.send} disabled={connection !== "online"} busy={busy} active={active} interrupt={() => { void controller.interrupt(); }} />
    <ConversationControls conversation={selected} capabilities={capabilities} draft={draft.text}
      activeTurnId={chat.activeTurnId} disabled={connection !== "online" || busy || detaching}
      active={active || controller.approvals.length > 0} onHistoryChange={controller.refresh} />
  </>;
}
