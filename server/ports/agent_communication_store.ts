import type { MailFrame } from "./agent_mail.js";
import type { AgentCommunication, AgentMessage, AgentWait, Contact, ExchangeQuery } from "../../shared/protocol/agent_communication.js";

export type WakeRoute = Pick<AgentMessage, "id" | "groupId" | "from" | "to">;

export type AgentLink = {
  id: string;
  sender: string;
  recipient: string;
  senderProject: string;
  recipientProject: string;
  requestId: string;
  status: "pending" | "active" | "revoked";
};

export interface AgentCommunicationStore {
  atomic<T>(write: () => T): T;
  enqueue(frame: MailFrame): void;
  due(source: string, now: number): MailFrame[];
  nextAttempt(source: string): number | undefined;
  pendingTransfers(linkId: string): number;
  confirm(frame: MailFrame): void;
  links(threadId: string): AgentLink[];
  link(id: string): AgentLink | undefined;
  offer(link: AgentLink): AgentLink;
  updateLink(id: string, status: "active" | "revoked"): void;
  transfer(linkId: string): Contact["transfer"];
  snapshot(groupId: string, query?: ExchangeQuery): AgentCommunication;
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
