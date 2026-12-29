import { validProject } from "../home-options";
import { useEffect, useState } from "react";
import type { ProviderDescriptor } from "../../../shared/protocol/providers";
import type { ModelSummary } from "../../../shared/protocol/requests";
import { apiFor, explainError } from "../api";
import type { Device } from "../fleet";
import type { ConversationRow } from "../catalog";
import type { Defaults } from "../preferences";

export function NewConversationDefaults({ devices, current, defaults, save, rows, done }: {
  rows: ConversationRow[]; done: () => void;
  devices: Device[]; current: string; defaults: Defaults; save: (defaults: Defaults) => void;
}) {
  const [value, set] = useState(defaults);
  const target = value.device ?? current;
  const [providers, setProviders] = useState<ProviderDescriptor[]>([]);
  const [models, setModels] = useState<ModelSummary[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [revision, retry] = useState(0);
  const agent = providers.find(p => p.id === value.agent);
  const model = models.find(m => m.id === value.model);
  const caps = agent?.capabilities;
  const catalog = caps?.modelSelection && caps.modelCatalog && caps.modelCatalogScope !== "conversation";
  useEffect(() => {
    const abort = new AbortController();
    setError(""); setProviders([]);
    void apiFor(target).providers(abort.signal).then(result => {
      if (!abort.signal.aborted) setProviders(result.providers);
    }).catch(err => { if (!abort.signal.aborted) setError(explainError(err)); });
    return () => abort.abort();
  }, [target, revision]);
  useEffect(() => {
    setModels([]); setLoading(false);
    if (!catalog || !agent) return;
    const abort = new AbortController();
    const client = apiFor(target);
    async function load(provider: string) {
      setLoading(true);
      try {
        const seen = new Set<string>();
        const entries = new Map<string, ModelSummary>();
        let cursor: string | undefined;
        do {
          const result = await client.providerModels(provider, cursor, abort.signal);
          if (abort.signal.aborted) return;
          for (const entry of result.data) if (!entry.hidden) entries.set(entry.id, entry);
          cursor = result.nextCursor ?? undefined;
          if (cursor && seen.has(cursor)) throw new Error("Repeated model cursor");
          if (cursor) seen.add(cursor);
        } while (cursor);
        setModels([...entries.values()]);
      } catch (err) { if (!abort.signal.aborted) setError(explainError(err)); }
      finally { if (!abort.signal.aborted) setLoading(false); }
    }
    void load(agent.id);
    return () => abort.abort();
  }, [agent, catalog, target]);
  const efforts = model?.supportedEfforts ?? [];
  const valid = devices.some(device => device.id === target) && validProject(value.project) &&
    (!value.agent || !!agent) && (!value.model || !!model) && (!value.effort || efforts.some(e => e.value === value.effort));
  const projects = new Set(["~", "~/workspace"]);
  for (const row of rows) {
    if (row.device.id !== target) continue;
    const project = row.handle?.project || row.thread?.cwd;
    if (project && validProject(project)) projects.add(project);
  }
  useEffect(() => {
    if (!valid) return;
    const next = { ...value, project: value.project.trim() };
    if ((Object.keys(next) as (keyof Defaults)[]).some(key => next[key] !== defaults[key])) save(next);
  }, [value, valid, defaults, save]);
  return <form onSubmit={event => { event.preventDefault(); if (valid) done(); }}>
    <label>Default device
      <select value={value.device ?? "*"} onChange={event => {
        setError(""); set({ ...value, device: event.target.value === "*" ? null : event.target.value, agent: "", model: "", effort: "" });
      }}>
        <option value="*">Current device</option>
        {!devices.some(d => d.id === target) && value.device !== null && <option disabled value={target}>{target} (offline)</option>}
        {devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
      </select>
    </label>
    <label>Default agent
      <select value={value.agent} onChange={event => {
        setError(""); set({ ...value, device: target, agent: event.target.value, model: "", effort: "" });
      }}>
        <option value="">Device default</option>
        {value.agent && !agent && <option disabled value={value.agent}>{value.agent} (unavailable)</option>}
        {providers.map(p => <option key={p.id} value={p.id}>{p.displayName}</option>)}
      </select>
    </label>
    <label>Default model
      <select disabled={!catalog || loading} value={value.model} onChange={event => set({ ...value, model: event.target.value, effort: "" })}>
        <option value="">{loading ? "Loading models…" : "Agent default"}</option>
        {value.model && !model && <option disabled value={value.model}>{value.model} (unavailable)</option>}
        {models.map(m => <option key={m.id} value={m.id}>{m.displayName || m.id}</option>)}
      </select>
    </label>
    <label>Default reasoning effort
      <select disabled={!caps?.effortSelection || !efforts.length} value={value.effort} onChange={event => set({ ...value, effort: event.target.value })}>
        <option value="">Model default</option>
        {efforts.map(e => <option key={e.value} value={e.value}>{e.value}</option>)}
      </select>
    </label>
    <label>Default project
      <input list="centre-projects" value={value.project} required maxLength={4096} placeholder="owner/repo or ~/path" onChange={event => set({ ...value, project: event.target.value })} />
    </label>
    {!validProject(value.project) && <small>Use owner/repo, ~ or ~/path. Your last valid project remains saved.</small>}
    <datalist id="centre-projects">{[...projects].map(path => <option key={path} value={path} />)}</datalist>
    <div className="device-choices">{[...projects].slice(0, 5).map(project =>
      <button type="button" key={project} onClick={() => set({ ...value, project })}>{project}</button>)}</div>
    <p className="centre-hint mt-3">{!agent ? "Choosing an agent pins these defaults to its device." : !catalog ? "Choose model settings in the conversation if available." : "These defaults apply to new chats on this device with this agent."}</p>
    {error && <p className="notice" role="alert">{error} <button type="button" onClick={() => retry(n => n + 1)}>Retry</button></p>}
    <button className="button-primary mt-4" disabled={!valid}>Done</button>
  </form>;
}
