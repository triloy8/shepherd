import { randomUUID } from "node:crypto";
import type { AgentMessage } from "../../../shared/protocol/agent_communication.js";
import type { AgentCommunicationStore, AgentLink } from "../../ports/agent_communication_store.js";
import type { MailEvent, MailFrame } from "../../ports/agent_mail.js";

const device = /^[A-Za-z0-9_-]{1,128}$/;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const slug = /^[\w.-]+\/[\w.-]+$/;
const identifier = (v: string, limit: number) => typeof v === "string" && v.length > 0 && v.length <= limit &&
  v.trim() === v && !/[\x00-\x1f\x7f]/.test(v);

// Only storage keys use this namespace. Provider thread IDs remain opaque on the wire.
export function remoteKey(host: string, peer: string, thread: string) {
  if (!device.test(peer) || peer === host || thread.startsWith("fleet@") || !identifier(thread, 256)) throw Error("Invalid Fleet address.");
  return `fleet@${host}@${peer}@${thread}`;
}

export function remoteAddress(host: string, key: string) {
  const match = /^fleet@([\w-]+)@([\w-]+)@(.+)$/.exec(key);
  return match && match[1] === host ? { deviceId: match[2]!, threadId: match[3]! } : undefined;
}

export class AgentMail {
  constructor(private host: string, private store: AgentCommunicationStore,
    private eligible: (link: AgentLink) => boolean) {}

  queue(peer: string, linkId: string, event: MailEvent) {
    const address = remoteAddress(this.host, peer);
    if (!address) return;
    this.store.enqueue({ source: this.host, destination: address.deviceId, linkId, id: randomUUID(), event });
  }

  nextAttempt() { return this.store.nextAttempt(this.host); }

  pump(send: (frame: MailFrame) => void, now = Date.now()) {
    for (const frame of this.store.due(this.host, now)) {
      const link = this.store.link(frame.linkId);
      if (!link || (frame.event.kind !== "revoke" && (link.status === "revoked" || !this.eligible(link)))) continue;
      send(frame);
    }
  }

  // The transport authenticates source. Neither thread nor route authority comes from a message body.
  receive(frame: MailFrame, send: (frame: MailFrame) => void) {
    const { source, destination, id, linkId, event } = frame;
    if (typeof id !== "string" || destination !== this.host || source === this.host || !device.test(source) || !uuid.test(id) ||
        typeof linkId !== "string" || !linkId.startsWith("link:") || !uuid.test(linkId.slice(5)) || !event) return false;
    if (event.kind === "committed") {
      this.store.confirm(frame);
      return false;
    }
    const accepted = this.store.atomic(() => this.apply(source, linkId, event));
    if (accepted) send({ source: this.host, destination: source, id, linkId, event: { kind: "committed" } });
    return accepted;
  }

  private apply(source: string, id: string, event: MailEvent) {
    const store = this.store;
    const link = store.link(id);
    if (event.kind === "offer") {
      const { sender, recipient, senderProject, recipientProject, requestId } = event;
      if (!identifier(sender, 256) || !identifier(recipient, 256) || recipient.startsWith("fleet@") ||
          !identifier(requestId, 128) || !identifier(senderProject, 256) || !identifier(recipientProject, 256) ||
          !slug.test(senderProject) || !slug.test(recipientProject)) return false;
      const offer: AgentLink = { id, sender: remoteKey(this.host, source, sender), recipient,
        senderProject, recipientProject, requestId, status: "pending" };
      if (!this.eligible(offer)) return false;
      if (link) return link.sender === offer.sender && link.recipient === recipient && link.senderProject === senderProject
        && link.recipientProject === recipientProject && link.requestId === requestId;
      if (store.links(recipient).some(l => l.sender === offer.sender || l.recipient === offer.sender)) return false;
      return store.offer(offer).id === id;
    }
    if (!link) return event.kind === "revoke";
    const incoming = remoteAddress(this.host, link.sender);
    const remote = incoming ? link.sender : link.recipient;
    const local = incoming ? link.recipient : link.sender;
    if (remoteAddress(this.host, remote)?.deviceId !== source) return false;
    if (event.kind === "revoke") {
      if (link.status !== "revoked") store.updateLink(id, "revoked");
      return true;
    }
    if (link.status === "revoked" || !this.eligible(link)) return false;
    if (event.kind === "accept") {
      if (incoming) return false;
      if (link.status === "pending") store.updateLink(id, "active");
      return true;
    }
    if (link.status !== "active") return false;
    if (event.kind === "delivered" || event.kind === "ack") {
      if (typeof event.messageId !== "string" || !uuid.test(event.messageId)) return false;
      const m = store.message(event.messageId);
      if (!m || m.groupId !== id || m.from !== local || m.to !== remote) return false;
      const at = new Date().toISOString();
      if (event.kind === "ack") {
        if (!m.acknowledgment) return false;
        store.acknowledge(m.id, at);
      } else if (!m.deliveredAt) store.delivered([m], at);
      return true;
    }
    if (event.kind !== "message") return false;
    const m = event.message;
    if (!m || typeof m.id !== "string" || m.groupId !== id || m.from !== remoteAddress(this.host, remote)?.threadId ||
        m.to !== local || m.receivedAt !== undefined || m.deliveredAt !== undefined || m.acknowledgedAt !== undefined ||
        !uuid.test(m.id) || !identifier(m.requestId, 128) || !identifier(m.createdAt, 64) ||
        !["request", "message", "reply"].includes(m.kind) || !["silent", "queued"].includes(m.delivery) ||
        typeof m.body !== "string" || m.body.length > 4096 || !m.body.trim() || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(m.body) ||
        (m.acknowledgment !== undefined && (m.acknowledgment !== "required" || m.kind === "reply"))) return false;
    if (m.kind === "reply") {
      const original = m.replyTo && uuid.test(m.replyTo) && store.message(m.replyTo);
      if (!original || original.kind !== "request" || original.groupId !== id || original.from !== local || original.to !== remote) return false;
    } else if (m.replyTo !== undefined) return false;
    const message: AgentMessage = { id: m.id, groupId: id, from: remote, to: local, requestId: m.requestId,
      kind: m.kind, delivery: m.delivery, body: m.body, createdAt: m.createdAt, replyTo: m.replyTo, acknowledgment: m.acknowledgment };
    const prior = store.message(m.id);
    if (prior) return (Object.keys(message) as (keyof AgentMessage)[]).every(k => prior[k] === message[k]);
    if (store.sent(remote, m.requestId)) return false;
    store.append(message);
    return true;
  }
}
