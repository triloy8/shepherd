import type { AlarmReceipt } from "../../../shared/protocol/conversation_alarms";
import { useApi } from "../api";
import type { SwarmGroup, SwarmSnapshot, SwarmInterruptResult } from "../../../shared/protocol/swarm";
import type { SurfaceConversation } from "../../../shared/protocol/conversation";
const path = (id: string) => `/swarms/${encodeURIComponent(id)}`;
export function useSwarmApi() { return swarmApi(useApi()); }

export function swarmApi({ request }: ReturnType<typeof useApi>) {
  return {
    list: (signal?: AbortSignal) => request<{ groups: SwarmGroup[] }>("/swarms", "GET", undefined, signal),
    read: (id: string, signal?: AbortSignal) => request<SwarmSnapshot>(path(id), "GET", undefined, signal),
    open: (id: string, threadId: string) => request<SurfaceConversation>(`${path(id)}/open`, "POST", { threadId }),
    create: (managerThreadId: string, name: string) => request<{group: SwarmGroup}>("/swarms", "POST", { managerThreadId, name }),
    add: (group: SwarmGroup, name: string, assignment: string, provider: string, role: string) =>
      request<{group: SwarmGroup}>(`${path(group.id)}/members`, "POST", { revision: group.revision, name, assignment, provider, role }),
    cancelWake: (group: SwarmGroup, threadId: string, id: string) =>
      request<AlarmReceipt>(`${path(group.id)}/worker-cancel-schedule`, "POST", {
        id, threadId, revision: group.revision, managerThreadId: group.managerThreadId,
      }),
    worker: (group: SwarmGroup, threadId: string, action: "interrupt" | "retire" | "decide", args: object = {}) =>
      request<{ok: true}>(`${path(group.id)}/worker-${action}`, "POST", {
        ...args, threadId, revision: group.revision, managerThreadId: group.managerThreadId,
      }),
    interrupt: (id: string, revision: number) => request<{ results: SwarmInterruptResult[] }>(`${path(id)}/interrupt`, "POST", { revision }),
  };
}
