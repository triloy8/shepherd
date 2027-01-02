export type Delivery = "silent" | "queued" | "wake" | "urgent";

export type AgentMessage = {
  id: string;
  groupId: string;
  from: string;
  to: string;
  kind: "message" | "request" | "reply" | "submit" | "escalate";
  body: string;
  delivery: Delivery;
  createdAt: string;
  requestId: string;
  replyTo?: string;
  receivedAt?: string;
  deliveredAt?: string;
  acknowledgment?: "required";
  acknowledgedAt?: string;
  acknowledgmentUnavailable?: string;
};

export type AgentWait = {
  threadId: string;
  groupId: string;
  until: "acknowledgment" | "reply" | "children";
  messageId?: string;
  createdAt: string;
};

export type ExchangeQuery = { before?: string; pair?: [string, string]; request?: string };

export type Contact = {
  linkId: string;
  peer: { deviceId: string; threadId: string };
  peerProject: string;
  crossDevice: boolean;
  status: "active" | "pending" | "suspended";
  incoming: boolean;
  transfer?: { count: number; attempts: number; retryAt: number; kind: string; messageId?: string };
};

export type AgentCommunication = {
  messages: (AgentMessage & { replies?: number })[];
  before?: string;
  request?: AgentMessage;
  teamContact?: boolean;
  waits: AgentWait[];
};

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value
    && !/[\u0000-\u001f\u007f]/.test(value);
}

function timestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function validMessage(message: AgentMessage): boolean {
  return !!message && identifier(message.id) && identifier(message.groupId)
    && identifier(message.from) && identifier(message.to) && identifier(message.requestId)
    && ["message", "request", "reply", "submit", "escalate"].includes(message.kind)
    && ["silent", "queued", "wake", "urgent"].includes(message.delivery)
    && typeof message.body === "string" && message.body.trim().length > 0
    && timestamp(message.createdAt)
    && (message.replyTo === undefined || identifier(message.replyTo))
    && (message.acknowledgment === undefined || (message.acknowledgment === "required" && ["message", "request"].includes(message.kind)))
    && (message.acknowledgedAt === undefined || (message.acknowledgment === "required" && !!message.deliveredAt && timestamp(message.acknowledgedAt)))
    && (message.receivedAt === undefined || timestamp(message.receivedAt))
    && (message.deliveredAt === undefined || timestamp(message.deliveredAt));
}

function validWait(wait: AgentWait): boolean {
  return !!wait && identifier(wait.threadId) && identifier(wait.groupId)
    && (wait.until === "acknowledgment" || wait.until === "reply" || wait.until === "children")
    && (wait.until === "children" ? wait.messageId === undefined : identifier(wait.messageId))
    && timestamp(wait.createdAt);
}

export function isAgentCommunication(value: unknown): value is AgentCommunication {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { messages, waits } = value as AgentCommunication;
  if (!Array.isArray(messages) || !Array.isArray(waits)) return false;
  const ids = new Set<string>();
  for (const message of messages) {
    if (!validMessage(message) || ids.has(message.id)) return false;
    ids.add(message.id);
  }
  for (const wait of waits) if (!validWait(wait)) return false;
  return true;
}
