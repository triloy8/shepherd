import { useEffect, useState } from "react";
import { ChevronDown, History, List, Network, UserRound, Workflow } from "../icons";
import type { SurfaceConversation } from "../../../shared/protocol/conversation";
import type { SwarmGroup } from "../../../shared/protocol/swarm";
import { useSwarms } from "./use-swarms";
import { useSwarmApi } from "./api";
import { explainError } from "../api";
import { SwarmDialog } from "./SwarmDialog";
import { WorkerInspector } from "./WorkerInspector";
import { SwarmGraph } from "./SwarmGraph";
import { makeTeam, tone, type Team, type Worker, type PickAgent } from "./team";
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

type Selection = { group: SwarmGroup; worker?: Worker; conversation: SurfaceConversation };

export function SwarmWorkspace({ manager = null, close }: { manager?: string | null; close: () => void }) {
  const api = useSwarmApi();
  const { roster, state, group } = useSwarms(manager, true);
  const [scope, focus] = useState("");
  const [list, setList] = useState(false);
  const [history, toggleHistory] = useState(false);
  const [selected, select] = useState<Selection>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const groups = manager === null ? state.groups?.filter(g => g.lifecycle === "active") ?? [] : group ? [group] : [];
  const focused = manager === null ? groups.find(g => g.id === scope) : group;
  const visible = focused ? [focused] : groups;
  const teams = visible.map(g => {
    const team = makeTeam(g, state.details.get(g.id)?.snapshot);
    if (!history) team.workers = team.workers.filter(w => !w.member.retiredAt);
    return team;
  });
  const pending = teams.flatMap(team => team.pending.map(worker => ({ team, worker })));
  const count = teams.reduce((sum, team) => sum + team.workers.length, 0);
  const failure = error || state.error || visible.map(g => state.details.get(g.id)?.error).find(Boolean);
  async function pick({ group }: Team, worker?: Worker) {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const conversation = await api.open(group.id, worker?.id ?? group.managerThreadId);
      select({ group, worker, conversation });
    } catch (e) { setError(explainError(e)); }
    finally { setBusy(false); }
  }
  const dismiss = () => select(undefined);
  return <>
    <SwarmDialog title={manager === null ? "Swarms" : "Swarm"} close={close}>
      {visible.map(g => <Observation key={g.id} id={g.id} roster={roster} />)}
      {failure && <p role="alert" className="notice">{failure}<button className="button-secondary" onClick={() => {
        setError(undefined);
        roster.refresh();
      }}>Retry</button></p>}
      {!state.online && <p role="status">Reconnecting to team updates…</p>}
      {busy && <p role="status">Opening conversation…</p>}
      {group?.lifecycle === "closed" && <p role="status">This team is closed. Its workers remain available for inspection.</p>}
      {teams.length ? <>
        <div className="mapBar">
          <div className="scope">
            <strong>{focused?.name ?? "All swarms"}{manager === null && <ChevronDown />}</strong>
            {manager === null && <select aria-label="Focus swarm" value={focused?.id ?? ""} onChange={event => focus(event.target.value)}>
              <option value="">All swarms</option>
              {groups.map(g => <option key={g.id} value={g.id}>{g.name} · {g.project}</option>)}
            </select>}
            <small>{!focused && groups.length + (groups.length === 1 ? " team · " : " teams · ")}{count} {count === 1 ? "worker" : "workers"}</small>
          </div>
          {pending.length > 0 && <button className="pendingCount" onClick={() => void pick(pending[0].team, pending[0].worker)}>
            {pending.length} review{pending.length > 1 ? "s" : ""}
          </button>}
          <div className="viewSwitch">
            <button title="Graph" aria-label="Graph" aria-pressed={!list} onClick={() => setList(false)}><Workflow /></button>
            <button title="List" aria-label="List" aria-pressed={list} onClick={() => setList(true)}><List /></button>
          </div>
        </div>
        <div className="swarmCanvas" aria-busy={busy}>
          {list ? <div className="rosters">{teams.map(team => <RosterList key={team.group.id} team={team} pick={pick} />)}</div>
            : <SwarmGraph key={JSON.stringify([focused?.id, history])} teams={teams} pick={pick} focus={focus} />}
          {visible.some(g => g.members.some(m => m.retiredAt)) &&
            <button className="retiredSwitch" onClick={() => toggleHistory(!history)}><History />{history ? "Hide retired" : "Show retired"}</button>}
        </div>
      </> : !failure && <p className="swarmEmpty" role="status">{!state.groups ? "Loading team…" :
        manager === null ? "No active swarms on this device." : "No workers yet. Ask in the chat to split work across a team."}</p>}
    </SwarmDialog>
    {selected && <WorkerInspector conversation={selected.conversation} member={selected.worker?.member} group={selected.group}
      close={dismiss} subSwarm={selected.worker?.member.role === "manager" ? <SwarmPanel conversation={selected.conversation} /> : undefined}
      focus={!focused ? () => { focus(selected.group.id); dismiss(); } : undefined} />}
  </>;
}

function RosterList({ team, pick }: { team: Team; pick: PickAgent }) {
  return <div className="tree">
    <button onClick={() => pick(team)}>
      <Network /><span>{team.group.name}<small>{team.group.project} · Manager · {team.status}</small></span>
    </button>
    <ul>{team.workers.map(w => <li key={w.id}>
      <button onClick={() => pick(team, w)}>
        <UserRound />
        <span>{w.name}<small>{w.agent}</small></span>
        <span className={"status " + tone(w.status)}><i />{w.status}</span>
        <small>{w.task}</small>
        {w.pending && w.status !== "Needs a decision" && <small>Worker needs a decision</small>}
      </button>
    </li>)}</ul>
  </div>;
}
