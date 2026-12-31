import { randomUUID } from "node:crypto";
import type { AgentCommunication, AgentMessage, AgentWait, Delivery } from "../../../shared/protocol/agent_communication.js";
import type { DynamicToolCallParams, JsonValue } from "../../../shared/protocol/dynamic_tools.js";
import type { SwarmGroup } from "../../../shared/protocol/swarm.js";
import type { AgentCommunicationStore } from "../../ports/agent_communication_store.js";

type Options = {
  store: AgentCommunicationStore;
  groups: () => SwarmGroup[];
  activeTurn: (id: string) => string | null;
  watchChildren: (params: DynamicToolCallParams, group: SwarmGroup) => Promise<void>;
  wake: (id: string, messages: AgentMessage[], recovery?: AgentWait) => Promise<void>;
  changed: (groupId: string) => void;
};

const sends = new Map<string, { kind: AgentMessage["kind"]; delivery: Delivery; fields: string[] }>([
  ["agent_message", { kind: "message", delivery: "queued", fields: ["to", "delivery"] }],
  ["agent_request", { kind: "request", delivery: "wake", fields: ["to", "delivery"] }],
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

function visible(groups: SwarmGroup[], message: AgentMessage) {
  return groups.some(g => g.id === message.groupId && includes(g, message.from) && includes(g, message.to));
}

function matches(wait: AgentWait, message: AgentMessage) {
  return wait.until === "reply" && wait.threadId === message.to && wait.groupId === message.groupId
    && message.kind === "reply" && wait.messageId === message.replyTo;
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
    return messages.every(m => m.to === id && visible(groups, m)) && (!recovery ||
      (groups.some(g => g.id === recovery.groupId && g.managerThreadId === id) &&
       this.options.store.read().waits.some(w => w.threadId === id && w.until === "children" &&
         w.groupId === recovery.groupId && w.createdAt === recovery.createdAt)));
  }

  private save(state: AgentCommunication, groupIds: string[]) {
    this.options.store.save(state);
    for (const id of new Set(groupIds)) this.options.changed(id);
  }

  snapshot(groupId: string): AgentCommunication {
    const { messages, waits } = this.options.store.read();
    const group = waits.some(w => w.groupId === groupId) && this.groups().find(g => g.id === groupId);
    return {
      messages: messages.filter(m => m.groupId === groupId).slice(-100),
      waits: group ? waits.filter(w => w.groupId === groupId && (w.until === "children"
        ? w.threadId === group.managerThreadId
        : messages.some(m => m.id === w.messageId && visible([group], m)))) : [],
    };
  }

  waiting(threadId: string): boolean {
    const { waits, messages } = this.options.store.read();
    const wait = waits.find(w => w.threadId === threadId);
    if (!wait) return false;
    const groups = this.groups();
    if (wait.until === "children") return groups.some(g => g.id === wait.groupId && g.managerThreadId === threadId);
    return messages.some(m => m.id === wait.messageId && visible(groups, m));
  }

  settled(threadId: string): void {
    const { waits, messages } = this.options.store.read();
    const wait = waits.find(w => w.threadId === threadId && w.until === "children");
    if (wait) this.save({ messages, waits: waits.filter(w => w !== wait) }, [wait.groupId]);
  }

  async handle(params: DynamicToolCallParams): Promise<unknown> {
    const { threadId, turnId, tool, arguments: args } = params;
    if (params.namespace !== "shepherd" || !turnId || this.options.activeTurn(threadId) !== turnId) {
      throw new Error("Only the active Shepherd turn may communicate.");
    }
    const send = sends.get(tool);
    const fields = send ? ["body", "requestId", ...send.fields] : tool === "swarm_wait" ? ["until", "messageId"] : [];
    if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(k => !fields.includes(k))) {
      throw new Error("Unexpected agent tool arguments.");
    }
    if (tool === "swarm_wait" && args.until === "children" && args.messageId === undefined) {
      const group = this.groups().find(g => g.managerThreadId === threadId);
      if (!group) throw new Error("Only managers can wait for their own children.");
      await this.options.watchChildren(params, group);
      if (this.options.activeTurn(threadId) !== turnId || !this.groups().some(g => g.id === group.id && g.revision === group.revision)) {
        throw new Error("Turn or team changed while establishing watches. Retry with current membership.");
      }
    }
    const groups = this.groups().filter(g => includes(g, threadId));
    const state = this.options.store.read();
    if (tool === "agent_context") {
      const participants = groups.flatMap(g => [
        { groupId: g.id, threadId: g.managerThreadId, name: "Manager", role: "manager", relation: "parent" },
        ...g.members.filter(m => !m.retiredAt).map(m => ({
          groupId: g.id, threadId: m.threadId, name: m.name, role: m.role ?? "worker",
          relation: g.managerThreadId === threadId ? "child" : "peer",
        })),
      ]).filter(p => p.threadId !== threadId);
      const pending = state.messages.filter(m => m.to === threadId && !m.deliveredAt && visible(groups, m));
      const inbox = pending.slice(0, 20);
      this.acknowledge(inbox);
      const capabilities = ["agent_context"];
      if (participants.length) capabilities.push("agent_message", "agent_request", "agent_reply", "swarm_wait");
      if (participants.some(p => p.relation === "parent")) capabilities.push("swarm_submit", "swarm_escalate");
      const wait = this.waiting(threadId) ? this.options.store.read().waits.find(w => w.threadId === threadId) : undefined;
      return { self: { threadId }, participants, capabilities, wait, inbox, remaining: pending.length - inbox.length };
    }
    if (tool === "swarm_wait") return this.wait(threadId, groups, state, args);
    if (!send) throw new Error("Unknown agent tool.");

    const body = text(args.body, "body", 4096);
    const requestId = text(args.requestId, "requestId", 128);
    const delivery = args.delivery === undefined ? send.delivery : args.delivery;
    if (delivery !== "silent" && delivery !== "queued" && delivery !== "wake" && delivery !== "urgent") throw new Error("Invalid delivery.");
    const { kind } = send;
    let group: SwarmGroup | undefined, to: string, replyTo: string | undefined;
    if (kind === "reply") {
      replyTo = text(args.replyTo, "replyTo", 256);
      const original = state.messages.find(m => m.id === replyTo && m.to === threadId);
      if (original?.kind !== "request") throw new Error("Reply requires a request addressed to you.");
      to = original.from;
      group = groups.find(g => g.id === original.groupId);
    } else if (kind === "submit" || kind === "escalate") {
      group = groups.find(g => g.managerThreadId !== threadId);
      if (!group) throw new Error("No active parent manager.");
      to = group.managerThreadId;
    } else {
      to = text(args.to, "to", 256);
      group = groups.find(g => includes(g, to));
    }
    if (!group || to === threadId || !includes(group, to)) throw new Error("Choose another active participant in your team.");
    const previous = state.messages.find(m => m.from === threadId && m.requestId === requestId);
    if (previous && (previous.groupId !== group.id || previous.to !== to || previous.kind !== kind || previous.replyTo !== replyTo
      || previous.body !== body || previous.delivery !== delivery)) throw new Error("This requestId belongs to a different message.");
    const message: AgentMessage = previous ?? {
      id: randomUUID(), groupId: group.id, from: threadId, to, kind, body, delivery, requestId,
      createdAt: new Date().toISOString(), ...(replyTo ? { replyTo } : {}),
    };
    if (!previous) {
      const waits = kind === "submit" ? state.waits.filter(w => w.threadId !== threadId) : state.waits;
      this.save({ waits, messages: [...state.messages, message] }, [group.id]);
    }
    return { messageId: message.id, message };
  }

  private wait(threadId: string, groups: SwarmGroup[], state: AgentCommunication, args: Record<string, JsonValue>) {
    const { until } = args;
    let group: SwarmGroup | undefined, messageId: string | undefined;
    if (until === "reply") {
      messageId = text(args.messageId, "messageId", 256);
      const request = state.messages.find(m => m.id === messageId && m.kind === "request" && m.from === threadId);
      if (!request || !visible(groups, request)) throw new Error("Wait requires your own request to an active participant.");
      group = groups.find(g => g.id === request.groupId)!;
      const reply = state.messages.find(m => m.replyTo === messageId && m.to === threadId && m.groupId === request.groupId);
      if (reply) {
        this.acknowledge([reply]);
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
    const existing = state.waits.find(w => w.threadId === threadId);
    if (existing && existing.groupId === group.id && existing.messageId === messageId && existing.until === until) {
      return { waiting: true, wait: existing };
    }
    const wait: AgentWait = { threadId, groupId: group.id, until, createdAt: new Date().toISOString(), ...(messageId ? { messageId } : {}) };
    this.save({ ...state, waits: [...state.waits.filter(w => w !== existing), wait] }, existing ? [existing.groupId, group.id] : [group.id]);
    return { waiting: true, wait };
  }

  // A wake can span other calls and events. Merge only the acknowledged IDs into the latest snapshot.
  private acknowledge(batch: AgentMessage[]) {
    if (!batch.length) return;
    const ids = new Set(batch.map(m => m.id));
    const state = this.options.store.read();
    const deliveredAt = new Date().toISOString();
    const messages = state.messages.map(m => ids.has(m.id) && !m.deliveredAt ? { ...m, deliveredAt } : m);
    const waits = state.waits.filter(w => !batch.some(m => matches(w, m)));
    if (waits.length !== state.waits.length || messages.some((m, i) => m !== state.messages[i])) {
      this.save({ messages, waits }, batch.map(m => m.groupId));
    }
  }

  /** A restored child wait needs a reconciliation prompt even if another wake arrives first. */
  async recover() {
    for (const wait of this.options.store.read().waits) {
      if (wait.until === "children") this.recovering.set(wait.threadId, wait);
    }
    await this.flush();
  }

  async flush(threadId?: string): Promise<void> {
    const { messages, waits } = this.options.store.read();
    if (!this.recovering.size && !messages.some(m => !m.deliveredAt && (!threadId || m.to === threadId))) return;
    const groups = this.groups();
    const batches = new Map<string, AgentMessage[]>();
    for (const m of messages) {
      if (m.deliveredAt || (threadId !== undefined && m.to !== threadId) || this.waking.has(m.to)) continue;
      if (m.delivery !== "wake" && m.delivery !== "urgent" && !waits.some(w => matches(w, m))) continue;
      if (!visible(groups, m)) continue;
      const batch = batches.get(m.to) ?? [];
      if (batch.length < 20) batch.push(m);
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
      const outstanding = new Set(this.options.store.read().messages.filter(m => !m.deliveredAt).map(m => m.id));
      const pending = batch.filter(m => outstanding.has(m.id));
      const recovery = this.recovering.get(id);
      if (!pending.length && !recovery) continue;
      this.waking.add(id);
      try {
        if (this.options.activeTurn(id)) continue;
        await this.options.wake(id, pending, recovery);
        if (recovery) {
          this.recovering.delete(id);
          if (this.canDeliver(id, [], recovery)) this.settled(id);
        }
        this.acknowledge(pending);
      } catch {
        // A busy or unavailable conversation can retry on the next flush.
      } finally {
        this.waking.delete(id);
      }
    }
  }
}
