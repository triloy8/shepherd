import type { SurfaceConversation } from "../../../shared/protocol/conversation";
import { lazy, Suspense, useEffect, useId, useRef, useState } from "react";
import type { WebContextResponse, WebSettingsResponse } from "../../../shared/protocol/web";
import type { ProviderCapabilities } from "../../../shared/protocol/provider_capabilities";
import { useApi, explainError } from "../api";
import { LocalErrorBoundary } from "./LocalErrorBoundary";
import { ChartNoAxesColumn, ChevronDown, ChevronRight, CircleGauge, Eye, X } from "../icons";
import { DraftContent, SkillsSheet } from "./DraftTools";
import type { DraftImage } from "../image-input";
import { contextPercent, ContextUsage } from "./Usage";

const ConversationSettings = lazy(() => import("./ConversationSettings").then((module) => ({ default: module.ConversationSettings })));
const ConversationActions = lazy(() => import("./ConversationActions").then((module) => ({ default: module.ConversationActions })));

export function ConversationControls({ conversation, capabilities, activeTurnId, disabled, active, draft, images = [], onUsage, onHistoryChange }: {
  images?: readonly DraftImage[]; onUsage?: () => void;
  conversation: SurfaceConversation; capabilities: ProviderCapabilities | null; activeTurnId: string | null; disabled: boolean; active: boolean; draft: string; onHistoryChange: () => Promise<void>;
}) {
  const api = useApi();
  const [panel, setPanel] = useState<"model" | "context" | "compact" | "preview" | "skills" | null>(null);
  const [settings, setSettings] = useState<WebSettingsResponse | null>(null);
  const [context, setContext] = useState<WebContextResponse | null>(null);
  const [contextError, setContextError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const previewId = useId();
  const previewDialog = useRef<HTMLDialogElement>(null);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const contextDialog = useRef<HTMLDialogElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const modelTrigger = useRef<HTMLButtonElement>(null);
  const contextTrigger = useRef<HTMLButtonElement>(null);
  // The controller and the open settings panel both publish their fresh reads.
  useEffect(() => api.observeSettings(conversation.id, setSettings), [api, conversation.id]);
  const contextLoaded = useRef<string | null>(null);
  useEffect(() => {
    const key = JSON.stringify([conversation.id, activeTurnId, revision]);
    if (contextLoaded.current === key) return;
    contextLoaded.current = null;
    if (disabled) return;
    const abort = new AbortController();
    setContextError(null);
    void api.context(conversation.id, abort.signal).then(value => {
      if (abort.signal.aborted) return;
      contextLoaded.current = key;
      setContext(value);
    }).catch(error => {
      if (abort.signal.aborted) return;
      setContext(null);
      setContextError(explainError(error));
    });
    return () => abort.abort();
  }, [api, conversation.id, activeTurnId, disabled, revision]);
  useEffect(() => {
    if (panel === "context") contextDialog.current?.showModal(); else contextDialog.current?.close();
    if (panel === "preview") previewDialog.current?.showModal(); else previewDialog.current?.close();
    if (panel === null) { returnFocus.current?.focus(); returnFocus.current = null; }
  }, [panel]);
  function show(next: "model" | "context") {
    returnFocus.current = next === "model" ? modelTrigger.current : contextTrigger.current;
    if (next === "context") setRevision(value => value + 1);
    setPanel(next);
  }
  function close() { setPanel(null); }
  const model = settings?.model.pendingModel ?? settings?.model.currentModel ?? settings?.effort.model;
  const effort = settings?.effort.pendingEffortClear ? settings.effort.defaultEffort :
    settings?.effort.pendingEffort ?? settings?.effort.currentEffort ?? settings?.effort.defaultEffort;
  const percent = contextPercent(context?.tokenUsage);
  return <>
    <div role="group" className="conversation-tools" aria-label="Next turn controls">
      <button ref={modelTrigger} className="model-choice" aria-haspopup="dialog" aria-label="Model and effort" title={model ? `${model} · ${effort ?? "Default effort"} — applies to the next turn` : "Choose model and effort for the next turn"} disabled={disabled || (!capabilities?.modelSelection && !capabilities?.effortSelection)} onClick={() => show("model")}>
        <span className="truncate">{model ? `${model} · ${effort ?? "Default effort"}` : "Model and effort"}</span><ChevronDown size={14} />
      </button>
      {(!!draft.trim() || images.length > 0) && <button ref={previewTrigger} className="preview-choice" aria-haspopup="dialog" aria-label="Preview draft" title="Preview Markdown" onClick={() => { returnFocus.current = previewTrigger.current; setPanel("preview"); }}><Eye size={16} /></button>}
      <button ref={contextTrigger} className="context-choice" aria-haspopup="dialog" aria-label="Conversation context" title="View context usage" disabled={disabled} onClick={() => show("context")}><CircleGauge size={16} /><span>{percent === null ? "Context" : `${percent}%`}</span></button>
    </div>
    <dialog ref={previewDialog} className="conversation-sheet project-dialog settings-dialog draft-preview" aria-labelledby={previewId} onCancel={close} onClose={() => { if (panel === "preview") close(); }}>
      <div className="mb-5 flex items-center justify-between"><h2 id={previewId} className="text-lg font-medium">Draft preview</h2><button className="icon-button" aria-label="Close draft preview" onClick={close}><X size={18} /></button></div>
      {panel === "preview" && <DraftContent text={draft} images={images} />}
      <button className="button-secondary mt-5" onClick={() => { returnFocus.current = modelTrigger.current?.closest(".composer-dock")?.querySelector<HTMLTextAreaElement>("textarea") ?? previewTrigger.current; close(); }}>Back to editing</button>
    </dialog>
    {panel === "skills" && <SkillsSheet id={conversation.id} disabled={disabled || !capabilities?.skills}
      configSupported={capabilities?.skillConfig === true} close={close} />}
    {panel === "model" && <LocalErrorBoundary key={conversation.id} label="Model and effort" onClose={close}>
      <Suspense fallback={null}><ConversationSettings agent={conversation.provider} onSkills={capabilities?.skills ? () => setPanel("skills") : undefined}
        modelCatalogAuthoritative={capabilities?.modelCatalogAuthoritative !== false} modelCatalog={capabilities?.modelCatalog === true} modelSelection={capabilities?.modelSelection === true} effortSelection={capabilities?.effortSelection === true} id={conversation.id} activeTurnId={activeTurnId} disabled={disabled} open onOpenChange={value => { if (!value) close(); }} onSaved={() => { setRevision(value => value + 1); void onHistoryChange(); }} /></Suspense>
    </LocalErrorBoundary>}
    <dialog ref={contextDialog} className="conversation-sheet project-dialog settings-dialog" aria-labelledby="context-title" onCancel={close} onClose={() => { if (panel === "context") close(); }}>
      <div className="mb-5 flex items-center justify-between"><h2 id="context-title" className="text-lg font-medium">Conversation context</h2><button className="icon-button" aria-label="Close context" onClick={close}><X size={18} /></button></div>
      {contextError ? <p role="alert" className="notice">{contextError}</p> : context ? <ContextUsage usage={context.tokenUsage} /> : <p className="text-xs text-muted">Loading context…</p>}
      {onUsage && <button className="composer-event" onClick={() => {
        returnFocus.current = null;
        contextDialog.current?.close();
        close();
        onUsage();
      }}><ChartNoAxesColumn size={18} />Usage &amp; limits<ChevronRight size={16} /></button>}
      <p className="mt-4 text-sm text-muted">Compaction summarizes earlier turns for the model. The visible history stays intact.</p>
      <div className="mt-5 flex flex-wrap gap-2"><button className="button-primary" disabled={disabled || active || !capabilities?.compact} title={!capabilities?.compact ? "Compaction is unavailable for this agent" : undefined} onClick={() => setPanel("compact")}>Compact conversation</button><button className="button-secondary" disabled={disabled} onClick={() => setRevision(value => value + 1)}>Refresh context</button></div>
      {active && capabilities?.compact && <p className="mt-3 text-xs text-muted">Compaction is available after the current turn and approvals finish.</p>}
    </dialog>
    {panel === "compact" && <LocalErrorBoundary key={conversation.id} label="Compact conversation" onClose={close}>
      <Suspense fallback={null}><ConversationActions action="compact" conversation={conversation} title="" disabled={disabled} active={active} onOpenChange={value => { if (!value) close(); }} onHistoryChange={() => { setRevision(value => value + 1); return onHistoryChange(); }} onRename={() => {}} onArchive={() => {}} /></Suspense>
    </LocalErrorBoundary>}
  </>;
}
