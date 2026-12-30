import { swarmStateLabels, type SwarmGroup, type SwarmObservation, type SwarmSnapshot } from "../../../shared/protocol/swarm";

export function describe(observation?: SwarmObservation) {
  const state = observation?.latestDispatch?.state ?? observation?.state;
  if (!state) return "Unavailable";
  if (state === "delivery-unconfirmed") return "Delivery unconfirmed";
  if (state === "needs-attention") return "Needs a decision";
  return swarmStateLabels[state];
}

function members(group: SwarmGroup, snapshot?: SwarmSnapshot) {
  const workers = group.members.map(member => {
    const observed = snapshot?.workers.find(w => w.threadId === member.threadId);
    const dispatch = observed?.latestDispatch;
    return {
      member, group,
      id: member.threadId,
      name: member.name,
      agent: member.role === "manager" ? "Manager" : observed?.conversation?.provider || "Worker",
      task: dispatch ? dispatch.task ?? "Task text unavailable." : member.assignment || "No assignment recorded.",
      status: member.retiredAt ? "Retired" : describe(observed),
      pending: !!observed?.pendingApprovals || dispatch?.state === "needs-attention" || observed?.state === "needs-attention",
    };
  });
  return workers;
}

type Source = ReturnType<typeof import("./use-swarms").useDeviceRosters>[number];

export function teamsFor(source: Source, manager: string | null, history: boolean) {
  const { state, device } = source;
  const groups = state.groups ?? [];
  const active = groups.filter(g => g.lifecycle === "active");
  const owner = (id: string) => groups.find(g => g.members.some(m => m.threadId === id));
  const roots = manager === null ? active.filter(g => !owner(g.managerThreadId))
    : [active.find(g => g.managerThreadId === manager) ?? groups.filter(g => g.managerThreadId === manager).at(-1)].filter((g): g is SwarmGroup => !!g);
  return roots.map(group => {
    const children = group.members.filter(m => m.role === "manager" && (history || !m.retiredAt)).flatMap(m => {
      const child = active.find(g => g.managerThreadId === m.threadId)
        ?? (history ? groups.filter(g => g.managerThreadId === m.threadId).at(-1) : undefined);
      return child ? [child] : [];
    });
    const branch = [group, ...children];
    const workers = branch.flatMap(g => members(g, state.details.get(g.id)?.snapshot)).filter(w => history || !w.member.retiredAt);
    const parent = owner(group.managerThreadId);
    return {
      source, group, title: group.name, branch, parent, workers, key: JSON.stringify([device.id, group.id]),
      status: describe(state.details.get(group.id)?.snapshot?.manager), pending: workers.filter(w => w.pending),
    };
  });
}
export type Team = ReturnType<typeof teamsFor>[number];
export type Worker = Team["workers"][number];
export type PickAgent = (team: Team, worker?: Worker) => void;

export function tone(status: string) {
  switch (status) {
    case "Working": return "toneRunning";
    case "Turn finished": return "toneDone";
    case "Failed": return "toneFailed";
    case "Needs a decision":
    case "Delivery unconfirmed": return "toneReview";
    default: return "";
  }
}
