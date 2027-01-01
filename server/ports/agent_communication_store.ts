import type { AgentCommunication, AgentMessage, AgentWait } from "../../shared/protocol/agent_communication.js";

export type WakeRoute = Pick<AgentMessage, "id" | "groupId" | "from" | "to">;

export interface AgentCommunicationStore {
  snapshot(groupId: string): AgentCommunication;
  message(id: string): AgentMessage | undefined;
  sent(sender: string, requestId: string): AgentMessage | undefined;
  reply(requestId: string): AgentMessage | undefined;
  inbox(recipient: string, routes: { groupId: string; sender: string }[]): { inbox: AgentMessage[]; remaining: number };
  obligations(kind: "receipt" | "reply", recipient: string, routes: { groupId: string; sender: string }[]): AgentMessage[];
  acknowledge(id: string, at: string): void;
  readyAcknowledgments(recipient?: string): AgentWait[];
  wakeCandidates(recipient?: string): WakeRoute[];
  append(message: AgentMessage): void;
  wait(threadId: string): AgentWait | undefined;
  waits(): AgentWait[];
  setWait(wait: AgentWait): void;
  /** Record receipts and clear exactly the matching waits in one transaction. */
  delivered(messages: AgentMessage[], at: string, resolved?: AgentWait): void;
}
