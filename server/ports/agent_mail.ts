import type { AgentMessage } from "../../shared/protocol/agent_communication.js";

export type MailEvent =
  | { kind: "offer"; sender: string; recipient: string; senderProject: string; recipientProject: string; requestId: string }
  | { kind: "accept" | "revoke" }
  | { kind: "message"; message: AgentMessage }
  | { kind: "delivered" | "ack"; messageId: string };

export type MailFrame = {
  source: string;
  destination: string;
  id: string;
  linkId: string;
  event: MailEvent | { kind: "committed" };
};

export type MailEndpoint = {
  receiveMail(frame: MailFrame): void;
  connectMail(send: (frame: MailFrame) => void): void;
};
