import type { ModelSummary } from "../../shared/protocol/requests";
import { initialDefaults, taskDefaults, type Defaults } from "./preferences";
import { homeSections, projectChoices, validProject } from "./home-options";
import { ComposerSheet, DraftContent, DraftGallery, DraftTools } from "./components/DraftTools";
import { ProjectChoice, TaskModel, TaskSkills } from "./components/TaskSettings";
import { ArrowUpRight, Check, ArrowUp, ChevronDown, ChevronRight, FolderGit2, Laptop, Plus } from "./icons";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ProviderDescriptor } from "../../shared/protocol/providers";
import { ConversationLink, type ConversationRow } from "./catalog";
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
  project, setProject, creating, canCreate, submit, start, defaults = initialDefaults, viewSwarm, children }: {
  rows: ConversationRow[]; open: (row: ConversationRow) => void; viewAll: (active: boolean) => void;
  store: ThreadDraft; devices: Device[]; destination: string; changeDevice: (id: string) => void;
  providers: ProviderDescriptor[]; provider: string; setProvider: (id: string) => void;
  project: string; setProject: (value: string) => void; creating: boolean; canCreate: boolean;
  defaults?: Defaults; viewSwarm?: () => void; submit: (options?: Defaults) => void; start: () => void; children: React.ReactNode;
}) {
  const draft = useSyncExternalStore(store.subscribe, store.snapshot);
  const picker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [extras, toggle] = useState(false);
  const [sheet, show] = useState<"Choose agent" | "Choose device" | "Project" | "Model and effort" | "Skills" | "Draft preview" | null>(null);
  const [choice, setChoice] = useState<{ options: Defaults; model?: ModelSummary; saved: Defaults }>();
  const current = choice?.saved === defaults && choice.options.device === destination && choice.options.agent === provider ? choice : undefined;
  const options = taskDefaults(defaults, destination, provider, project, current?.options);
  const device = devices.find(item => item.id === destination);
  const agent = providers.find(p => p.id === provider);
  const caps = agent?.capabilities;
  const modalities = current?.model?.inputModalities;
  const supportsImages = caps?.inputKinds?.includes("image") && (modalities == null || modalities.includes("image"));
  const attach = supportsImages && !creating && !draft.reading;
  const hasDraft = !!draft.images.length || !!draft.text.trim();
  const ready = canCreate && !!agent && validProject(project) && !draft.reading && hasDraft && (!draft.images.length || supportsImages);
  const { active, recent } = homeSections(rows);
  const skillRows = rows.filter(row => row.device.id === destination && row.handle && (row.handle.provider ?? row.provider) === provider);
  const source = skillRows.find(row => row.handle?.project === project) ?? skillRows[0];
  const close = () => show(null);
  function edit() { close(); requestAnimationFrame(() => input.current?.focus()); }
  return <div className="home">
    <Landscape />
    <div className="home-inner">
      <Greeting />
      <form className="launch" onSubmit={event => { event.preventDefault(); if (ready) submit(options); }}
        onDragOver={event => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
        onDrop={event => { event.preventDefault(); if (attach) void store.addFiles(Array.from(event.dataTransfer.files)); }}>
        <DraftGallery images={draft.images} disabled={creating || draft.reading} remove={store.removeImage} />
        {draft.imageError && <p role="alert" className="notice">{draft.imageError}</p>}
        {draft.images.length > 0 && !supportsImages && <p role="alert">Choose an agent and model with image support or remove the images.</p>}
        <textarea ref={input} aria-label="New task" placeholder="What would you like to do?" rows={1} maxLength={32768} value={draft.text}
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
        {draft.reading && <p role="status">Reading images…</p>}
        {extras && <DraftTools attach={attach && draft.images.length < 4 ? () => picker.current?.click() : undefined}
          skills={!creating && caps?.skills ? () => show("Skills") : undefined}
          preview={hasDraft ? () => show("Draft preview") : undefined} />}
        <div className="launch-tools">
          <input type="file" ref={picker} hidden multiple accept="image/png,image/jpeg,image/gif,image/webp" disabled={!attach}
            onChange={event => { void store.addFiles(Array.from(event.target.files ?? [])); event.target.value = ""; toggle(false); }} />
          <button type="button" className="icon-button" disabled={creating} aria-label="More tools" aria-expanded={extras}
            onClick={() => toggle(!extras)}><Plus size={16} /></button>
          <button type="button" aria-label="Choose agent" aria-haspopup="dialog" disabled={creating || !providers.length}
            onClick={() => show("Choose agent")}><span>{agent?.displayName || "Select agent"}</span><ChevronDown size={14} /></button>
          <button type="button" aria-label="Model and effort" aria-haspopup="dialog" className="model-choice"
            disabled={creating || !(caps?.modelSelection || caps?.effortSelection || caps?.skills)}
            onClick={() => show("Model and effort")}>
            <span>{options.model || "Agent default"} · {options.effort || "Default"}</span><ChevronDown size={14} />
          </button>
          <button className="send-task" disabled={!ready} aria-label="Send new task"><ArrowUp size={21} /></button>
        </div>
        <div className="launch-meta">
          <button type="button" aria-label="Choose device" aria-haspopup="dialog" disabled={creating} onClick={() => show("Choose device")}>
            <Laptop size={15} /><span>{device?.name ?? "Offline"}</span>
          </button>
          /
          <button type="button" aria-label="Project" title="Choose project" aria-haspopup="dialog" disabled={creating} onClick={() => show("Project")}>
            <FolderGit2 size={15} /><span>{project || "Project"}</span>
          </button>
        </div>
      </form>
      {sheet && <ComposerSheet title={sheet} close={close}>
        {sheet === "Choose device" && devices.map(item => <button key={item.id} className="composer-event" aria-pressed={destination === item.id}
          onClick={() => { if (destination !== item.id) { setChoice(undefined); changeDevice(item.id); } edit(); }}>
          {item.name}{destination === item.id && <Check size={18}/>}
        </button>)}
        {sheet === "Choose agent" && providers.map(item => <button key={item.id} className="composer-event" aria-pressed={provider === item.id}
          onClick={() => { if (provider !== item.id) { setChoice(undefined); setProvider(item.id); } edit(); }}>
          {item.displayName}{provider === item.id && <Check size={18}/>}
        </button>)}
        {sheet === "Project" && <ProjectChoice project={project}
          choices={projectChoices(rows, destination, project, defaults.device === destination ? defaults.project : undefined)}
          save={value => { setProject(value); edit(); }} />}
        {sheet === "Model and effort" && agent && <TaskModel key={JSON.stringify([destination, provider])} agent={agent} value={options}
          change={(options, model) => setChoice({ options, model, saved: defaults })} skills={() => show("Skills")} close={close} />}
        {sheet === "Skills" && <TaskSkills device={destination} source={source?.handle?.id} text={draft.text} edit={store.edit} close={edit} />}
        {sheet === "Draft preview" && <><DraftContent text={draft.text} images={draft.images} />
          <button className="button-secondary mt-5" onClick={edit}>Back to editing</button></>}
      </ComposerSheet>}
      {!validProject(project) && <p className="notice" role="alert">Choose a repository, a path starting with ~/ or ~ for a new workspace.</p>}
      {creating && <p role="status" className="mt-4">Preparing workspace…</p>}
      <section className="home-section">
        <header><h2>In progress</h2><span>{active.length}</span>
          <button onClick={viewSwarm ?? (() => viewAll(true))}>View swarm <ArrowUpRight size={16}/></button>
        </header>
        {active.map(row => <ConversationLink key={row.key} row={row} open={open} disabled={creating} />)}
        {!active.length && <p>No active tasks. Start one above.</p>}
      </section>
      <section className="home-section">
        <header><h2>Recent</h2><button onClick={() => viewAll(false)}>View all <ChevronRight size={16}/></button></header>
        {recent.map(row => <ConversationLink key={row.key} row={row} open={open} disabled={creating} />)}
      </section>
      <div className="home-actions">{children}<button disabled={creating} onClick={start}>Start a conversation</button></div>
    </div>
  </div>;
}
