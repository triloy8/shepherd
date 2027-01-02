import { swarmStateLabels, type SwarmGroup, type SwarmObservation, type SwarmSnapshot } from "../../../shared/protocol/swarm";

export function describe(observation?: SwarmObservation) {
  const state = observation?.latestDispatch?.state ?? observation?.state;
  if (!state) return "Unavailable";
  if (state === "delivery-unconfirmed") return "Delivery unconfirmed";
  if (state === "needs-attention") return "Needs a decision";
  return swarmStateLabels[state];
}

function participantStatus(observation: SwarmObservation | undefined, waiting?: string) {
  if (observation?.pendingApprovals || observation?.state === "needs-attention") return "Needs a decision";
  if (observation?.activeTurnId || observation?.state === "running") return "Working";
  return waiting ?? describe(observation);
}

function members(group: SwarmGroup, waits: Map<string, string>, snapshot?: SwarmSnapshot) {
  const workers = group.members.map(member => {
    const observed = snapshot?.workers.find(w => w.threadId === member.threadId);
    const dispatch = observed?.latestDispatch;
    return {
      member, group,
      id: member.threadId,
      name: member.name,
      agent: member.role === "manager" ? "Manager" : observed?.conversation?.provider || "Worker",
      task: dispatch ? dispatch.task ?? "Task text unavailable." : member.assignment || "No assignment recorded.",
      status: member.retiredAt ? "Retired" : participantStatus(observed, waits.get(member.threadId)),
      pending: !!observed?.pendingApprovals || dispatch?.state === "needs-attention" || observed?.state === "needs-attention",
    };
  });
  return workers;
}

type Source = ReturnType<typeof import("./use-swarms").useDeviceRosters>[number];

export function teamsFor(source: Source, manager: string | null, showRetired: boolean) {
  const { state, device } = source;
  const groups = state.groups ?? [];
  const active = groups.filter(g => g.lifecycle === "active");
  const owner = (id: string) => groups.find(g => g.members.some(m => m.threadId === id));
  const roots = manager === null ? groups.filter(g => !owner(g.managerThreadId))
    : [active.find(g => g.managerThreadId === manager) ?? groups.filter(g => g.managerThreadId === manager).at(-1)].filter((g): g is SwarmGroup => !!g);
  return roots.map(group => {
    const children = group.members.filter(m => m.role === "manager").flatMap(m => {
      const child = active.find(g => g.managerThreadId === m.threadId)
        ?? groups.filter(g => g.managerThreadId === m.threadId).at(-1);
      return child ? [{ child, member: m }] : [];
    });
    const current = children.filter(c => !c.member.retiredAt && c.child.lifecycle === "active");
    const branch = [group, ...(showRetired ? children : current).map(c => c.child)];
    const total = group.members.length + children.reduce((sum, c) => sum + c.child.members.length, 0);
    const liveBranch = [group, ...current.map(c => c.child)];
    const waits = new Map<string, string>();
    if (group.lifecycle === "active") for (const live of liveBranch) {
      for (const wait of state.details.get(live.id)?.snapshot?.communication?.waits ?? []) {
        waits.set(wait.threadId, wait.until === "children" ? "Waiting for workers" : wait.until === "acknowledgment" ? "Waiting for acknowledgment" : "Waiting for reply");
      }
    }
    const activity = teamActivity(source, liveBranch, total, waits.size > 0);
    const workers = branch.flatMap(g => members(g, waits, state.details.get(g.id)?.snapshot)).filter(w => showRetired || !w.member.retiredAt);
    const parent = owner(group.managerThreadId);
    return {
      source, group, activity, total, title: group.name, branch, parent, workers, key: JSON.stringify([device.id, group.id]),
      status: participantStatus(state.details.get(group.id)?.snapshot?.manager, waits.get(group.managerThreadId)), pending: workers.filter(w => w.pending),
    };
  });
}
function teamActivity(source: Source, branch: SwarmGroup[], total: number, waiting: boolean) {
  const closed = branch[0].lifecycle === "closed";
  let last = 0;
  let checking = false;
  const observations: SwarmObservation[] = [];
  for (const group of branch) {
    last = Math.max(last, Date.parse(group.updatedAt) || Date.parse(group.createdAt) || 0);
    if (closed) continue;
    const detail = source.state.details.get(group.id);
    const snapshot = detail?.snapshot;
    if (!snapshot) {
      checking ||= !detail?.error && !source.state.error;
      continue;
    }
    if (snapshot.manager) observations.push(snapshot.manager);
    for (const member of group.members) {
      if (member.retiredAt) continue;
      const worker = snapshot.workers.find(w => w.threadId === member.threadId);
      if (worker) observations.push(worker);
    }
  }
  for (const o of observations) last = Math.max(last, Date.parse(o.lastActivityAt ?? "") || 0);
  const attention = observations.some(o => o.pendingApprovals || o.state === "needs-attention" || o.latestDispatch?.state === "needs-attention");
  const running = observations.some(o => o.activeTurnId || o.state === "running" || o.latestDispatch?.state === "running");
  const background = observations.some(o => o.backgroundTaskCount);
  const states = observations.map(describe);
  const status = closed ? "Closed" : attention ? "Needs a decision" : running ? "Working" : background ? "Background"
    : waiting ? "Waiting" : checking ? "Checking…" : !total ? "Empty"
    : ["Failed", "Delivery unconfirmed", "Stopped", "Unavailable", "Turn finished", "Idle"].find(label => states.includes(label)) ?? "Unavailable";
  return { last, checking, status, attention, active: !closed && (attention || running || background || waiting) };
}

export function swarmViews(all: Team[]) {
  return {
    active: all.filter(t => t.activity.active),
    attention: all.filter(t => t.activity.attention),
    history: all.filter(t => !t.activity.active && !t.activity.checking).sort((a, b) => b.activity.last - a.activity.last),
    all,
  };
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
