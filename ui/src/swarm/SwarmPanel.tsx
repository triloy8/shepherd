import { useEffect, useState, useRef } from "react";
import { Plus, ChevronLeft, ChevronDown, History, List, MessagesSquare, Network, UserRound, Workflow } from "../icons";
import type { SurfaceConversation } from "../../../shared/protocol/conversation";
import { NewTeam } from "./NewTeam";
import type { Device } from "../fleet";
import type { ConversationRow } from "../catalog";
import { useDeviceRosters, useSwarms, useTeamTitles } from "./use-swarms";
import { swarmApi } from "./api";
import { ApiContext, explainError, useApi } from "../api";
import { SwarmDialog } from "./SwarmDialog";
import { WorkerInspector } from "./WorkerInspector";
import { CommunicationInspector, type Exchange } from "./CommunicationInspector";
import { WorkList } from "./Assignments";
import { SwarmGraph } from "./SwarmGraph";
import { swarmViews, teamsFor, tone, type Team, type Worker, type PickAgent } from "./team";
import type { SwarmRoster } from "./roster";
import "../Swarm.css";

export function SwarmPanel({ conversation }: { conversation: SurfaceConversation }) {
  const [open, setOpen] = useState(false);
  const { group, state } = useSwarms(conversation.threadId, false);
  const countLabel = state.error ? "?" : state.groups ? group?.members.length ?? 0 : "…";
  return <>
    <button className="icon-button w-auto min-w-11 border border-line bg-raised px-1 text-xs font-medium whitespace-nowrap tabular-nums text-ink hover:border-accent/50 sm:px-2" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>Swarm · {countLabel}</button>
    {open && <SwarmWorkspace manager={conversation.threadId} close={() => setOpen(false)} />}
  </>;
}

// Keep subscriptions stable when a live update adds or removes another team.
function Observation({ id, roster }: { id: string; roster: SwarmRoster }) {
  useEffect(() => roster.observe(id), [id, roster]);
  return null;
}

type Selection = { key: string; id?: string; conversation: SurfaceConversation };
type WorkspaceProps = {
  manager?: string | null;
  workerId?: string;
  communication?: boolean;
  devices?: Device[];
  rows?: ConversationRow[];
  close: () => void;
  openManager?: (threadId: string, deviceId: string) => void;
};

const labels = { active: "Active swarms", attention: "Needs attention", history: "History", all: "All swarms" };
type View = keyof typeof labels;
const filters = Object.keys(labels) as View[];

export function SwarmWorkspace({ manager = null, workerId, communication, devices, rows = [], openManager, close }: WorkspaceProps) {
  const local = useApi();
  const sources = useDeviceRosters(manager === null ? devices : devices?.filter(d => d.id === local.deviceId));
  const [scope, focus] = useState("");
  const [layout, setLayout] = useState<"graph" | "list" | "communication">(communication ? "communication" : "graph");
  const [exchange, inspect] = useState<Exchange>();
  const [view, setView] = useState<View>("active");
  const [showRetired, setShowRetired] = useState(false);
  const [creating, create] = useState(false);
  const [selected, select] = useState<Selection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const deepLink = useRef<string | undefined>(undefined);
  const all = useTeamTitles(sources.flatMap(source => teamsFor(source, manager, showRetired)), rows);
  const focused = all.find(team => team.key === scope) ?? (manager === null ? undefined : all[0]);
  const views = swarmViews(all);
  const teams = focused ? [focused] : views[view];
  const inHistory = !focused && view === "history";
  const checking = all.some(t => t.activity.checking);
  function changeScope(value: string) {
    inspect(undefined);
    if (filters.includes(value as View)) {
      setView(value as View);
      focus("");
      setShowRetired(false);
    } else {
      focus(value);
      setShowRetired(view === "history");
    }
  }
  const pending = teams.flatMap(team => team.pending.map(worker => ({ team, worker })));
  const count = teams.reduce((sum, team) => sum + (inHistory ? team.total : team.workers.length), 0);
  const chosen = all.find(team => team.key === selected?.key);
  const worker = chosen?.workers.find(w => w.id === selected?.id);
  const refresh = () => sources.forEach(s => s.roster.refresh());
  const loading = sources.some(s => !s.state.groups && !s.state.error);
  const detailError = all.flatMap(t => t.branch.map(g => t.source.state.details.get(g.id)?.error)).find(Boolean);
  async function pick(team: Team, worker?: Worker) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const group = worker?.group ?? team.group;
      const conversation = await swarmApi(team.source.client).open(group.id, worker?.id ?? group.managerThreadId);
      select({ key: team.key, id: worker?.id, conversation });
    } catch (e) { setError(explainError(e)); }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!workerId || busy) return;
    const link = JSON.stringify([local.deviceId, manager, workerId]);
    if (deepLink.current === link) return;
    const source = sources.find(s => s.client === local);
    if (!source?.state.groups) return;
    const team = teamsFor(source, manager, true).find(t => t.workers.some(w => w.id === workerId));
    const target = team?.workers.find(w => w.id === workerId);
    if (!team || !target) {
      if (!error) setError("This worker is no longer available in this swarm.");
      return;
    }
    deepLink.current = link;
    if (target.member.retiredAt || !all.some(t => t.workers.some(w => w.id === workerId && t.source.client === local))) setShowRetired(true);
    focus(team.key);
    void pick(team, target);
  }, [workerId, manager, local, sources, busy]);
  const dismiss = () => select(undefined);
  const global = manager === null;
  const current = sources.find(s => s.client === local)!;
  const canCreate = global || (!focused && !current.state.groups?.some(g => g.members.some(m => m.threadId === manager)));
  return <>
    <SwarmDialog title={global ? "Swarms" : "Swarm"} close={close} workspace={global}
      actions={canCreate && <button className="createTeam" onClick={() => create(true)}><Plus size={16}/> New team</button>}>
      {all.flatMap(t => t.branch.filter(g => g.lifecycle === "active" || focused === t || (!focused && view === "all")).map(g => <Observation key={JSON.stringify([t.key, g.id])} id={g.id} roster={t.source.roster} />))}
      {sources.map(s => s.state.error ? <p key={s.device.id} role="alert">{s.device.name} · {s.state.error}
        <button className="button-secondary" onClick={s.roster.refresh}>Retry</button></p> : !s.state.online && s.state.groups &&
        <p key={s.device.id} role="status">{s.device.name} · Reconnecting to team updates…</p>)}
      {(error || detailError) && <p role="alert">{error || detailError}<button className="button-secondary" onClick={() => {
        setError(undefined); refresh();
      }}>Retry</button></p>}
      {busy && <p role="status">Opening conversation…</p>}
      {focused?.group.lifecycle === "closed" && <p role="status">This team is closed. Its workers remain available for inspection.</p>}
      {all.length ? <div className="swarmBody">
        {global && <nav aria-label="Swarms" className="swarmNav">
          {filters.map(v => <button key={v} aria-pressed={!focused && view === v} onClick={() => changeScope(v)}>
            {v === "history" ? <History size={17}/> : <Network size={17}/>}{labels[v]} · {views[v].length}
          </button>)}
          {all.map(t => <button key={t.key} aria-pressed={t === focused} onClick={() => changeScope(t.key)}>
            <Network size={16}/><span>{t.title}<small>{t.source.device.name} · {t.workers.length} workers</small></span>
          </button>)}
        </nav>}
        <section className="swarmStage" aria-label="Swarm workspace">
          <div className="mapBar">
            {global && focused && <button className="swarmBack" aria-label={"Back to " + labels[view]} onClick={() => changeScope(view)}><ChevronLeft /></button>}
            <div className="scope">
              <strong>{focused?.title ?? labels[view]}{global && <ChevronDown />}</strong>
              {global && <select aria-label="Focus swarm" value={focused?.key ?? view} onChange={event => changeScope(event.target.value)}>
                <optgroup label="Views">{filters.map(v => <option key={v} value={v}>{labels[v]} · {views[v].length}</option>)}</optgroup>
                <optgroup label="Teams">
                {all.map(t => <option key={t.key} value={t.key}>{t.title} · {t.source.device.name} · {t.group.project}</option>)}
                </optgroup>
              </select>}
              <small>{!focused && teams.length + (teams.length === 1 ? " team · " : " teams · ")}{count} {count === 1 ? "worker" : "workers"}</small>
            </div>
            {!inHistory && pending.length > 0 && <button className="pendingCount" onClick={() => void pick(pending[0].team, pending[0].worker)}>
              {pending.length} review{pending.length > 1 ? "s" : ""}
            </button>}
            {!inHistory && teams.length > 0 && <div className="viewSwitch">
              <button title="Graph" aria-label="Graph" aria-pressed={layout === "graph"} onClick={() => setLayout("graph")}><Workflow /></button>
              <button title="List" aria-label="List" aria-pressed={layout === "list"} onClick={() => setLayout("list")}><List /></button>
              <button title="Communication" aria-label="Communication" aria-pressed={layout === "communication"} onClick={() => { inspect(undefined); setLayout("communication"); }}><MessagesSquare /></button>
            </div>}
          </div>
          {!teams.length ? <div className="swarmEmpty">
            <p role="status">{checking || loading ? "Checking swarms…" : view === "attention" ? "No teams need a decision."
              : inHistory ? "No past swarms." : "No active swarms."}</p>
            {!inHistory && views.history.length > 0 && <button className="button-secondary" onClick={() => changeScope("history")}>View history</button>}
          </div> : inHistory ? <div className="swarmHistory">
            {teams.map(t => <button key={t.key} onClick={() => changeScope(t.key)}>
              <span>{t.title}</span><small className={"status " + tone(t.activity.status)}>{t.activity.status}</small>
              <small>{t.source.device.name} · {t.group.project}</small>
              <small>{t.total} {t.total === 1 ? "worker" : "workers"}</small>
              <small>{t.activity.last ? <time dateTime={new Date(t.activity.last).toISOString()}>
                {new Date(t.activity.last).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
              </time> : "Activity time unavailable"}</small>
            </button>)}
          </div> : <div className="swarmCanvas" aria-busy={busy}>
            {layout === "communication" ? <CommunicationInspector key={JSON.stringify([focused?.key, view, exchange])} teams={teams}
                exchange={exchange} back={() => { inspect(undefined); setLayout("graph"); }} />
              : layout === "list" ? <WorkList key={focused?.key ?? view} teams={teams} pick={pick}>{teams.map(team => <RosterList key={team.key} team={team} pick={pick} />)}</WorkList>
              : <SwarmGraph key={JSON.stringify([focused?.key, view, showRetired])} teams={teams} pick={pick} focus={focus} inspect={value => { inspect(value); setLayout("communication"); }} />}
            {teams.some(t => t.branch.some(g => g.members.some(m => m.retiredAt))) &&
              <button className="retiredSwitch" onClick={() => setShowRetired(!showRetired)}><History />{showRetired ? "Hide retired" : "Show retired"}</button>}
          </div>}
        </section>
      </div> : <p className="swarmEmpty" role="status">{loading ? "Loading team…" :
        global ? "No active swarms. Choose New team to start from a conversation." : "No workers yet. Ask in the chat to split work across a team."}</p>}
    </SwarmDialog>
    {creating && <NewTeam sources={sources} manager={manager} close={() => create(false)}
      created={key => { refresh(); focus(key); create(false); }} />}
    {chosen && selected && (!selected.id || worker) && <ApiContext.Provider value={chosen.source.client}>
      <WorkerInspector key={selected.conversation.id} conversation={selected.conversation} worker={worker} team={chosen} close={dismiss}
        subSwarm={worker?.member.role === "manager" ? <SwarmPanel conversation={selected.conversation} /> : undefined}
        openManager={openManager && (() => { close(); openManager(chosen.parent?.managerThreadId ?? chosen.group.managerThreadId, chosen.source.device.id); })}
        focus={!focused ? () => { focus(chosen.key); dismiss(); } : undefined} />
    </ApiContext.Provider>}
  </>;
}

function RosterList({ team, pick }: { team: Team; pick: PickAgent }) {
  function branch(id: string): React.ReactNode {
    const children = team.workers.filter(w => w.group.managerThreadId === id);
    if (!children.length) return null;
    return <ul>{children.map(w => <li key={w.id}>
      <button onClick={() => pick(team, w)}>
        <UserRound />
        <span>{w.name}<small>{w.agent}</small></span>
        <span className={"status " + tone(w.status)}><i />{w.status}</span>
        <small className="assignment-preview">{w.task}</small>
        {w.pending && w.status !== "Needs a decision" && <small>Worker needs a decision</small>}
      </button>
      {branch(w.id)}
    </li>)}</ul>;
  }
  return <div className="tree">
    <button onClick={() => pick(team)}>
      <Network /><span>{team.title}<small>{team.source.device.name} · {team.group.project} · Manager · {team.status}</small></span>
    </button>
    {branch(team.group.managerThreadId)}
  </div>;
}
