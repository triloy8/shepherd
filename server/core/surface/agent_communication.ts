import { randomUUID } from "node:crypto";
import type { AgentCommunication, AgentMessage, AgentWait, Delivery } from "../../../shared/protocol/agent_communication.js";
import type { DynamicToolCallParams, JsonValue } from "../../../shared/protocol/dynamic_tools.js";
import type { SwarmGroup } from "../../../shared/protocol/swarm.js";
import type { AgentCommunicationStore, WakeRoute } from "../../ports/agent_communication_store.js";

type Options = {
  deviceId: string;
  store: AgentCommunicationStore;
  groups: () => SwarmGroup[];
  activeTurn: (id: string) => string | null;
  watchChildren: (params: DynamicToolCallParams, group: SwarmGroup) => Promise<void>;
  wake: (id: string, messages: AgentMessage[], recovery?: AgentWait) => Promise<void>;
  changed: (groupId: string) => void;
};

const sends = new Map<string, { kind: AgentMessage["kind"]; delivery: Delivery; fields: string[] }>([
  ["agent_message", { kind: "message", delivery: "queued", fields: ["to", "delivery", "acknowledgment"] }],
  ["agent_request", { kind: "request", delivery: "wake", fields: ["to", "delivery", "acknowledgment"] }],
  ["agent_reply", { kind: "reply", delivery: "wake", fields: ["replyTo", "delivery"] }],
  ["swarm_submit", { kind: "submit", delivery: "silent", fields: [] }],
  ["swarm_escalate", { kind: "escalate", delivery: "urgent", fields: [] }],
]);

function text(value: JsonValue | undefined, field: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
    || (field !== "body" && /[\r\n\t]/.test(value))) throw new Error(`Invalid ${field}.`);
  return value.trim();
}

function includes(group: SwarmGroup, id: string) {
  return group.managerThreadId === id || group.members.some(m => m.threadId === id && !m.retiredAt);
}

function visible(groups: SwarmGroup[], message: WakeRoute) {
  return groups.some(g => g.id === message.groupId && includes(g, message.from) && includes(g, message.to));
}

export class AgentCommunicationService {
  private readonly recovering = new Map<string, AgentWait>();
  private readonly waking = new Set<string>();

  constructor(private readonly options: Options) {}

  private groups() {
    const groups = this.options.groups();
    const inactive = new Set<string>();
    for (const group of groups) {
      for (const member of group.members) {
        if (group.lifecycle !== "active" || member.retiredAt || member.role !== "manager") inactive.add(member.threadId);
      }
    }
    return groups.filter(g => g.lifecycle === "active" && !inactive.has(g.managerThreadId));
  }

  /** Revalidate after an asynchronous conversation open, immediately before submitting. */
  canDeliver(id: string, messages: AgentMessage[], recovery?: AgentWait) {
    const groups = this.groups();
    const wait = recovery && this.options.store.wait(id);
    return messages.every(m => m.to === id && visible(groups, m)) && (!recovery ||
      (wait?.until === recovery.until && wait.messageId === recovery.messageId &&
       wait.groupId === recovery.groupId && wait.createdAt === recovery.createdAt && this.visibleWait(wait, groups)));
  }

  private changed(groupIds: string[]) {
    for (const id of new Set(groupIds)) this.options.changed(id);
  }

  private visibleWait(wait: AgentWait, groups: SwarmGroup[]) {
    if (wait.until === "children") return groups.some(g => g.id === wait.groupId && g.managerThreadId === wait.threadId);
    const request = this.options.store.message(wait.messageId!);
    return !!request && visible(groups, request);
  }

  private unavailable(message: AgentMessage) {
    const group = this.options.groups().find(g => g.id === message.groupId);
    if (group && group.lifecycle !== "active") return "Team closed";
    if (group?.members.some(m => m.retiredAt && (m.threadId === message.from || m.threadId === message.to))) return "Participant retired";
    return "Access revoked";
  }

  snapshot(groupId: string): AgentCommunication {
    const { messages, waits } = this.options.store.snapshot(groupId);
    const groups = this.groups().filter(g => g.id === groupId);
    for (const m of messages) {
      if (m.acknowledgment && !m.acknowledgedAt && !visible(groups, m)) m.acknowledgmentUnavailable = this.unavailable(m);
    }
    return { messages, waits: waits.filter(w => this.visibleWait(w, groups)) };
  }

  waiting(threadId: string): boolean {
    const wait = this.options.store.wait(threadId);
    return !!wait && this.visibleWait(wait, this.groups());
  }

  settled(threadId: string): void {
    const wait = this.options.store.wait(threadId);
    if (wait?.until === "children") this.markDelivered([], wait);
  }

  async handle(params: DynamicToolCallParams): Promise<unknown> {
    const { threadId, turnId, tool, arguments: args } = params;
    if (params.namespace !== "shepherd" || !turnId || this.options.activeTurn(threadId) !== turnId) {
      throw new Error("Only the active Shepherd turn may communicate.");
    }
    const send = sends.get(tool);
    const fields = send ? ["body", "requestId", ...send.fields] : tool === "agent_wait" ? ["until", "messageId"] : tool === "agent_ack" ? ["messageId"] : [];
    if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(k => !fields.includes(k))) {
      throw new Error("Unexpected agent tool arguments.");
    }
    if (tool === "agent_wait" && args.until === "children" && args.messageId === undefined) {
      const group = this.groups().find(g => g.managerThreadId === threadId);
      if (!group) throw new Error("Only managers can wait for their own children.");
      await this.options.watchChildren(params, group);
      if (this.options.activeTurn(threadId) !== turnId || !this.groups().some(g => g.id === group.id && g.revision === group.revision)) {
        throw new Error("Turn or team changed while establishing watches. Retry with current membership.");
      }
    }
    const groups = this.groups().filter(g => includes(g, threadId));
    const store = this.options.store;
    if (tool === "agent_ack") {
      const message = store.message(text(args.messageId, "messageId", 256));
      if (!message?.acknowledgment || message.to !== threadId || !visible(groups, message)) {
        throw new Error("Only the active recipient of a required acknowledgment can confirm receipt.");
      }
      if (!message.acknowledgedAt) {
        store.acknowledge(message.id, new Date().toISOString());
        this.changed([message.groupId]);
      }
      return { messageId: message.id, acknowledgedAt: store.message(message.id)!.acknowledgedAt };
    }
    if (tool === "agent_context") {
      const address = (threadId: string) => ({ deviceId: this.options.deviceId, threadId });
      const participants = groups.flatMap(g => [
        { groupId: g.id, threadId: g.managerThreadId, name: "Manager", role: "manager", relation: "parent" },
        ...g.members.filter(m => !m.retiredAt).map(m => ({
          groupId: g.id, threadId: m.threadId, name: m.name, role: m.role ?? "worker",
          relation: g.managerThreadId === threadId ? "child" : "peer",
        })),
      ]).filter(p => p.threadId !== threadId).map(p => ({ ...p, address: address(p.threadId) }));
      const routes = participants.map(p => ({ groupId: p.groupId, sender: p.threadId }));
      const { inbox, remaining } = store.inbox(threadId, routes);
      this.markDelivered(inbox);
      const capabilities = ["agent_context"];
      if (participants.length) capabilities.push("agent_message", "agent_request", "agent_reply", "agent_ack", "agent_wait");
      if (participants.some(p => p.relation === "parent")) capabilities.push("swarm_submit", "swarm_escalate");
      const wait = store.wait(threadId);
      const obligation = (m: AgentMessage) => ({ messageId: m.id, from: address(m.from), body: m.body });
      return { self: address(threadId), participants, capabilities,
        pendingAcknowledgments: store.obligations("receipt", threadId, routes).map(obligation),
        outstandingRequests: store.obligations("reply", threadId, routes).map(obligation),
        wait: wait && this.visibleWait(wait, groups) ? wait : undefined, inbox, remaining };
    }
    if (tool === "agent_wait") return this.wait(threadId, groups, args);
    if (!send) throw new Error("Unknown agent tool.");

    const body = text(args.body, "body", 4096);
    const requestId = text(args.requestId, "requestId", 128);
    const delivery = args.delivery === undefined ? send.delivery : args.delivery;
    if (delivery !== "silent" && delivery !== "queued" && delivery !== "wake" && delivery !== "urgent") throw new Error("Invalid delivery.");
    const { kind } = send;
    let group: SwarmGroup | undefined, to: string, replyTo: string | undefined;
    if (kind === "reply") {
      replyTo = text(args.replyTo, "replyTo", 256);
      const original = store.message(replyTo);
      if (original?.kind !== "request" || original.to !== threadId) throw new Error("Reply requires a request addressed to you.");
      to = original.from;
      group = groups.find(g => g.id === original.groupId);
    } else if (kind === "submit" || kind === "escalate") {
      group = groups.find(g => g.managerThreadId !== threadId);
      if (!group) throw new Error("No active parent manager.");
      to = group.managerThreadId;
    } else {
      const target = args.to;
      if (!target || typeof target !== "object" || Array.isArray(target) || Object.keys(target).length !== 2 ||
          target.deviceId !== this.options.deviceId) throw new Error("Choose a local conversation address from agent_context.");
      to = text(target.threadId, "threadId", 256);
      group = groups.find(g => includes(g, to));
    }
    if (!group || to === threadId || !includes(group, to)) throw new Error("Choose another active participant in your team.");
    const acknowledgment = args.acknowledgment;
    if (acknowledgment !== undefined && acknowledgment !== "required") throw new Error("Invalid acknowledgment.");
    const previous = store.sent(threadId, requestId);
    if (previous && (previous.groupId !== group.id || previous.to !== to || previous.kind !== kind || previous.replyTo !== replyTo
      || previous.acknowledgment !== acknowledgment || previous.body !== body || previous.delivery !== delivery)) throw new Error("This requestId belongs to a different message.");
    const message: AgentMessage = previous ?? {
      id: randomUUID(), groupId: group.id, from: threadId, to, kind, body, delivery, requestId,
      createdAt: new Date().toISOString(), ...(replyTo ? { replyTo } : {}), ...(acknowledgment ? { acknowledgment } : {}),
    };
    if (!previous) {
      store.append(message);
      this.changed([group.id]);
    }
    return { messageId: message.id, message };
  }

  private wait(threadId: string, groups: SwarmGroup[], args: Record<string, JsonValue>) {
    const { until } = args;
    let group: SwarmGroup | undefined, messageId: string | undefined;
    if (until === "acknowledgment") {
      messageId = text(args.messageId, "messageId", 256);
      const store = this.options.store;
      const message = store.message(messageId);
      if (!message?.acknowledgment || message.from !== threadId) throw new Error("Wait requires your own message with required acknowledgment.");
      const existing = store.wait(threadId);
      if (message.acknowledgedAt || !visible(groups, message)) {
        if (existing?.until === until && existing.messageId === messageId) this.markDelivered([], existing);
        return message.acknowledgedAt ? { waiting: false, messageId, acknowledgedAt: message.acknowledgedAt }
          : { waiting: false, messageId, unavailable: this.unavailable(message) };
      }
      group = groups.find(g => g.id === message.groupId)!;
    } else if (until === "reply") {
      messageId = text(args.messageId, "messageId", 256);
      const request = this.options.store.message(messageId);
      if (request?.kind !== "request" || request.from !== threadId || !visible(groups, request)) throw new Error("Wait requires your own request to an active participant.");
      group = groups.find(g => g.id === request.groupId)!;
      const reply = this.options.store.reply(messageId);
      if (reply) {
        this.markDelivered([reply]);
        return { waiting: false, reply };
      }
    } else if (until === "children" && args.messageId === undefined) {
      group = groups.find(g => g.managerThreadId === threadId);
      if (!group) throw new Error("Only managers can wait for their own children.");
      if (!group.members.some(m => !m.retiredAt && (this.options.activeTurn(m.threadId) || this.waiting(m.threadId)))) {
        this.settled(threadId);
        return { waiting: false };
      }
    } else throw new Error("Invalid wait arguments.");
    const existing = this.options.store.wait(threadId);
    if (existing && existing.groupId === group.id && existing.messageId === messageId && existing.until === until) {
      return { waiting: true, wait: existing };
    }
    const wait: AgentWait = { threadId, groupId: group.id, until, createdAt: new Date().toISOString(), ...(messageId ? { messageId } : {}) };
    this.options.store.setWait(wait);
    this.changed(existing ? [existing.groupId, group.id] : [group.id]);
    return { waiting: true, wait };
  }

  private markDelivered(batch: AgentMessage[], resolved?: AgentWait) {
    if (!batch.length && !resolved) return;
    this.options.store.delivered(batch, new Date().toISOString(), resolved);
    this.changed([...batch.map(m => m.groupId), ...(resolved ? [resolved.groupId] : [])]);
  }

  /** A restored child wait needs a reconciliation prompt even if another wake arrives first. */
  async recover() {
    for (const wait of this.options.store.waits()) {
      if (wait.until === "children") this.recovering.set(wait.threadId, wait);
    }
    await this.flush();
  }

  async flush(threadId?: string): Promise<void> {
    const messages = this.options.store.wakeCandidates(threadId);
    for (const wait of this.options.store.readyAcknowledgments(threadId)) this.recovering.set(wait.threadId, wait);
    if (!this.recovering.size && !messages.length) return;
    const groups = this.groups();
    const batches = new Map<string, string[]>();
    for (const m of messages) {
      if (this.waking.has(m.to) || !visible(groups, m)) continue;
      const batch = batches.get(m.to) ?? [];
      if (batch.length < 20) batch.push(m.id);
      batches.set(m.to, batch);
    }
    for (const [id, wait] of this.recovering) {
      if (threadId && id !== threadId) continue;
      if (!this.canDeliver(id, [], wait)) this.recovering.delete(id);
      else if (!batches.has(id)) batches.set(id, []);
    }
    // Reopening many providers concurrently can overwhelm a small host after a restart.
    for (const [id, batch] of batches) {
      if (this.waking.has(id)) continue;
      // Re-read only this batch after earlier asynchronous wakes. The inbox may have drained.
      const pending = batch.flatMap(key => {
        const message = this.options.store.message(key);
        return message && !message.deliveredAt ? [message] : [];
      });
      const recovery = this.recovering.get(id);
      if (!pending.length && !recovery) continue;
      this.waking.add(id);
      try {
        if (this.options.activeTurn(id)) continue;
        await this.options.wake(id, pending, recovery);
        this.markDelivered(pending, recovery && this.canDeliver(id, [], recovery) ? recovery : undefined);
        if (recovery) this.recovering.delete(id);
      } catch {
        // A busy or unavailable conversation can retry on the next flush.
      } finally {
        this.waking.delete(id);
      }
    }
  }
}
