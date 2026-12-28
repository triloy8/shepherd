import { swarmStateLabels, type SwarmGroup, type SwarmObservation, type SwarmSnapshot } from "../../../shared/protocol/swarm";

export function describe(observation?: SwarmObservation) {
  const state = observation?.latestDispatch?.state ?? observation?.state;
  if (!state) return "Unavailable";
  if (state === "delivery-unconfirmed") return "Delivery unconfirmed";
  if (state === "needs-attention") return "Needs a decision";
  return swarmStateLabels[state];
}

export function makeTeam(group: SwarmGroup, snapshot?: SwarmSnapshot) {
  const workers = group.members.map(member => {
    const observed = snapshot?.workers.find(w => w.threadId === member.threadId);
    const dispatch = observed?.latestDispatch;
    return {
      member,
      id: member.threadId,
      name: member.name,
      agent: member.role === "manager" ? "Manager" : observed?.conversation?.provider || "Worker",
      task: dispatch ? dispatch.task ?? "Task text unavailable." : member.assignment || "No assignment recorded.",
      status: member.retiredAt ? "Retired" : describe(observed),
      pending: !!observed?.pendingApprovals || dispatch?.state === "needs-attention" || observed?.state === "needs-attention",
    };
  });
  return { group, workers, status: describe(snapshot?.manager), pending: workers.filter(w => w.pending) };
}

export type Team = ReturnType<typeof makeTeam>;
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
