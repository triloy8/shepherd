import { AgentMail, remoteAddress, remoteKey } from "./agent_mail.js";
import { randomUUID } from "node:crypto";
import type { AgentCommunication, AgentMessage, AgentWait, Contact, Delivery, ExchangeQuery } from "../../../shared/protocol/agent_communication.js";
import type { DynamicToolCallParams, JsonValue } from "../../../shared/protocol/dynamic_tools.js";
import type { SwarmGroup } from "../../../shared/protocol/swarm.js";
import type { AgentCommunicationStore, AgentLink, WakeRoute } from "../../ports/agent_communication_store.js";

type Options = {
  deviceId: string;
  fleet?: boolean;
  projects: () => Map<string, string>;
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

export class AgentCommunicationService {
  private readonly recovering = new Map<string, AgentWait>();
  private readonly waking = new Set<string>();

  readonly mail?: AgentMail;

  constructor(private readonly options: Options) {
    if (options.fleet) this.mail = new AgentMail(options.deviceId, options.store, link => this.available(link));
  }

  private address(threadId: string) {
    return remoteAddress(this.options.deviceId, threadId) ?? { deviceId: this.options.deviceId, threadId };
  }

  external(message: AgentMessage) {
    const from = this.address(message.from), to = this.address(message.to);
    return from.threadId === message.from && to.threadId === message.to ? message
      : { ...message, from: from.threadId, to: to.threadId, fromAddress: from, toAddress: to };
  }

  private groups(groups = this.options.groups()) {
    const inactive = new Set<string>();
    for (const group of groups) {
      for (const member of group.members) {
        if (group.lifecycle !== "active" || member.retiredAt || member.role !== "manager") inactive.add(member.threadId);
      }
    }
    return groups.filter(g => g.lifecycle === "active" && !inactive.has(g.managerThreadId));
  }

  private targetKey(target: JsonValue | undefined) {
    if (!target || typeof target !== "object" || Array.isArray(target) || Object.keys(target).length !== 2 ||
        typeof target.deviceId !== "string" || (!this.mail && target.deviceId !== this.options.deviceId)) {
      throw new Error("Choose a conversation address from agent_context.");
    }
    const thread = text(target.threadId, "threadId", 256);
    if (thread.startsWith("fleet@")) throw Error("Invalid conversation address.");
    return target.deviceId === this.options.deviceId ? thread : remoteKey(this.options.deviceId, target.deviceId, thread);
  }

  // One snapshot per synchronous check. Never carry it across a provider open.
  private linkProjects(groups = this.options.groups()) {
    const projects = this.options.projects();
    const active = new Set(this.groups(groups).map(g => g.id));
    for (const [id, project] of projects) {
      if (!/^[\w.-]+\/[\w.-]+$/.test(project)) projects.delete(id);
    }
    for (const group of groups) {
      const eligible = (id: string) => active.has(group.id) && projects.get(id) === group.project;
      if (!eligible(group.managerThreadId)) projects.delete(group.managerThreadId);
      for (const member of group.members) {
        if (member.retiredAt || !eligible(member.threadId)) projects.delete(member.threadId);
      }
    }
    return projects;
  }

  private available(link: AgentLink, projects = this.linkProjects()) {
    const matches = (id: string, project: string) => id.startsWith("fleet@")
      ? !!this.mail && !!remoteAddress(this.options.deviceId, id) : projects.get(id) === project;
    return matches(link.sender, link.senderProject) && matches(link.recipient, link.recipientProject);
  }

  private visible(groups: SwarmGroup[], message: WakeRoute) {
    if (!message.groupId.startsWith("link:")) {
      return groups.some(g => g.id === message.groupId && includes(g, message.from) && includes(g, message.to));
    }
    const link = this.options.store.link(message.groupId);
    return link?.status === "active" && ((link.sender === message.from && link.recipient === message.to)
      || (link.recipient === message.from && link.sender === message.to)) && this.available(link);
  }

  private manageLink(threadId: string, args: Record<string, JsonValue>, groups: SwarmGroup[]) {
    const { store } = this.options;
    if (args.action === "offer" && args.linkId === undefined) {
      const recipient = this.targetKey(args.to);
      const projects = this.linkProjects();
      const senderProject = projects.get(threadId);
      const expected = args.peerProject === undefined ? senderProject : args.peerProject;
      const remote = remoteAddress(this.options.deviceId, recipient);
      const recipientProject = remote ? expected : projects.get(recipient);
      if (!senderProject || typeof recipientProject !== "string" || !/^[\w.-]+\/[\w.-]+$/.test(recipientProject)
          || recipientProject.length > 256 || threadId === recipient || groups.some(g => includes(g, recipient))
          || recipientProject !== expected) {
        throw Error("Choose an available conversation outside your team. For another repository supply its exact peerProject.");
      }
      const requestId = text(args.requestId, "requestId", 128);
      return store.atomic(() => {
        const id = "link:" + randomUUID();
        const link = store.offer({ id, sender: threadId, recipient, senderProject, recipientProject, requestId, status: "pending" });
        if (remote && link.id === id) this.mail!.queue(recipient, id, { kind: "offer", sender: threadId,
          recipient: remote.threadId, senderProject, recipientProject, requestId });
        return { linkId: link.id, status: link.status };
      });
    }
    if (args.to !== undefined || args.requestId !== undefined) {
      throw Error("Only offers use to and requestId. Omit both when accepting or revoking a link by linkId.");
    }
    const link = store.link(text(args.linkId, "linkId", 128));
    if (!link || (threadId !== link.sender && threadId !== link.recipient)) {
      throw Error("Invalid link operation.");
    }
    if (args.action === "revoke" && args.peerProject === undefined) {
      if (link.status !== "revoked") store.atomic(() => {
        store.updateLink(link.id, "revoked");
        this.mail?.queue(threadId === link.sender ? link.recipient : link.sender, link.id, { kind: "revoke" });
      });
      return { linkId: link.id, status: "revoked" };
    }
    if (args.action !== "accept" || threadId !== link.recipient || link.status === "revoked" || !this.available(link)) {
      throw Error("Only the addressed conversation can accept an available invitation.");
    }
    const expected = args.peerProject === undefined ? link.recipientProject : args.peerProject;
    if (expected !== link.senderProject) throw Error("Confirm the inviting repository with peerProject from agent_context.");
    if (link.status === "pending") store.atomic(() => {
      store.updateLink(link.id, "active");
      this.mail?.queue(link.sender, link.id, { kind: "accept" });
    });
    return { linkId: link.id, status: "active" };
  }

  /** Revalidate after an asynchronous conversation open, immediately before submitting. */
  canDeliver(id: string, messages: AgentMessage[], recovery?: AgentWait) {
    const groups = this.groups();
    const wait = recovery && this.options.store.wait(id);
    return messages.every(m => m.to === id && this.visible(groups, m) &&
      (!m.groupId.startsWith("link:") || (m.kind === "reply" && this.options.store.wait(id)?.messageId === m.replyTo))) && (!recovery ||
      (wait?.until === recovery.until && wait.messageId === recovery.messageId &&
       wait.groupId === recovery.groupId && wait.createdAt === recovery.createdAt && this.visibleWait(wait, groups)));
  }

  private changed(groupIds: string[]) {
    for (const id of new Set(groupIds)) if (!id.startsWith("link:")) this.options.changed(id);
  }

  private visibleWait(wait: AgentWait, groups: SwarmGroup[]) {
    if (wait.until === "children") return groups.some(g => g.id === wait.groupId && g.managerThreadId === wait.threadId);
    const request = this.options.store.message(wait.messageId!);
    return !!request && this.visible(groups, request);
  }

  private unavailable(message: AgentMessage) {
    if (message.groupId.startsWith("link:")) {
      return this.options.store.link(message.groupId)?.status === "active" ? "Link suspended" : "Access revoked";
    }
    const group = this.options.groups().find(g => g.id === message.groupId);
    if (group && group.lifecycle !== "active") return "Team closed";
    if (group?.members.some(m => m.retiredAt && (m.threadId === message.from || m.threadId === message.to))) return "Participant retired";
    return "Access revoked";
  }

  contacts(threadId: string): Contact[] {
    const projects = this.linkProjects();
    const project = projects.get(threadId);
    if (!project) return [];
    return this.options.store.links(threadId).flatMap(link => {
      const incoming = link.recipient === threadId;
      const peer = incoming ? link.sender : link.recipient;
      if (link.status === "revoked" || project !== (incoming ? link.recipientProject : link.senderProject)
          || (peer.startsWith("fleet@") && !remoteAddress(this.options.deviceId, peer))) return [];
      return [{ linkId: link.id, incoming, peer: this.address(peer), crossDevice: !!remoteAddress(this.options.deviceId, peer),
        peerProject: incoming ? link.senderProject : link.recipientProject,
        status: this.available(link, projects) ? link.status : "suspended",
        transfer: this.options.store.transfer(link.id) }];
    });
  }

  direct(threadId: string, linkId: string, query: ExchangeQuery) {
    const link = this.contacts(threadId).find(l => l.linkId === linkId);
    if (link?.status !== "active") return;
    const page = this.snapshot(linkId, query);
    // Relative endpoint labels keep identical provider IDs on different hosts distinct.
    for (const m of page.request ? [...page.messages, page.request] : page.messages) {
      m.from = m.from === threadId ? "self" : "peer";
      m.to = m.to === threadId ? "self" : "peer";
    }
    page.waits = page.waits.filter(w => w.threadId === threadId).map(w => ({ ...w, threadId: "self" }));
    return { ...page, link };
  }

  snapshot(groupId: string, query?: ExchangeQuery): AgentCommunication {
    const page = this.options.store.snapshot(groupId, query);
    const { messages, waits } = page;
    const groups = this.groups().filter(g => g.id === groupId);
    for (const m of page.request ? [...messages, page.request] : messages) {
      if (m.acknowledgment && !m.acknowledgedAt && !this.visible(groups, m)) m.acknowledgmentUnavailable = this.unavailable(m);
    }
    return { ...page, ...(!groupId.startsWith("link:") ? { teamContact: groups.length > 0 } : {}),
      waits: waits.filter(w => this.visibleWait(w, groups)) };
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
    if (threadId.startsWith("fleet@") || params.namespace !== "shepherd" || !turnId || this.options.activeTurn(threadId) !== turnId) {
      throw new Error("Only the active Shepherd turn may communicate.");
    }
    const send = sends.get(tool);
    const fields = tool === "agent_link" ? ["action", "to", "requestId", "linkId", "peerProject"] : send ? ["body", "requestId", ...send.fields] : tool === "agent_wait" ? ["until", "messageId"] : tool === "agent_ack" ? ["messageId"] : [];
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
    const roster = this.options.groups();
    const groups = this.groups(roster).filter(g => includes(g, threadId));
    const store = this.options.store;
    if (tool === "agent_link") return this.manageLink(threadId, args, groups);
    if (tool === "agent_ack") {
      const message = store.message(text(args.messageId, "messageId", 256));
      if (!message?.acknowledgment || message.to !== threadId || !this.visible(groups, message)) {
        throw new Error("Only the active recipient of a required acknowledgment can confirm receipt.");
      }
      if (!message.acknowledgedAt) {
        store.atomic(() => {
          store.acknowledge(message.id, new Date().toISOString());
          this.mail?.queue(message.from, message.groupId, { kind: "ack", messageId: message.id });
        });
        this.changed([message.groupId]);
      }
      return { messageId: message.id, acknowledgedAt: store.message(message.id)!.acknowledgedAt };
    }
    if (tool === "agent_context") {
      const address = (id: string) => this.address(id);
      const participants = groups.flatMap(g => [
        { groupId: g.id, threadId: g.managerThreadId, name: "Manager", role: "manager", relation: "parent" },
        ...g.members.filter(m => !m.retiredAt).map(m => ({
          groupId: g.id, threadId: m.threadId, name: m.name, role: m.role ?? "worker",
          relation: g.managerThreadId === threadId ? "child" : "peer",
        })),
      ]).filter(p => p.threadId !== threadId).map(p => ({ ...p, address: address(p.threadId) }));
      const records = store.links(threadId);
      const projects = this.linkProjects(roster);
      const project = projects.get(threadId);
      const links = records.filter(link =>
        project === (link.recipient === threadId ? link.recipientProject : link.senderProject)
      ).map(link => {
        const incoming = link.recipient === threadId;
        const peer = incoming ? link.sender : link.recipient;
        const peerProject = incoming ? link.senderProject : link.recipientProject;
        return { linkId: link.id, address: address(peer), incoming, status: link.status, peerProject,
          ...(remoteAddress(this.options.deviceId, peer) ? { pendingTransfers: store.pendingTransfers(link.id) } : {}),
          crossProject: project !== peerProject, available: this.available(link, projects) };
      });
      const routes = participants.map(p => ({ groupId: p.groupId, sender: p.threadId }));
      for (const link of links) {
        if (link.available && link.status === "active") routes.push({ groupId: link.linkId, sender: this.targetKey(link.address) });
        if (link.available && link.status === "active") participants.push({
          address: link.address, threadId: link.address.threadId, groupId: link.linkId,
          name: link.crossProject ? "Linked conversation in " + link.peerProject : "Linked conversation", role: "conversation", relation: "linked",
        });
      }
      const { inbox, remaining } = store.inbox(threadId, routes);
      this.markDelivered(inbox);
      const capabilities = ["agent_context", "agent_link"];
      if (participants.length) capabilities.push("agent_message", "agent_request", "agent_reply", "agent_ack", "agent_wait");
      if (participants.some(p => p.relation === "parent")) capabilities.push("swarm_submit", "swarm_escalate");
      const wait = store.wait(threadId);
      const obligation = (m: AgentMessage) => ({ messageId: m.id, from: address(m.from), body: m.body });
      return { self: address(threadId), project, participants, links, capabilities,
        pendingAcknowledgments: store.obligations("receipt", threadId, routes).map(obligation),
        outstandingRequests: store.obligations("reply", threadId, routes).map(obligation),
        wait: wait && this.visibleWait(wait, groups) ? wait : undefined, inbox: inbox.map(m => this.external(m)), remaining };
    }
    if (tool === "agent_wait") return this.wait(threadId, groups, args);
    if (!send) throw new Error("Unknown agent tool.");

    const body = text(args.body, "body", 4096);
    const requestId = text(args.requestId, "requestId", 128);
    let delivery = args.delivery === undefined ? send.delivery : args.delivery;
    if (delivery !== "silent" && delivery !== "queued" && delivery !== "wake" && delivery !== "urgent") throw new Error("Invalid delivery.");
    const { kind } = send;
    let groupId: string | undefined, to: string, replyTo: string | undefined;
    if (kind === "reply") {
      replyTo = text(args.replyTo, "replyTo", 256);
      const original = store.message(replyTo);
      if (original?.kind !== "request" || original.to !== threadId || !this.visible(groups, original)) {
        throw new Error("Reply requires a request addressed to you.");
      }
      to = original.from;
      groupId = original.groupId;
    } else if (kind === "submit" || kind === "escalate") {
      const group = groups.find(g => g.managerThreadId !== threadId);
      if (!group) throw new Error("No active parent manager.");
      to = group.managerThreadId;
      groupId = group.id;
    } else {
      to = this.targetKey(args.to);
      groupId = groups.find(g => includes(g, to))?.id ?? store.links(threadId).find(link =>
        link.status === "active" && (link.sender === to || link.recipient === to) && this.available(link))?.id;
    }
    if (!groupId || to === threadId) throw new Error("Choose another active participant.");
    if (groupId.startsWith("link:")) {
      if (args.delivery === undefined) delivery = "queued";
      if (delivery !== "queued" && delivery !== "silent") throw Error("Linked conversations allow only queued or silent delivery.");
    }
    const acknowledgment = args.acknowledgment;
    if (acknowledgment !== undefined && acknowledgment !== "required") throw new Error("Invalid acknowledgment.");
    const previous = store.sent(threadId, requestId);
    if (previous && (previous.groupId !== groupId || previous.to !== to || previous.kind !== kind || previous.replyTo !== replyTo
      || previous.acknowledgment !== acknowledgment || previous.body !== body || previous.delivery !== delivery)) throw new Error("This requestId belongs to a different message.");
    const message: AgentMessage = previous ?? {
      id: randomUUID(), groupId, from: threadId, to, kind, body, delivery, requestId,
      createdAt: new Date().toISOString(), ...(replyTo ? { replyTo } : {}), ...(acknowledgment ? { acknowledgment } : {}),
    };
    if (!previous) {
      store.atomic(() => {
        store.append(message);
        this.mail?.queue(message.to, groupId, { kind: "message", message: this.external(message) });
      });
      this.changed([groupId]);
    }
    return { messageId: message.id, message: this.external(message) };
  }

  private wait(threadId: string, groups: SwarmGroup[], args: Record<string, JsonValue>) {
    const { until } = args;
    let groupId: string, messageId: string | undefined;
    if (until === "acknowledgment") {
      messageId = text(args.messageId, "messageId", 256);
      const store = this.options.store;
      const message = store.message(messageId);
      if (!message?.acknowledgment || message.from !== threadId) throw new Error("Wait requires your own message with required acknowledgment.");
      const existing = store.wait(threadId);
      if (message.acknowledgedAt || !this.visible(groups, message)) {
        if (existing?.until === until && existing.messageId === messageId) this.markDelivered([], existing);
        return message.acknowledgedAt ? { waiting: false, messageId, acknowledgedAt: message.acknowledgedAt }
          : { waiting: false, messageId, unavailable: this.unavailable(message) };
      }
      groupId = message.groupId;
    } else if (until === "reply") {
      messageId = text(args.messageId, "messageId", 256);
      const request = this.options.store.message(messageId);
      if (request?.kind !== "request" || request.from !== threadId || !this.visible(groups, request)) throw new Error("Wait requires your own request to an active participant.");
      groupId = request.groupId;
      const reply = this.options.store.reply(messageId);
      if (reply) {
        this.markDelivered([reply]);
        return { waiting: false, reply: this.external(reply) };
      }
    } else if (until === "children" && args.messageId === undefined) {
      const group = groups.find(g => g.managerThreadId === threadId);
      if (!group) throw new Error("Only managers can wait for their own children.");
      groupId = group.id;
      if (!group.members.some(m => !m.retiredAt && (this.options.activeTurn(m.threadId) || this.waiting(m.threadId)))) {
        this.settled(threadId);
        return { waiting: false };
      }
    } else throw new Error("Invalid wait arguments.");
    const existing = this.options.store.wait(threadId);
    if (existing && existing.groupId === groupId && existing.messageId === messageId && existing.until === until) {
      return { waiting: true, wait: existing };
    }
    const wait: AgentWait = { threadId, groupId, until, createdAt: new Date().toISOString(), ...(messageId ? { messageId } : {}) };
    this.options.store.setWait(wait);
    this.changed(existing ? [existing.groupId, groupId] : [groupId]);
    return { waiting: true, wait };
  }

  private markDelivered(batch: AgentMessage[], resolved?: AgentWait) {
    if (!batch.length && !resolved) return;
    this.options.store.atomic(() => {
      this.options.store.delivered(batch, new Date().toISOString(), resolved);
      for (const m of batch) if (!m.deliveredAt) this.mail?.queue(m.from, m.groupId, { kind: "delivered", messageId: m.id });
    });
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
      if (this.waking.has(m.to) || !this.visible(groups, m)) continue;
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
