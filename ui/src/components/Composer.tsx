import type { DraftImage } from "../image-input";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ClipboardEvent } from "react";
import { Icon } from "./Icon";

export function Composer({ draft, draftRevision, onDraft, onAccepted, images, removeImage, reading, imageError, addFiles: readFiles, send, disabled, busy, active, interrupt, imageSupported = true, steerSupported = true, interruptSupported = true, placeholder, sendIcon = "arrow" }: {
  placeholder?: string; sendIcon?: "arrow" | "arrowRight";
  draft: string; draftRevision: number; onDraft: (value: string) => void; onAccepted: (revision: number, images: DraftImage[]) => void;
  images: DraftImage[]; removeImage: (id: string) => void; send: (text: string, images: string[]) => Promise<boolean>;
  reading: boolean; imageError: string | null; addFiles: (files: File[]) => Promise<void>;
  imageSupported?: boolean; steerSupported?: boolean; interruptSupported?: boolean;
  disabled: boolean; busy: boolean; active: boolean; interrupt: () => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [expanded, setExpanded] = useState(false);
  const hasExtras = Boolean(images.length || imageError || reading);
  const resize = useEffectEvent(() => {
    const element = textarea.current;
    if (!element) return;
    // At the minimum height scrollHeight already reflects wrapping. Leave the common
    // single-line case alone and only reset taller rows so they can shrink.
    if (element.style.height) element.style.height = "";
    const height = element.scrollHeight;
    if (height > 44) element.style.height = `${height}px`;
    if (hasExtras) return;
    let wraps = height > 44;
    if (expanded && !wraps) {
      // Probe the compact width only when one line fits at full width. The two
      // column gaps and expanded textarea padding cancel, leaving two 44px buttons.
      element.style.width = "calc(100% - 88px)";
      wraps = element.scrollHeight > 44;
      element.style.width = "";
    }
    if (wraps !== expanded) setExpanded(wraps);
  });
  useLayoutEffect(() => { resize(); }, [draft, expanded, hasExtras]);
  useEffect(() => {
    const row = textarea.current?.parentElement;
    if (!row) return;
    let width: number | undefined;
    const observer = new ResizeObserver(([entry]) => {
      const next = entry.contentRect.width;
      if (width !== undefined && next !== width) resize();
      width = next;
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, []);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const readingRef = useRef(false);
  async function addFiles(files: File[]) {
    if (!imageSupported || sendingRef.current || reading || readingRef.current) return;
    readingRef.current = true;
    try { await readFiles(files); } finally { readingRef.current = false; }
  }
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  function pasteImages(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(event.clipboardData.files);
    if (!imageSupported || !files.length || sendingRef.current) return;
    event.preventDefault();
    const text = event.clipboardData.getData("text/plain");
    if (text) {
      const element = event.currentTarget;
      const remaining = Math.max(0, element.maxLength - element.value.length + element.selectionEnd - element.selectionStart);
      element.setRangeText(text.slice(0, remaining), element.selectionStart, element.selectionEnd, "end");
      onDraft(element.value);
    }
    void addFiles(files);
  }
  async function submit() {
    if ((images.length > 0 && !imageSupported) || (!draft.trim() && !images.length) || disabled || (active && !steerSupported) || busy || sendingRef.current || reading || readingRef.current) return;
    const value = draft;
    const revision = draftRevision;
    sendingRef.current = true; setSending(true);
    try {
      if (await send(value, images.map((image) => image.url))) {
        onAccepted(revision, images);
      }
    } finally { sendingRef.current = false; if (mounted.current) setSending(false); }
  }
  const stop = active && !draft.trim() && !images.length && !reading;
  const actionLabel = stop ? "Interrupt response" : active ? "Send follow-up" : "Send message";
  return <form className="composer" onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }} onDrop={(event) => { const files = Array.from(event.dataTransfer.files); if (files.length) { event.preventDefault(); void addFiles(files); } }} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <input ref={picker} type="file" multiple accept="image/png,image/jpeg,image/gif,image/webp" aria-label="Choose images" className="sr-only" disabled={!imageSupported || sending || reading} onChange={(event) => { void addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
    {images.length > 0 && <div className="flex flex-wrap gap-3 p-3" aria-label="Attached images">{images.map((image) => <figure key={image.id} className="w-24"><img src={image.url} alt={image.name} className="h-20 w-24 rounded-lg border border-line object-contain" /><figcaption className="truncate text-xs text-muted">{image.name}</figcaption><button type="button" className="text-xs underline" aria-label={`Remove ${image.name}`} disabled={sending || reading} onClick={() => removeImage(image.id)}>Remove</button></figure>)}</div>}
    {images.length > 0 && !imageSupported && <p role="alert" className="notice m-3">The selected model cannot accept these images. Remove them or choose a model that supports images.</p>}
    {imageError && <p role="alert" className="notice m-3">{imageError}</p>}
    {reading && <p role="status" className="px-3 text-xs text-muted">Reading images…</p>}
    <div className={`composer-input${expanded || hasExtras ? " composer-expanded" : ""}`}>
      <button type="button" className="icon-button attach-button" aria-label="Attach images" title={imageSupported ? "Attach images (PNG, JPEG, GIF, WebP)" : "Image messages are unavailable for this agent"} disabled={!imageSupported || sending || reading || images.length >= 4} onClick={() => picker.current?.click()}><Icon name="plus" className="size-6!" /></button>
      <textarea ref={textarea} aria-label="Message Shepherd" aria-describedby="composer-help" placeholder={placeholder ?? (active ? "Add a follow-up…" : "Message Shepherd…")}
        onPaste={pasteImages}
        value={draft} onChange={(event) => onDraft(event.target.value)} maxLength={32768} rows={1} disabled={sending}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && window.matchMedia("(pointer: fine)").matches) {
            event.preventDefault(); void submit();
          }
        }} />
      <span id="composer-help" className="sr-only">Enter to send on a keyboard. Shift + Enter for a new line. Follow-ups steer the active turn.</span>
      <button type={stop ? "button" : "submit"} className={`send-button${stop ? " stop-button" : ""}`} aria-label={actionLabel} title={actionLabel}
        disabled={disabled || (!stop && images.length > 0 && !imageSupported) || (stop ? !interruptSupported : active && !steerSupported) || busy || sending || reading || (!stop && !draft.trim() && !images.length)} onClick={stop ? interrupt : undefined}><Icon name={stop ? "stop" : sendIcon} className="size-5!" /></button>
    </div>
    {disabled && <p role="status" className="px-4 pb-2 text-xs text-dim">Waiting for connection</p>}
  </form>;
}
