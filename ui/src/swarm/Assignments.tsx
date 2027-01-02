import { useState, type ReactNode } from "react";
import { ChevronRight } from "../icons";
import { tone, type Team, type PickAgent } from "./team";

export function WorkList({ teams, pick, children }: { teams: Team[]; pick: PickAgent; children: ReactNode }) {
  const [tasks, showTasks] = useState(false);
  return <div className="rosters">
    <div className="workModes" role="group" aria-label="List view">
      <button aria-pressed={!tasks} onClick={() => showTasks(false)}>Hierarchy</button>
      <button aria-pressed={tasks} onClick={() => showTasks(true)}>Assignments</button>
    </div>
    {tasks ? teams.map(team => <Assignments key={team.key} team={team} pick={pick} />) : children}
  </div>;
}

export function Assignments({ team, pick }: { team: Team; pick: PickAgent }) {
  return <article className="swarmTasks">
    <h3>{team.title} <small>· {team.source.device.name}</small></h3>
    {team.branch.map(group => {
      const owner = team.workers.find(worker => worker.id === group.managerThreadId);
      const workers = team.workers.filter(worker => worker.group.id === group.id);
      const messages = team.source.state.details.get(group.id)?.snapshot?.communication?.messages ?? [];
      const handoffs = new Map(messages.filter(m => m.to === group.managerThreadId &&
        (m.kind === "submit" || m.kind === "escalate")).map(m => [m.from, m]));
      return <section key={group.id}>
        <button className="taskOwner" onClick={() => pick(team, owner)}>
          <strong>{owner?.name ?? "Manager"} · {group.name}</strong><ChevronRight />
        </button>
        {!workers.length && <small>No visible assignments</small>}
        {workers.map(worker => {
          const handoff = handoffs.get(worker.id);
          return <div key={worker.id} className="taskCard">
            <button onClick={() => pick(team, worker)}>
              <strong>{worker.name}</strong>
              <span className={"status " + tone(worker.status)}>{worker.status}</span>
              <ChevronRight />
            </button>
            <p dir="auto">{worker.task}</p>
            {handoff && <details>
              <summary>Latest {handoff.kind === "submit" ? "submission" : "escalation"} to manager · <time dateTime={handoff.createdAt}>
                {new Date(handoff.createdAt).toLocaleString()}</time></summary>
              <p dir="auto">{handoff.body}</p>
            </details>}
          </div>;
        })}
      </section>;
    })}
  </article>;
}
