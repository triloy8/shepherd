import { ArrowUp, ChevronDown, ChevronRight, FolderGit2, Laptop, Plus, X } from "./icons";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ProviderDescriptor } from "../../shared/protocol/providers";
import { Activity, type ConversationRow } from "./catalog";
import type { ThreadDraft } from "./drafts";
import type { Device } from "./fleet";
import { Landscape } from "./Landscape";

function Greeting() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(timer);
  }, []);
  const hour = now.getHours();
  return <div className="greeting">
    <time>{now.toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric" })}</time>
    <h2>Good {hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening"}.</h2>
  </div>;
}

export function Home({ rows, open, viewAll, store, devices, destination, changeDevice, providers, provider, setProvider,
  project, setProject, creating, canCreate, submit, start, children }: {
  rows: ConversationRow[]; open: (row: ConversationRow) => void; viewAll: (active: boolean) => void;
  store: ThreadDraft; devices: Device[]; destination: string; changeDevice: (id: string) => void;
  providers: ProviderDescriptor[]; provider: string; setProvider: (id: string) => void;
  project: string; setProject: (value: string) => void; creating: boolean; canCreate: boolean;
  submit: () => void; start: () => void; children: React.ReactNode;
}) {
  const draft = useSyncExternalStore(store.subscribe, store.snapshot);
  const picker = useRef<HTMLInputElement>(null);
  const supportsImages = providers.find(p => p.id === provider)?.capabilities?.inputKinds?.includes("image");
  const attach = supportsImages && !creating && !draft.reading;
  const ready = canCreate && !draft.reading && (draft.images.length ? supportsImages : !!draft.text.trim());
  const active = rows.filter(row => row.activity);
  const recent = rows.filter(row => !row.activity);
  function section(title: string, items: ConversationRow[], isActive: boolean) {
    if (!items.length) return null;
    return <section className="home-section">
      <header><h2>{title}</h2>{isActive && <span>{items.length}</span>}
        <button onClick={() => viewAll(isActive)}>View all <ChevronRight size={14} /></button>
      </header>
      {items.slice(0, 5).map(row => <button key={row.key} className="home-row" disabled={creating}
        aria-label={`Open ${row.title} on ${row.device.name}`} onClick={() => open(row)}>
        <span className="min-w-0"><span className="block truncate">{row.title}</span>
          <small className="block truncate">{[row.provider, row.device.name].filter(Boolean).join(" · ")}</small></span>
        <Activity row={row} />
      </button>)}
    </section>;
  }
  return <div className="home">
    <Landscape />
    <div className="home-inner">
      <Greeting />
      <form className="launch" onSubmit={event => { event.preventDefault(); if (ready) submit(); }}
        onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={event => { event.preventDefault(); if (attach) void store.addFiles(Array.from(event.dataTransfer.files)); }}>
        {!!draft.images.length && <div className="flex flex-wrap gap-2">{draft.images.map(image =>
          <button key={image.id} type="button" disabled={creating || draft.reading} aria-label={`Remove ${image.name}`} onClick={() => store.removeImage(image.id)}>
            <img className="size-14 rounded-lg object-cover" src={image.url} alt={image.name} /><X size={14} />
          </button>)}</div>}
        {draft.imageError && <p role="alert" className="notice">{draft.imageError}</p>}
        {draft.images.length > 0 && !supportsImages && <p role="alert">Choose an agent with image support or remove the images.</p>}
        <textarea aria-label="New task" placeholder="What would you like to do?" rows={1} maxLength={32768} value={draft.text}
          disabled={creating} onChange={event => store.edit(event.target.value)}
          onPaste={event => {
            if (attach && event.clipboardData.files.length) {
              if (!event.clipboardData.getData("text/plain")) event.preventDefault();
              void store.addFiles(Array.from(event.clipboardData.files));
            }
          }}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !matchMedia("(pointer: coarse)").matches) {
              event.preventDefault(); event.currentTarget.form?.requestSubmit();
            }
          }} />
        <div className="launch-tools">
          <input type="file" ref={picker} hidden multiple accept="image/png,image/jpeg,image/gif,image/webp"
            onChange={event => { void store.addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; }} />
          <button type="button" className="icon-button" disabled={!attach} aria-label="Attach images" onClick={() => picker.current?.click()}><Plus size={17} /></button>
          <label className="choice">
            <select aria-label="Task agent" value={provider} onChange={event => setProvider(event.target.value)} disabled={creating || !providers.length}>
              {!provider && <option value="" disabled>Select agent</option>}
              {providers.map(item => <option key={item.id} value={item.id}>{item.displayName}</option>)}
            </select><ChevronDown size={14} />
          </label>
          <button className="send-task" disabled={!ready} aria-label="Send new task"><ArrowUp size={21} /></button>
        </div>
        <div className="launch-meta">
          <Laptop size={15} />
          <select aria-label="Task device" value={destination} disabled={creating} onChange={event => changeDevice(event.target.value)}>
            {!devices.some(d => d.id === destination) && <option value={destination} disabled>Offline</option>}
            {devices.map(device => <option key={device.id} value={device.id}>{device.name}</option>)}
          </select>
          / <FolderGit2 size={15} />
          <input aria-label="Task project" title="GitHub owner/repo, ~/path or ~ for a new workspace" placeholder="owner/repo or ~/path"
            required maxLength={4096} disabled={creating} value={project} onChange={event => setProject(event.target.value)} />
        </div>
      </form>
      {creating && <p role="status" className="mt-4">Preparing workspace…</p>}
      <div className="home-actions">{children}<button disabled={creating} onClick={start}>Start a conversation</button></div>
      {section("In progress", active, true)}
      {section("Recent", recent, false)}
    </div>
  </div>;
}
