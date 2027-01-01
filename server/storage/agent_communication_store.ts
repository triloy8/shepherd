import type { Database } from "bun:sqlite";
import type { AgentCommunicationStore, WakeRoute } from "../ports/agent_communication_store.js";
import { isAgentCommunication, type AgentMessage, type AgentWait } from "../../shared/protocol/agent_communication.js";

type Row = { payload: string; delivered_at: string | null };

function decode(row: Row): AgentMessage {
  const message: AgentMessage = JSON.parse(row.payload);
  if (row.delivered_at) message.deliveredAt = row.delivered_at;
  return message;
}

export class SqliteAgentCommunicationStore implements AgentCommunicationStore {
  constructor(private readonly db: Database) {}

  private one(sql: string, ...args: string[]) {
    const row = this.db.query<Row, string[]>(sql).get(...args);
    return row ? decode(row) : undefined;
  }

  message(id: string) {
    return this.one("SELECT payload, delivered_at FROM messages WHERE id = ?", id);
  }

  sent(sender: string, requestId: string) {
    return this.one("SELECT payload, delivered_at FROM messages WHERE sender = ? AND request_id = ?", sender, requestId);
  }

  reply(requestId: string) {
    return this.one("SELECT payload, delivered_at FROM messages WHERE reply_to = ? ORDER BY seq LIMIT 1", requestId);
  }

  snapshot(groupId: string) {
    const messages = this.db.query<Row, [string]>(`
      SELECT payload, delivered_at FROM messages WHERE group_id = ? ORDER BY seq DESC LIMIT 100
    `).all(groupId).reverse().map(decode);
    const waits = this.db.query<{ payload: string }, [string]>(
      "SELECT payload FROM waits WHERE group_id = ? ORDER BY rowid"
    ).all(groupId).map(row => JSON.parse(row.payload) as AgentWait);
    return { messages, waits };
  }

  inbox(recipient: string, routes: { groupId: string; sender: string }[]) {
    // Limit after filtering retired senders. Count the backlog without reading its bodies.
    const filter = `FROM messages WHERE recipient = ? AND delivered_at IS NULL
      AND (group_id, sender) IN (SELECT json_extract(value,'$.groupId'), json_extract(value,'$.sender') FROM json_each(?))`;
    const allowed = JSON.stringify(routes);
    const inbox = this.db.query<Row, [string, string]>(
      `SELECT payload, delivered_at ${filter} ORDER BY seq LIMIT 20`
    ).all(recipient, allowed).map(decode);
    const count = inbox.length < 20 ? inbox.length : this.db.query<{ n: number }, [string, string]>(
      `SELECT count(*) AS n ${filter}`
    ).get(recipient, allowed)!.n;
    return { inbox, remaining: count - inbox.length };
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

  delivered(messages: AgentMessage[], at: string, children?: AgentWait) {
    this.db.transaction(() => {
      for (const m of messages) {
        this.db.run("UPDATE messages SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL", [at, m.id]);
        if (m.kind === "reply") this.db.run(
          "DELETE FROM waits WHERE thread = ? AND group_id = ? AND request = ?", [m.to, m.groupId, m.replyTo!]);
      }
      if (children) this.db.run(
        "DELETE FROM waits WHERE thread = ? AND group_id = ? AND request IS NULL AND payload = ?",
        [children.threadId, children.groupId, JSON.stringify(children)]);
    })();
  }

  /** Full export for migration verification and isolated trials only. */
  read() {
    const messages = this.db.query<Row, []>("SELECT payload, delivered_at FROM messages ORDER BY seq").all().map(decode);
    return { messages, waits: this.waits() };
  }
}
