import { ScheduledWakes } from "../components/ScheduledWakes";
import BookOpen from "lucide-react/dist/esm/icons/book-open.js";
import { Logbook } from "./Logbook";
import { DirectLinks } from "../swarm/CommunicationInspector";
import { MessagesSquare } from "../icons";
import { Activity, type ConversationRow } from "../catalog";
import type { ProviderCapabilities } from "../../../shared/protocol/provider_capabilities";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import type { SurfaceConversation } from "../../../shared/protocol/conversation";
import { LocalErrorBoundary } from "./LocalErrorBoundary";
import { Archive, ChevronDown, ChevronRight, GitFork, Info, LogOut, Pencil, Shrink, Wand2, X } from "../icons";
import Ellipsis from "lucide-react/dist/esm/icons/ellipsis.js";
import Network from "lucide-react/dist/esm/icons/network.js";
import Radio from "lucide-react/dist/esm/icons/radio.js";
import { createPortal } from "react-dom";
import type { WebSettingsResponse } from "../../../shared/protocol/web";
import "../Transcript.css";
import { useApi, explainError } from "../api";

const ConversationActions = lazy(() => import("./ConversationActions").then((module) => ({ default: module.ConversationActions })));
const ConversationSkills = lazy(() => import("./ConversationSkills").then((module) => ({ default: module.ConversationSkills })));

// Only forks created in this tab have known ancestry. SurfaceConversation has no parent field.
function sourceKey(device: string, thread: string) {
  return "shepherd.fork." + JSON.stringify([device, thread]);
}

export function ConversationMenu({ conversation, host, row, metaTarget, onSwarm, title, status, disabled, active, detaching, capabilities, onHistoryChange, onRename, onArchive, onFork, onDetach }: {
  host: string; row?: ConversationRow; metaTarget?: HTMLElement | null; onSwarm: () => void;
  capabilities: ProviderCapabilities | null;
  conversation: SurfaceConversation; title: string; status: string; disabled: boolean; active: boolean; detaching: boolean;
  onHistoryChange: () => Promise<void>; onRename: (name: string) => void; onArchive: () => void;
  onFork: (conversation: SurfaceConversation) => void; onDetach: () => void;
}) {
  const api = useApi();
  const [panel, setPanel] = useState<"logbook" | "links" | "menu" | "details" | "skills" | "rename" | "archive" | "compact" | null>(null);
  const [settings, setSettings] = useState<WebSettingsResponse | null>(null);
  const [forking, setForking] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const forkLock = useRef(false);
  const [source] = useState(() => {
    try { return sessionStorage.getItem(sourceKey(api.deviceId, conversation.threadId)); }
    catch { return null; }
  });
  const firstFocus = useRef<"first" | "last">("first");
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const sheet = useRef<HTMLDialogElement>(null);
  const skills = useRef<HTMLDialogElement>(null);
  function closePanel() { setPanel(null); }
  function show(next: typeof panel, origin?: HTMLButtonElement) {
    if (origin) returnFocus.current = origin;
    setPanel(next);
  }
  useEffect(() => api.observeSettings(conversation.id, setSettings), [api, conversation.id]);
  useEffect(() => {
    if (panel === "menu" || panel === "details") {
      const dialog = sheet.current!;
      dialog.showModal();
      if (panel === "menu") {
        const items = dialog.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:enabled');
        items[firstFocus.current === "last" ? items.length - 1 : 0]?.focus();
        firstFocus.current = "first";
      }
    }
    if (panel === "skills") skills.current?.showModal();
    if (panel === null) { returnFocus.current?.focus(); returnFocus.current = null; }
  }, [panel]);
  const model = settings?.model.pendingModel ?? settings?.model.currentModel ?? settings?.effort.model;
  const effort = settings?.effort.pendingEffort ?? settings?.effort.currentEffort ?? settings?.effort.defaultEffort;
  const facts = {
    Connection: status, Host: host, Project: conversation.project, Agent: conversation.provider,
    Model: model, Effort: effort, "Conversation ID": conversation.threadId, Source: source,
  };
  async function fork() {
    if (forkLock.current || disabled || active || !capabilities?.fork) return;
    forkLock.current = true; setForking(true); setForkError(null);
    try {
      const child = await api.fork(conversation.id);
      try { sessionStorage.setItem(sourceKey(api.deviceId, child.threadId), conversation.threadId); }
      catch { /* Storage is optional. The fork itself succeeded. */ }
      closePanel();
      onFork(child);
    }
    catch (error) { setForkError(`${explainError(error)} If the connection dropped, the fork may have succeeded. Refresh the conversation list before retrying.`); }
    finally { forkLock.current = false; setForking(false); }
  }
  const connection = <span role="status" aria-label={status} aria-live="polite" className={metaTarget ? undefined : "sr-only"}>{status}</span>;
  return <>
    <h1 className="min-w-0 flex-1" aria-label={title}>
      <button className="conversation-title" title={title} aria-label="Conversation details" aria-haspopup="dialog" onClick={event => show("details", event.currentTarget)}>
        <span className="truncate">{title}</span><ChevronDown size={14} />
      </button>
    </h1>
    <button className="icon-button" aria-label="Conversation menu" aria-haspopup="dialog" aria-expanded={panel === "menu"}
      onClick={event => show("menu", event.currentTarget)}
      onKeyDown={event => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        firstFocus.current = event.key === "ArrowUp" ? "last" : "first";
        show("menu", event.currentTarget);
      }}>
      <Ellipsis size={18} />
    </button>
    {metaTarget ? createPortal(<div className="conversation-meta">
      <button aria-haspopup="dialog" title={host + " / " + conversation.project} onClick={event => show("details", event.currentTarget)}>
        <Radio size={15} /><span className="truncate">{host} / {conversation.project}</span><ChevronRight size={15} />
      </button>
      {row?.activity && (status === "Connected" || status === "Working" || status === "Waiting for your answer")
        ? <><Activity row={row} /><span className="sr-only">{connection}</span></> : connection}
    </div>, metaTarget) : connection}
    {panel === "logbook" && <Logbook key={conversation.id} conversation={conversation} close={closePanel} />}
    {panel === "links" && <DirectLinks key={conversation.id} id={conversation.id} close={closePanel} />}
    {(panel === "menu" || panel === "details") && <dialog key={panel} ref={sheet} className="conversation-sheet project-dialog" aria-labelledby="conversation-sheet-title"
      onCancel={closePanel} onClick={event => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) closePanel();
      }}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="conversation-sheet-title">{panel === "menu" ? "Options" : "Conversation details"}</h2>
        <button className="icon-button" aria-label={panel === "menu" ? "Close conversation options" : "Close conversation details"} onClick={closePanel}><X size={18} /></button>
      </div>
      {panel === "menu" ? <>
        <div role="menu" aria-label="Conversation options" className="conversation-events" onKeyDown={event => {
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled")];
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "ArrowDown" ? (index + 1) % items.length : event.key === "ArrowUp" ? (index - 1 + items.length) % items.length : event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : null;
          if (next !== null) { event.preventDefault(); items[next]?.focus(); }
        }}>
          <button role="menuitem" onClick={() => show("details")}><Info />Details<ChevronRight className="ml-auto" /></button>
          <button role="menuitem" disabled={disabled || forking || !capabilities?.rename} onClick={() => show("rename")}><Pencil />Rename</button>
          <button role="menuitem" disabled={disabled || forking || !capabilities?.skills} title={!capabilities?.skills ? "Skill controls are unavailable for this agent" : undefined} onClick={() => show("skills")}><Wand2 />Skills</button>
          <button role="menuitem" onClick={() => show("logbook")}><BookOpen />Logbook</button>
          <button role="menuitem" onClick={() => show("links")}><MessagesSquare />Direct links</button>
          <button role="menuitem" onClick={() => { closePanel(); onSwarm(); }}><Network />{row?.workers === undefined ? "Start swarm" : "View swarm"}</button>
          <button role="menuitem" disabled={disabled || active || forking || !capabilities?.fork} title={!capabilities?.fork ? "Fork is unavailable for this agent" : undefined} onClick={() => void fork()}><GitFork />{forking ? "Forking conversation…" : "Fork conversation"}</button>
          <button role="menuitem" disabled={disabled || active || forking || !capabilities?.compact} title={!capabilities?.compact ? "Compaction is unavailable for this agent" : undefined} onClick={() => show("compact")}><Shrink />Compact conversation</button>
          <button role="menuitem" disabled={detaching || forking} onClick={() => { closePanel(); onDetach(); }}><LogOut />Detach conversation</button>
          <button role="menuitem" disabled={disabled || active || forking || !capabilities?.archive} onClick={() => show("archive")}><Archive />Archive conversation</button>
        </div>
        <p className="mt-3 text-[13px] text-muted">Detach keeps work running. Reopen from the sidebar.{active && " Finish or stop outstanding work before forking, compacting or archiving."}</p>
        {forkError && <p role="alert" className="notice mt-2">{forkError}</p>}
      </> : <>
        <h3 className="my-3 text-base font-medium [overflow-wrap:anywhere]">{title}</h3>
        <ScheduledWakes id={conversation.id} />
        <dl className="conversation-details">{Object.entries(facts).map(([label, value]) => value && <div key={label}>
          <dt className="shrink-0 text-muted">{label}</dt><dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
        </div>)}</dl>
        <button className="conversation-options-link" onClick={() => show("menu")}>Conversation options<ChevronRight size={18} /></button>
      </>}
    </dialog>}
    {(panel === "rename" || panel === "archive" || panel === "compact") &&
      <LocalErrorBoundary key={`${conversation.id}:${panel}`} label="Conversation actions" onClose={closePanel}>
        <Suspense fallback={null}><ConversationActions action={panel} conversation={conversation} title={title} disabled={disabled} active={active} onOpenChange={(value) => { if (!value) closePanel(); }} onHistoryChange={onHistoryChange} onRename={onRename} onArchive={onArchive} /></Suspense>
      </LocalErrorBoundary>}
    {panel === "skills" && <LocalErrorBoundary key={conversation.id} label="Skills" onClose={closePanel}>
      <dialog ref={skills} className="conversation-sheet project-dialog settings-dialog" aria-labelledby="skills-title" onCancel={closePanel} onClose={() => { if (panel === "skills") closePanel(); }}>
        <div className="mb-5 flex items-center justify-between"><h2 id="skills-title" className="text-lg font-medium">Skills</h2><button className="icon-button" aria-label="Close skills" onClick={closePanel}><X size={18} /></button></div>
        <Suspense fallback={<p className="text-xs text-muted">Loading skills…</p>}><ConversationSkills configSupported={capabilities?.skillConfig === true} id={conversation.id} disabled={disabled || forking} /></Suspense>
      </dialog>
    </LocalErrorBoundary>}
  </>;
}
