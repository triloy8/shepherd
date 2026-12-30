import { useEffect, useState } from "react";
import { explainError } from "../api";
import { fetchCatalog, type Catalog } from "../fleet";
import type { useDeviceRosters } from "./use-swarms";
import { swarmApi } from "./api";
import { SwarmDialog } from "./SwarmDialog";

export function NewTeam({ sources, manager, close, created }: {
  sources: ReturnType<typeof useDeviceRosters>; manager: string | null;
  close: () => void; created: (key: string) => void;
}) {
  const [device, setDevice] = useState(sources[0].device.id);
  const source = sources.find(s => s.device.id === device) ?? sources[0];
  const [thread, setThread] = useState(manager ?? "");
  const [name, setName] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [catalog, setCatalog] = useState<Catalog>();
  const [more, load] = useState<Catalog>();
  useEffect(() => {
    if (manager) return;
    const abort = new AbortController();
    fetchCatalog(source.device, false, abort.signal, more).then(page => {
      if (!abort.signal.aborted) setCatalog(page);
    }).catch(e => { if (!abort.signal.aborted) setError(explainError(e)); });
    return () => abort.abort();
  }, [source.device, manager, more]);
  const blocked = new Set(source.state.groups?.flatMap(g => [
    ...(g.lifecycle === "active" ? [g.managerThreadId] : []), ...g.members.map(m => m.threadId),
  ]));
  const eligible = new Map<string, string>();
  for (const t of catalog?.threads ?? []) if (!t.archived && !blocked.has(t.threadId)) eligible.set(t.threadId, t.name || t.preview || t.threadId);
  for (const c of catalog?.handles ?? []) if (!blocked.has(c.threadId)) eligible.set(c.threadId, c.name || eligible.get(c.threadId) || c.project);
  const valid = source.device.id === device && source.state.groups && !source.state.error && !blocked.has(thread) && (manager || eligible.has(thread));
  async function submit() {
    if (!valid || busy) return;
    setBusy(true); setError(undefined);
    try {
      const { group } = await swarmApi(source.client).create(thread, name.trim() || eligible.get(thread)?.replace(/\s+/g, " ").slice(0, 120).trim() || "Team");
      created(JSON.stringify([source.device.id, group.id]));
    } catch (e) { setError(explainError(e)); }
    finally { setBusy(false); }
  }
  return <SwarmDialog title="New team" close={close} inspector>
    <form className="swarmForm" onSubmit={e => { e.preventDefault(); void submit(); }}>
      {(sources.length > 1 || device !== source.device.id) && <label>Device<select value={device} disabled={busy} onChange={e => {
        setDevice(e.target.value); setThread(""); setCatalog(undefined); load(undefined); setError(undefined);
      }}>
        {device !== source.device.id && <option value={device} disabled>Device disconnected</option>}
        {sources.map(s => <option key={s.device.id} value={s.device.id}>{s.device.name}</option>)}</select></label>}
      {!manager && <label>Manager conversation<select required value={thread} disabled={busy} onChange={e => setThread(e.target.value)}>
        <option value="">{!catalog ? "Loading conversations…" : !eligible.size ? "No eligible conversations" : "Choose a conversation"}</option>
        {[...eligible].map(([id, title]) => <option key={id} value={id}>{title.slice(0, 100)} · {id.slice(-8)}</option>)}
      </select></label>}
      {catalog?.cursor && <button type="button" className="button-secondary" disabled={more === catalog} onClick={() => load(catalog)}>Load more conversations</button>}
      <label>Team name<input maxLength={120} value={name} onChange={e => setName(e.target.value)} placeholder="Optional" /></label>
      <p className="swarm-caption">Choose a conversation with an owner/repo project to add isolated workers.</p>
      {(error || source.state.error || catalog?.error) && <p role="alert">{error || source.state.error || catalog?.error}</p>}
      <button className="button-primary" disabled={busy || !valid}>Create team</button>
    </form>
  </SwarmDialog>;
}
