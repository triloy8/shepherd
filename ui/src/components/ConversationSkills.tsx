import { useEffect, useRef, useState } from "react";
import type { WebSkillsResponse } from "../../../shared/protocol/web";
import { RefreshCw, Wand2 } from "../icons";
import { useApi, explainError } from "../api";

/** Workspace discovery and shared skill configuration, independent of model settings. */
export function ConversationSkills({ id, disabled, configSupported = true }: { id: string; disabled: boolean; configSupported?: boolean }) {
  const api = useApi();
  const [data, setData] = useState<WebSkillsResponse | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const mutation = useRef(false);
  const generation = useRef(0);
  useEffect(() => {
    const version = ++generation.current;
    const abort = new AbortController();
    setBusy(true); setData(null); setError(null); setNotice(null);
    void api.skills(id, abort.signal).then((value) => {
      if (generation.current === version) setData(value);
    }).catch((error) => {
      if (generation.current === version) setError(explainError(error));
    }).finally(() => { if (generation.current === version) setBusy(false); });
    return () => { generation.current++; abort.abort(); };
  }, [id]);

  async function change(path?: string, enabled?: boolean) {
    if (mutation.current || busy || disabled || (path !== undefined && !configSupported)) return;
    mutation.current = true; setBusy(true); setError(null); setNotice(null);
    const version = generation.current;
    try {
      if (path !== undefined && enabled !== undefined) {
        const result = await api.setSkill(id, path, enabled);
        if (version !== generation.current) return;
        setData((current) => current && ({ ...current, skills: current.skills.map((skill) => skill.path === path ? { ...skill, enabled: result.enabled } : skill) }));
        setNotice(result.enabled === enabled ? "Skill setting saved." : "Setting saved, but the effective state differs. A configuration policy may override it.");
      } else {
        const result = await api.reloadSkills(id);
        if (version !== generation.current) return;
        setData(result); setNotice("Skill discovery reloaded.");
      }
    } catch (error) {
      if (version === generation.current) {
        setData(null);
        setError(`${explainError(error)} Reload skills to check the current state before trying again.`);
      }
    } finally {
      mutation.current = false;
      if (version === generation.current) setBusy(false);
    }
  }
  const normalized = query.trim().toLowerCase();
  const count = data?.skills.length ?? 0;
  const matches = (skill: { name: string; description: string; path: string; scope: string }) => [skill.name, skill.description, skill.path, skill.scope].some((value) => value.toLowerCase().includes(normalized));
  const visible = data?.skills.some(matches);
  return <section className="mt-4 space-y-3" aria-label="Skills">
    <p className="text-xs text-muted">Available in this conversation’s workspace. Enable and disable changes update shared provider configuration and can affect other conversations. Reload after installing or editing skills.</p>
    <button className="button-secondary" disabled={disabled || busy} onClick={() => void change()}><RefreshCw size={16} />Reload skills</button>
    {busy && <p role="status" className="text-xs text-muted">Loading or updating skills…</p>}
    {error && <p role="alert" className="notice">{error}</p>}
    {notice && <p role="status" className="text-xs text-muted">{notice}</p>}
    {count > 0 && <label className="block text-xs text-muted">Filter skills<input aria-label="Filter skills" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Name, description, scope, or path" /></label>}
    {data && count === 0 && <p className="text-xs text-muted">No skills found in this workspace.</p>}
    {count > 0 && !visible && <p className="text-xs text-muted">No skills match this filter.</p>}
    {data && <div className="space-y-3">
      <p className="break-all text-xs text-muted">Workspace: {data.workspacePath}</p>
      {data.errors.map((error, index) => <p key={`${error.path}:${index}`} role="alert" className="notice break-words">{error.path}: {error.message}</p>)}
      {data.skills.filter(matches).map((skill) => <article key={skill.path} className="skill-option space-y-2" aria-label={`${skill.name} (${skill.scope})`}>
        <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="flex items-center gap-2 break-all text-sm font-medium"><Wand2 className="shrink-0 text-accent" size={16} />{skill.name}</h4><span className="mr-auto text-xs text-muted">{skill.scope} · {skill.enabled ? "Enabled" : "Disabled"}</span>
          <button className="button-secondary" aria-label={`${skill.enabled ? "Disable" : "Enable"} ${skill.name} (${skill.scope})`} disabled={disabled || busy || !configSupported} onClick={() => void change(skill.path, !skill.enabled)}>{skill.enabled ? "Disable" : "Enable"}</button>
        </div>
        <p className="break-words text-xs text-muted">{skill.description}</p>
        <details className="text-xs text-muted"><summary className="cursor-pointer">Skill path</summary><p className="mt-2 break-all">{skill.path}</p></details>
      </article>)}
    </div>}
  </section>;
}
