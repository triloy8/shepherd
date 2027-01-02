import type { MailFrame } from "../ports/agent_mail.js";
import type { Database } from "bun:sqlite";
import type { AgentCommunicationStore, AgentLink, WakeRoute } from "../ports/agent_communication_store.js";
import { isAgentCommunication, type AgentMessage, type AgentWait, type AgentCommunication, type ExchangeQuery } from "../../shared/protocol/agent_communication.js";

type Row = { payload: string; received_at: string | null; delivered_at: string | null; acknowledged_at: string | null };

function decode(row: Row): AgentMessage {
  const message: AgentMessage = JSON.parse(row.payload);
  if (row.received_at) message.receivedAt = row.received_at;
  if (row.delivered_at) message.deliveredAt = row.delivered_at;
  if (row.acknowledged_at) message.acknowledgedAt = row.acknowledged_at;
  return message;
}

export class SqliteAgentCommunicationStore implements AgentCommunicationStore {
  constructor(private readonly db: Database) {}

  atomic<T>(write: () => T): T {
    return this.db.transaction(write)();
  }

  enqueue(frame: MailFrame) {
    this.db.run("INSERT INTO outbox(id, link_id, source, destination, payload) VALUES (?,?,?,?,?)",
      [frame.id, frame.linkId, frame.source, frame.destination, JSON.stringify(frame)]);
  }

  due(source: string, now: number) {
    // At most one frame per link until its commit returns. Other links keep moving.
    return this.atomic(() => {
      const rows = this.db.query<{ id: string; payload: string }, [string, number]>(`
        SELECT id, payload FROM outbox o WHERE source = ? AND retry_at <= ?
        AND seq = (SELECT min(seq) FROM outbox WHERE link_id = o.link_id)
        ORDER BY retry_at, seq LIMIT 32
      `).all(source, now);
      for (const row of rows) this.db.run(`UPDATE outbox SET retry_at = ? + min(30000, 1000 << min(attempts,5)),
        attempts = attempts + 1 WHERE id = ?`, [now, row.id]);
      return rows.map(row => JSON.parse(row.payload) as MailFrame);
    });
  }

  nextAttempt(source: string) {
    return this.db.query<{ retry_at: number }, [string]>(`
      SELECT retry_at FROM outbox o WHERE source = ?
      AND seq = (SELECT min(seq) FROM outbox WHERE link_id = o.link_id)
      ORDER BY retry_at LIMIT 1
    `).get(source)?.retry_at;
  }

  pendingTransfers(linkId: string) {
    return this.db.query<{ n: number }, [string]>("SELECT count(*) AS n FROM outbox WHERE link_id = ?").get(linkId)!.n;
  }

  confirm(frame: MailFrame) {
    this.atomic(() => {
      const row = this.db.query<{ payload: string }, string[]>(`
        DELETE FROM outbox WHERE id = ? AND link_id = ? AND source = ? AND destination = ? RETURNING payload
      `).get(frame.id, frame.linkId, frame.destination, frame.source);
      if (!row) return;
      const { event } = JSON.parse(row.payload) as MailFrame;
      if (event.kind === "message") this.db.run("UPDATE messages SET received_at = ? WHERE id = ? AND received_at IS NULL",
        [new Date().toISOString(), event.message.id]);
    });
  }

  links(threadId: string) {
    return this.db.query<AgentLink, [string, string]>(
      "SELECT * FROM links WHERE (sender = ? OR recipient = ?) AND status <> 'revoked'"
    ).all(threadId, threadId);
  }

  link(id: string) {
    return this.db.query<AgentLink, [string]>("SELECT * FROM links WHERE id = ?").get(id) ?? undefined;
  }

  offer(link: AgentLink) {
    const previous = this.db.query<AgentLink, [string, string]>(
      "SELECT * FROM links WHERE sender = ? AND requestId = ?"
    ).get(link.sender, link.requestId);
    if (previous) {
      if (previous.senderProject !== link.senderProject || previous.recipientProject !== link.recipientProject
        || previous.recipient !== link.recipient) throw Error("Conflicting link requestId.");
      return previous;
    }
    const result = this.db.run(`INSERT INTO links(id,senderProject,recipientProject,sender,recipient,requestId,status)
      VALUES (?,?,?,?,?,?,'pending') ON CONFLICT DO NOTHING`,
      [link.id, link.senderProject, link.recipientProject, link.sender, link.recipient, link.requestId]);
    if (!result.changes) throw Error("A link already exists. Inspect agent_context.");
    return link;
  }

  updateLink(id: string, status: "active" | "revoked") {
    this.db.transaction(() => {
      this.db.run("UPDATE links SET status = ? WHERE id = ? AND status <> 'revoked'", [status, id]);
      if (status === "revoked") {
        this.db.run("DELETE FROM waits WHERE group_id = ?", [id]);
        this.db.run("DELETE FROM outbox WHERE link_id = ?", [id]);
      }
    })();
  }

  private one(sql: string, ...args: string[]) {
    const row = this.db.query<Row, string[]>(sql).get(...args);
    return row ? decode(row) : undefined;
  }

  message(id: string) {
    return this.one("SELECT payload, received_at, delivered_at, acknowledged_at FROM messages WHERE id = ?", id);
  }

  sent(sender: string, requestId: string) {
    return this.one("SELECT payload, received_at, delivered_at, acknowledged_at FROM messages WHERE sender = ? AND request_id = ?", sender, requestId);
  }

  reply(requestId: string) {
    return this.one("SELECT payload, received_at, delivered_at, acknowledged_at FROM messages WHERE reply_to = ? ORDER BY seq LIMIT 1", requestId);
  }

  transfer(linkId: string) {
    const row = this.db.query<{ attempts: number; retry_at: number; payload: string }, [string]>(
      "SELECT attempts, retry_at, payload FROM outbox WHERE link_id = ? ORDER BY seq LIMIT 1"
    ).get(linkId);
    if (!row) return;
    const { event } = JSON.parse(row.payload) as MailFrame;
    return { count: this.pendingTransfers(linkId), attempts: row.attempts, retryAt: row.retry_at, kind: event.kind,
      messageId: event.kind === "message" ? event.message.id : "messageId" in event ? event.messageId : undefined };
  }

  snapshot(groupId: string, { before, pair, request }: ExchangeQuery = {}): AgentCommunication {
    const clauses = ["group_id = ?"];
    const args = [groupId];
    if (before) {
      clauses.push("seq < (SELECT seq FROM messages WHERE group_id = ? AND id = ?)");
      args.push(groupId, before);
    }
    if (pair) {
      clauses.push("((sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?))");
      args.push(...pair, pair[1], pair[0]);
    }
    if (request) {
      clauses.push("reply_to = ?");
      args.push(request);
    }
    const rows = this.db.query<Row & { replies: number | null }, string[]>(`
      SELECT payload, received_at, delivered_at, acknowledged_at,
        CASE WHEN json_extract(payload,'$.kind') = 'request' THEN
          (SELECT count(*) FROM messages r WHERE r.reply_to = m.id AND r.group_id = m.group_id) END AS replies
      FROM messages m WHERE ${clauses.join(" AND ")} ORDER BY seq DESC LIMIT 101
    `).all(...args);
    const messages = rows.slice(0, 100).reverse().map(row => row.replies === null ? decode(row) : { ...decode(row), replies: row.replies });
    const waits = this.db.query<{ payload: string }, [string]>(
      "SELECT payload FROM waits WHERE group_id = ? ORDER BY rowid"
    ).all(groupId).map(row => JSON.parse(row.payload) as AgentWait);
    const root = request ? this.one("SELECT payload, received_at, delivered_at, acknowledged_at FROM messages WHERE group_id = ? AND id = ?", groupId, request) : undefined;
    return { messages, waits, ...(rows.length > 100 ? { before: messages[0]!.id } : {}),
      ...(root?.kind === "request" ? { request: root } : {}) };
  }

  inbox(recipient: string, routes: { groupId: string; sender: string }[]) {
    // Limit after filtering retired senders. Count the backlog without reading its bodies.
    const filter = `FROM messages WHERE recipient = ? AND delivered_at IS NULL
      AND (group_id, sender) IN (SELECT json_extract(value,'$.groupId'), json_extract(value,'$.sender') FROM json_each(?))`;
    const allowed = JSON.stringify(routes);
    const inbox = this.db.query<Row, [string, string]>(
      `SELECT payload, received_at, delivered_at, acknowledged_at ${filter} ORDER BY seq LIMIT 20`
    ).all(recipient, allowed).map(decode);
    const count = inbox.length < 20 ? inbox.length : this.db.query<{ n: number }, [string, string]>(
      `SELECT count(*) AS n ${filter}`
    ).get(recipient, allowed)!.n;
    return { inbox, remaining: count - inbox.length };
  }

  obligations(kind: "receipt" | "reply", recipient: string, routes: { groupId: string; sender: string }[]) {
    const pending = kind === "receipt"
      ? "acknowledged_at IS NULL AND json_extract(payload,'$.acknowledgment') = 'required'"
      : "json_extract(payload,'$.kind') = 'request' AND NOT EXISTS (SELECT 1 FROM messages r WHERE r.reply_to = messages.id)";
    return this.db.query<Row, [string, string]>(`
      SELECT payload, received_at, delivered_at, acknowledged_at FROM messages
      WHERE recipient = ? AND delivered_at IS NOT NULL AND ${pending}
        AND (group_id, sender) IN (SELECT json_extract(value,'$.groupId'), json_extract(value,'$.sender') FROM json_each(?))
      ORDER BY seq LIMIT 20
    `).all(recipient, JSON.stringify(routes)).map(decode);
  }

  acknowledge(id: string, at: string) {
    this.db.run(`UPDATE messages SET acknowledged_at = ?, delivered_at = coalesce(delivered_at, ?)
      WHERE id = ? AND acknowledged_at IS NULL AND json_extract(payload,'$.acknowledgment') = 'required'`, [at, at, id]);
  }

  readyAcknowledgments(recipient?: string) {
    return this.db.query<{ payload: string }, [string | null]>(`
      SELECT w.payload FROM waits w JOIN messages m ON m.id = w.request
      WHERE w.thread = coalesce(?, w.thread) AND json_extract(w.payload,'$.until') = 'acknowledgment'
        AND m.acknowledged_at IS NOT NULL
    `).all(recipient ?? null).map(row => JSON.parse(row.payload) as AgentWait);
  }

  wakeCandidates(recipient?: string) {
    // Match the partial index first. Only a reply with a current waiter can override queued delivery.
    const sql = `SELECT id, group_id AS groupId, sender AS "from", recipient AS "to" FROM messages
      WHERE delivered_at IS NULL ${recipient === undefined ? "" : "AND recipient = ?"}
      AND (delivery IN ('wake','urgent') OR reply_to IS NOT NULL)
      AND (delivery IN ('wake','urgent') OR reply_to IN (SELECT request FROM waits WHERE request IS NOT NULL))
      ORDER BY seq`;
    return this.db.query<WakeRoute, string[]>(sql).all(...(recipient === undefined ? [] : [recipient]));
  }

  /** Import bypasses submit side effects because the snapshot already contains the final waits. */
  insert(message: AgentMessage) {
    const { deliveredAt, ...payload } = message;
    this.db.run("INSERT INTO messages(payload, delivered_at) VALUES (?, ?)", [JSON.stringify(payload), deliveredAt ?? null]);
  }

  append(message: AgentMessage) {
    if (!isAgentCommunication({ messages: [message], waits: [] })) throw new Error("Invalid agent message.");
    this.db.transaction(() => {
      this.insert(message);
      if (message.kind === "reply") this.acknowledge(message.replyTo!, message.createdAt);
      if (message.kind === "submit") this.db.run("DELETE FROM waits WHERE thread = ?", [message.from]);
    })();
  }

  waits() {
    return this.db.query<{ payload: string }, []>("SELECT payload FROM waits ORDER BY rowid")
      .all().map(row => JSON.parse(row.payload) as AgentWait);
  }

  wait(threadId: string): AgentWait | undefined {
    const row = this.db.query<{ payload: string }, [string]>("SELECT payload FROM waits WHERE thread = ?").get(threadId);
    return row ? JSON.parse(row.payload) : undefined;
  }

  setWait(wait: AgentWait) {
    if (!isAgentCommunication({ messages: [], waits: [wait] })) throw new Error("Invalid agent wait.");
    this.db.run("INSERT OR REPLACE INTO waits(payload) VALUES (?)", [JSON.stringify(wait)]);
  }

  delivered(messages: AgentMessage[], at: string, resolved?: AgentWait) {
    this.db.transaction(() => {
      for (const m of messages) {
        this.db.run("UPDATE messages SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL", [at, m.id]);
        if (m.kind === "reply") this.db.run(
          "DELETE FROM waits WHERE thread = ? AND group_id = ? AND request = ?", [m.to, m.groupId, m.replyTo!]);
      }
      if (resolved) this.db.run(
        "DELETE FROM waits WHERE thread = ? AND group_id = ? AND payload = ?",
        [resolved.threadId, resolved.groupId, JSON.stringify(resolved)]);
    })();
  }

  /** Full export for migration verification and isolated trials only. */
  read() {
    const messages = this.db.query<Row, []>("SELECT payload, received_at, delivered_at, acknowledged_at FROM messages ORDER BY seq").all().map(decode);
    return { messages, waits: this.waits() };
  }
}
