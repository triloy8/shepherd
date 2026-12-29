import type { SwarmGroup } from "../../../shared/protocol/swarm.js";
import type { ConversationActivity } from "../../../shared/protocol/web.js";

type State = { running: boolean; background: boolean; failed: boolean; reviews: number; questions: number };

/** Project active descendants once, without resuming sessions or reading provider history. */
export function activityReader(groups: SwarmGroup[], read: (id: string) => State) {
  const teams = new Map(groups.filter(group => group.lifecycle === "active").map(group => [group.managerThreadId, group]));
  return (id: string): ConversationActivity => {
    const own = read(id);
    let { reviews, questions, background } = own;
    const visited = new Set([id]);
    const decisions: NonNullable<ConversationActivity["decisions"]> = [];
    function collect(parent: string) {
      for (const member of teams.get(parent)?.members ?? []) {
        if (member.retiredAt || visited.has(member.threadId)) continue;
        visited.add(member.threadId);
        const child = read(member.threadId);
        background ||= child.running || child.background;
        reviews += child.reviews;
        questions += child.questions;
        if (child.reviews || child.questions) decisions.push({ threadId: member.threadId, name: member.name, manager: parent });
        collect(member.threadId);
      }
    }
    collect(id);
    const activity = reviews ? "review" : questions ? "waiting" : own.failed && !own.running ? "failed"
      : own.running ? "running" : background ? "background" : undefined;
    return {
      activity,
      ...(teams.has(id) && { workers: visited.size - 1 }),
      ...(reviews && { approvals: reviews }),
      ...(decisions.length && { decisions }),
    };
  };
}
