import { useEffect, useId, useState } from "react";
import type { ProviderDescriptor } from "../../../shared/protocol/providers";
import type { ModelSummary } from "../../../shared/protocol/requests";
import type { WebSkillsResponse } from "../../../shared/protocol/web";
import { apiFor, explainError } from "../api";
import { Check, ChevronRight, RefreshCw, Wand2 } from "../icons";
import type { Defaults } from "../preferences";
import { skillMention, validProject } from "../home-options";

export function ProjectChoice({ project, choices, save }: {
  project: string; choices: string[]; save: (value: string) => void;
}) {
  const [value, setValue] = useState(project);
  return <form onSubmit={event => {
    event.preventDefault();
    if (validProject(value)) save(value.trim());
  }}>
    <label>Repository or local path
      <input autoFocus placeholder="owner/repo or ~/workspace" value={value} maxLength={4096}
        onChange={event => setValue(event.target.value)} />
    </label>
    <div className="draft-tools">
      {choices.map(option => <button key={option} type="button" aria-pressed={option === value}
        onClick={() => setValue(option)}>{option}</button>)}
    </div>
    <button className="button-primary" disabled={!validProject(value)}>Use project</button>
  </form>;
}

export function TaskModel({ agent, value, change, skills, close }: {
  agent: ProviderDescriptor; value: Defaults; change: (next: Defaults, model?: ModelSummary) => void;
  skills: () => void; close: () => void;
}) {
  const caps = agent.capabilities;
  const catalog = caps?.modelCatalog && caps.modelCatalogScope !== "conversation";
  const custom = caps?.modelCatalogAuthoritative === false || !caps?.modelCatalog;
  const [models, setModels] = useState<ModelSummary[]>([]);
  const [error, setError] = useState("");
  const [revision, retry] = useState(0);
  const [loading, setLoading] = useState(!!catalog);
  const listId = useId();
  useEffect(() => {
    if (!catalog || value.device === null) return;
    const client = apiFor(value.device);
    const abort = new AbortController();
    setLoading(true);
    setError("");
    async function read() {
      const entries = new Map<string, ModelSummary>();
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await client.providerModels(agent.id, cursor, abort.signal);
        if (abort.signal.aborted) return;
        for (const model of page.data) if (!model.hidden) entries.set(model.id, model);
        cursor = page.nextCursor || undefined;
        if (cursor && seen.has(cursor)) { setError("The agent repeated a model page."); break; }
        if (cursor) seen.add(cursor);
      } while (cursor);
      setModels([...entries.values()]);
    }
    void read().catch(error => { if (!abort.signal.aborted) setError(explainError(error)); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [agent.id, value.device, catalog, revision]);
  const selected = models.find(m => value.model ? m.id === value.model : m.isDefault);
  const options = models.map(m => <option key={m.id} value={m.id}>{m.displayName || m.id}</option>);
  const efforts = selected?.supportedEfforts;
  function choose(model: string) {
    change({ ...value, model, effort: "" }, models.find(m => model ? m.id === model : m.isDefault));
  }
  return <>
    <p className="composer-eyebrow">{agent.displayName} · Next turn</p>
    <label>Model
      {custom ? <input list={listId} disabled={!caps?.modelSelection} placeholder="Agent default"
        value={value.model} onChange={event => choose(event.target.value)} /> :
        <select disabled={loading || !caps?.modelSelection || !catalog} value={value.model} onChange={event => choose(event.target.value)}>
          <option value="">{loading ? "Loading models…" : "Agent default"}</option>
          {value.model && !selected && <option value={value.model} disabled>{value.model} (unavailable)</option>}
          {options}
        </select>}
    </label>
    {custom && <datalist id={listId}>{options}</datalist>}
    {!catalog && !custom && <p className="text-sm text-muted">This agent lists models after the conversation starts.</p>}
    {error && <p role="alert" className="notice">{error} <button type="button" className="underline" onClick={() => retry(n => n + 1)}>Retry</button></p>}
    <label>Reasoning effort
      {efforts == null && !loading && caps?.effortSelection ?
        <input placeholder="Model default" value={value.effort} onChange={event => change({ ...value, effort: event.target.value }, selected)} /> :
        <select value={value.effort} disabled={!caps?.effortSelection || !efforts?.length || loading}
          onChange={event => change({ ...value, effort: event.target.value }, selected)}>
          <option value="">Model default{selected?.defaultEffort && ` (${selected.defaultEffort})`}</option>
          {value.effort && !efforts?.some(e => e.value === value.effort) && <option disabled value={value.effort}>{value.effort}</option>}
          {efforts?.map(option => <option key={option.value} value={option.value}>{option.value}</option>)}
        </select>}
    </label>
    <button type="button" className="composer-event" disabled={!caps?.skills} onClick={skills}><Wand2 size={18} />Skills<ChevronRight size={16}/></button>
    <button type="button" className="button-primary" onClick={close}>Done</button>
  </>;
}

// Discovery is conversation-scoped. Before creation only request skills in the
// editable prompt, never mutate provider configuration or create a probe thread.
export function TaskSkills({ device, source, text, edit, close }: {
  device: string; source?: string; text: string; edit: (text: string) => void; close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [data, setData] = useState<WebSkillsResponse>();
  const [error, setError] = useState("");
  const [revision, reload] = useState(0);
  useEffect(() => {
    if (!source) return;
    const abort = new AbortController();
    setData(undefined); setError("");
    void apiFor(device).skills(source, abort.signal).then(result => {
      if (!abort.signal.aborted) setData(result);
    }).catch(error => { if (!abort.signal.aborted) setError(explainError(error)); });
    return () => abort.abort();
  }, [device, source, revision]);
  const term = query.trim().replace(/^\$/, "");
  const matches = data?.skills.filter(s => [s.name, s.description, s.scope].some(field => field.toLowerCase().includes(term.toLowerCase())));
  const manual = /^[\w.-]+$/.test(term) && !data?.skills.some(s => s.name === term);
  return <>
    <p className="text-sm text-muted">Add a skill request to your draft. Availability depends on the new workspace. Shared settings stay unchanged.</p>
    {source && !data && !error && <p role="status">Loading skills…</p>}
    {error && <p role="alert" className="notice">{error}</p>}
    {data && <p className="break-all text-xs text-muted">Suggestions from {data.workspacePath}</p>}
    {data?.errors.map((error, i) => <p role="alert" key={i}>{error.message}</p>)}
    <label>{source ? "Filter skills" : "Skill name"}
      <input value={query} onChange={event => setQuery(event.target.value)} placeholder={source ? "Filter skills" : "Enter a skill name"} />
    </label>
    {matches?.map(skill => {
      const next = skillMention(text, skill.name);
      return <button type="button" className="composer-event" key={skill.path} disabled={!skill.enabled || next === text || next.length > 32768}
        onClick={() => edit(next)}>
        <span>{skill.name}{!skill.enabled && " · Disabled"}<small className="block text-muted">{skill.description}</small></span>
        {next === text && <Check size={18}/>}
      </button>;
    })}
    {matches?.length === 0 && <p>No skills found.</p>}
    {manual && <button className="composer-event" disabled={skillMention(text, term).length > 32768 || skillMention(text, term) === text}
      onClick={() => { edit(skillMention(text, term)); setQuery(""); }}>Request ${term}</button>}
    {source && <button className="composer-event" onClick={() => reload(n => n + 1)}><RefreshCw size={16}/>Reload skills</button>}
    <button className="button-primary" onClick={close}>Done</button>
  </>;
}
