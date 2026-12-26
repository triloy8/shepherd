import { DevicePicker } from "./components/DevicePicker";
import { initialDevice, selectionKeyFor, threadKey } from "./device";
import { rowsFor, useFleet } from "./fleet";
import type { ProviderDescriptor } from "../../shared/protocol/providers";
import { createDraftStore, type ThreadDraft } from "./drafts";
import { HostControls } from "./components/HostControls";
import { HostBattery } from "./components/HostBattery";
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
import { UsageLimits } from "./components/UsageLimits";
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
  const [target, setTarget] = useState<{ id: string; handle?: SurfaceConversation }>({ id: initialDevice });
  const client = useMemo(() => apiFor(target.id), [target.id]);
  function switchTo(id: string, handle: SurfaceConversation) {
    const url = new URL(location.href);
    if (id) url.searchParams.set("device", id);
    else url.searchParams.delete("device");
    history.replaceState(null, "", url);
    setTarget({ id, handle });
  }
  return <ApiContext.Provider value={client}>
    <Workspace key={target.id} initial={target.handle} fleet={fleet} switchTo={switchTo} draftFor={draftFor} />
  </ApiContext.Provider>;
}

// Remount device-bound effects and streams together. Drafts and pagination live above this boundary.
function Workspace({ initial, fleet, switchTo, draftFor }: {
  initial?: SurfaceConversation; fleet: ReturnType<typeof useFleet>;
  switchTo: (id: string, handle: SurfaceConversation) => void; draftFor: ReturnType<typeof createDraftStore>;
}) {
  const api = useApi();
  const { deviceId } = api;
  const selectionKey = selectionKeyFor(deviceId);
  const savedSelection = () => readSelection(selectionKey);
  const { archived, changeView, devices, pages, recent: refreshRecent, refresh: refreshList, pending } = fleet;
  const currentPage = pages.find(p => p.device.id === deviceId);
  const rows = useMemo(() => rowsFor(pages), [pages]);
  const loading = !!pending && !pages.length;
  const refreshingThreads = pending === "refresh";
  const loadingThreads = pending === "more";
  const [destination, setDestination] = useState(deviceId);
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
  const [project, setProject] = useState("~");
  const [error, setError] = useState<string | null>(null);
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
    if (drawer) sidebarRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    else if (hadDrawer.current && !desktop) sidebarTrigger.current?.focus();
    hadDrawer.current = drawer;
    const close = (event: KeyboardEvent) => {
      if (!drawer || desktop) return;
      if (event.key === "Escape") { setDrawer(false); sidebarTrigger.current?.focus(); }
      if (event.key === "Tab") {
        const items = [...sidebarRef.current!.querySelectorAll<HTMLElement>('a[href], button:not(:disabled)')];
        const first = items[0]; const last = items.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close);
  }, [drawer, desktop]);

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
  const [providers, setProviders] = useState<ProviderDescriptor[]>([]);
  const [provider, setProvider] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    if (!dialog) return;
    setProviders([]); setProvider("");
    void apiFor(destination).providers(abort.signal).then(value => {
      if (!abort.signal.aborted) { setProviders(value.providers); setProvider(current => value.providers.some(entry => entry.id === current) ? current : (value.providers.find(entry => entry.isDefault) ?? value.providers[0])?.id ?? ""); }
    }).catch(failure => { if (!abort.signal.aborted) setError(explainError(failure)); });
    return () => abort.abort();
  }, [destination, dialog]);
  const canCreate = !creating && !!provider && !!project.trim() && devices.some(d => d.id === destination);
  async function createConversation() {
    if (!dialog || !canCreate) return;
    selectionVersion.current++; setResuming(false);
    setCreating(true); setError(null);
    try {
      const conversation = await apiFor(destination).create({ project: project.trim(), provider });
      select(conversation, destination); setDialog(null); changeView(false);
    } catch (error) { setError(`${explainError(error)} Refresh the conversation list before retrying if the connection dropped.`); }
    finally { setCreating(false); }
  }
  async function restore(owner: string, threadId: string) {
    if (restoreLock.current) return;
    restoreLock.current = true; setRestoring(threadKey(owner, threadId)); setRestoreError("");
    try { await apiFor(owner).restore(threadId); changeView(false); }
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
  const visibleHandles = useMemo(() => archived ? [] : pages.flatMap(({ handles, threads, device }) => {
    const stored = new Set(threads.map(thread => thread.threadId));
    return handles.filter(handle => !stored.has(handle.threadId)).map(handle => ({ device, handle }));
  }), [archived, pages]);
  const currentName = devices.find(d => d.id === deviceId)?.name ?? "Device offline";
  function startConversation() {
    setDestination(deviceId); setError(null); setDialog({ title: "New conversation" }); setProject("~"); setDrawer(false);
  }
  return <div className="app-shell">
    {drawer && <button className="drawer-backdrop" aria-label="Close conversations" onClick={() => setDrawer(false)} />}
    <aside inert={desktop ? sidebarCollapsed : !drawer} role={!desktop && drawer ? "dialog" : "complementary"} aria-hidden={!desktop && !drawer ? true : undefined} aria-modal={!desktop && drawer ? true : undefined} ref={sidebarRef} className={`sidebar ${drawer ? "sidebar-open" : ""} ${sidebarCollapsed ? "sidebar-collapsed" : ""}`} aria-label="Conversations">
      <div className="flex h-16 shrink-0 items-center justify-between px-5">
        <a href="/" className="flex items-center gap-2.5 font-semibold tracking-tight"><span className="text-lg">shepherd</span></a>
        <button className="icon-button lg:hidden" aria-label="Close conversations" onClick={() => setDrawer(false)}><Icon name="close" /></button>
      </div>
      <div className="px-4"><button className="new-conversation" disabled={creating} onClick={startConversation}><Icon name="plus" /><span>New conversation</span></button></div>
      <div className="mb-2 mt-7 flex items-center justify-between px-5 text-[10px] font-semibold uppercase tracking-[.16em] text-dim"><span>Conversations</span><button className="icon-button border border-line bg-raised/50" title="Refresh conversations" aria-label="Refresh conversations" disabled={refreshingThreads} aria-busy={refreshingThreads} onClick={() => { setRestoreError(""); setError(null); void refreshList(); }}><Icon name="refresh" className={`size-5! ${refreshingThreads ? "motion-safe:animate-spin" : ""}`} /></button></div>
      <div className="mb-3 flex gap-2 px-4" aria-label="Conversation filter"><button className="button-secondary flex-1 justify-center" aria-pressed={!archived} onClick={() => { setRestoreError(""); changeView(false); }}>Active</button><button className="button-secondary flex-1 justify-center" aria-pressed={archived} onClick={() => { setRestoreError(""); changeView(true); }}>Archived</button></div>
      {archived && restoreError && <p role="alert" className="notice mx-4 mb-3">{restoreError}</p>}
      {refreshingThreads && !loading && <p role="status" className="px-5 pb-2 text-xs text-muted">Refreshing conversations…</p>}
      <nav className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {loading && <p className="px-3 py-4 text-sm text-muted">Loading conversations…</p>}
        {!loading && !rows.length && !visibleHandles.length && <p className="px-3 py-4 text-sm leading-6 text-dim">{archived ? "No archived conversations." : "Your conversations will appear here."}</p>}
        {pages.map(page => page.error && <p key={page.device.id} className="notice">{page.device.name} · {page.error}</p>)}
        {visibleHandles.map(({ device, handle }) => <button key={threadKey(device.id, handle.threadId)}
          className={`thread-button ${device.id === deviceId && selected?.id === handle.id ? "thread-selected" : ""}`}
          onClick={() => select(handle, device.id)}>
          <Icon name="chat" /><span className="min-w-0 truncate">{handleLabel(handle, device.id)}
            <small className="block truncate text-muted">{device.name}{handle.provider && ` · ${handle.provider}`}</small>
          </span><span className="status-dot ml-auto" />
        </button>)}
        {rows.map(({ key, device, thread, handle }) => {
          const caption = <span className="min-w-0 flex-1 truncate text-left" title={label(thread)}>{label(thread)}
            <small className="block truncate text-muted">{device.name}{thread.provider && ` · ${thread.provider}`}</small>
          </span>;
          return archived ? <div key={key} className="mb-2 flex items-center gap-2 px-3 py-2 text-sm text-muted">
            {caption}
            <button className="button-secondary" aria-label={`Restore ${label(thread)} on ${device.name}`}
              disabled={restoring !== null || !thread.canUnarchive} title={!thread.canUnarchive ? "Restore is unavailable for this agent" : undefined}
              onClick={() => void restore(device.id, thread.threadId)}>{restoring === key ? "Restoring…" : "Restore"}</button>
          </div> : <button key={key} title={label(thread)} aria-label={label(thread)} aria-description={device.name + (thread.provider ? " · " + thread.provider : "")}
            className={`thread-button ${device.id === deviceId && selected?.threadId === thread.threadId ? "thread-selected" : ""}`}
            onClick={() => openThread(thread.threadId, device.id)}>
            <Icon name="chat" />{caption}{handle && <span className="status-dot ml-auto" />}
          </button>;
        })}
        {pages.some(page => page.cursor) && <button className="mt-3 w-full rounded-lg py-2 text-xs text-muted hover:text-ink" onClick={() => void refreshList(pages)} disabled={loadingThreads || refreshingThreads}>{loadingThreads ? "Loading…" : "Load more conversations"}</button>}
      </nav>
      <div className="sidebar-footer">
        <UsageLimits defaultProvider={selected?.provider} onOpen={() => setDrawer(false)} onClosed={() => { if (!desktop) sidebarTrigger.current?.focus(); }} />
        <HostControls devices={devices} current={deviceId} onClosed={() => { if (!desktop) sidebarTrigger.current?.focus(); }} onOpen={() => setDrawer(false)} onRecovered={async (target) => {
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
      <header className="main-header">
        {deviceId && <span className="max-w-[25%] truncate text-xs text-accent" title={deviceId}>{currentName}</span>}
        <button ref={sidebarTrigger} className="icon-button max-sm:w-5" aria-label="Open conversations" aria-expanded={desktop ? !sidebarCollapsed : drawer} onClick={() => { if (desktop) setSidebarCollapsed(!sidebarCollapsed); else setDrawer(true); }}><Icon name="menu" /></button>
        {!selected && <><div className="min-w-0 flex-1"><h1 className="truncate text-sm font-medium">Workspace</h1></div>{!deviceId && <HostBattery />}</>}
        {selected && <ConversationMenu capabilities={controller.capabilities} key={selected.id} conversation={selected} title={title} status={status} disabled={controller.connection !== "online" || controller.busy || detaching} active={active || controller.approvals.length > 0} detaching={detaching || controller.busy} onDetach={() => void detach()}
          onHistoryChange={controller.refresh}
          onRename={(name) => { setNames(current => new Map(current).set(selected.threadId, name)); void refreshList(); }}
          onArchive={() => { setSelected(null); setSaved(null); try { localStorage.removeItem(selectionKey); } catch {} void refreshList(); }}
          onFork={(conversation) => { select(conversation); changeView(false); }}
        />}
      </header>
      {fleet.rosterError && <p role="status" className="notice mx-5 mt-4">{fleet.rosterError}</p>}
      {resuming && <p role="status" className="notice mx-5 mt-4">Resuming conversation…</p>}
      {error && !dialog && <div className="notice mx-5 mt-4" role="alert">{error}<button className="ml-3 underline" onClick={() => { setError(null); void refreshList(); }}>Refresh</button></div>}
      {!selected ? <section className="empty-screen">
        <button className="button-primary" disabled={creating} onClick={startConversation}><Icon name="plus" />Start a conversation</button>
        {saved && <button className="mt-5 text-sm text-muted underline decoration-line underline-offset-4" onClick={() => openThread(saved.threadId)}>Resume your last conversation</button>}
      </section> : <section className={`conversation-stage${showLatest ? " reading-history" : ""}`}>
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
    <dialog ref={dialogRef} className="project-dialog" onCancel={(event) => { if (creating) event.preventDefault(); else setDialog(null); }} onClose={() => { if (!creating) setDialog(null); }}>
      <form onSubmit={(event) => { event.preventDefault(); void createConversation(); }}>
        <div className="mb-6 flex items-center justify-between"><h2 className="text-lg font-medium">{dialog?.title ?? "New conversation"}</h2><button type="button" className="icon-button" aria-label="Close" disabled={creating} onClick={() => setDialog(null)}><Icon name="close" /></button></div>
        <DevicePicker devices={devices} value={destination} disabled={creating}
          onChange={id => { setDestination(id); setProvider(""); setProviders([]); setError(null); }} />
        <label htmlFor="provider" className="mb-2 block text-sm font-medium">Agent</label>
        <select id="provider" className="mb-4 block w-full rounded-lg border border-line bg-canvas p-3 text-sm text-ink" value={provider} disabled={creating || !providers.length} onChange={event => setProvider(event.target.value)}>
          {!providers.length && <option value="">Loading agents…</option>}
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
