import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import type { Alarm, AlarmRequest, AlarmStore } from "../ports/conversation_alarms.js";

export const alarmSchema = `
  CREATE TABLE conversation_alarms (
    id TEXT PRIMARY KEY, threadId TEXT NOT NULL, project TEXT NOT NULL, provider TEXT NOT NULL,
    requestId TEXT NOT NULL, dueAt INTEGER NOT NULL, note TEXT,
    nextCheck INTEGER, status TEXT NOT NULL DEFAULT 'pending',
    reason TEXT, turnId TEXT, failures INTEGER NOT NULL DEFAULT 0,
    UNIQUE(threadId, requestId),
    CHECK(status IN ('pending','dispatching','fired','cancelled','review')),
    CHECK((status='pending') = (nextCheck IS NOT NULL))
  ) STRICT;
  CREATE INDEX alarms_due ON conversation_alarms(nextCheck) WHERE status='pending';
  PRAGMA user_version = 7;
`;

export const quotaAlarmSchema = `
  ALTER TABLE conversation_alarms ADD COLUMN minRemainingPercent INTEGER
    CHECK(minRemainingPercent BETWEEN 1 AND 100);
  ALTER TABLE conversation_alarms ADD COLUMN quotaDeferrals INTEGER NOT NULL DEFAULT 0;
  PRAGMA user_version = 8;
`;

export class SqliteAlarms implements AlarmStore {
  constructor(private readonly db: Database) {}

  schedule(request: AlarmRequest, now: number) {
    return this.db.transaction(() => {
      const { threadId, requestId, project, provider, dueAt, note, minRemainingPercent } = request;
      const prior = this.db.query<Alarm, [string,string]>(
        "SELECT * FROM conversation_alarms WHERE threadId=? AND requestId=?").get(threadId, requestId);
      if (prior) {
        if (prior.project !== project || prior.provider !== provider || prior.dueAt !== dueAt || prior.note !== note ||
            prior.minRemainingPercent !== minRemainingPercent)
          throw Error("Schedule request ID already used with different arguments.");
        return prior;
      }
      if (dueAt <= now) throw Error("Choose a future dueAt time.");
      return this.db.query<Alarm, [string,string,string,string,string,number,string|null,number,number|null]>(`
        INSERT INTO conversation_alarms(id,threadId,project,provider,requestId,dueAt,note,nextCheck,minRemainingPercent)
        VALUES (?,?,?,?,?,?,?,?,?) RETURNING *`).get(randomUUID(), threadId, project, provider, requestId, dueAt, note, dueAt, minRemainingPercent)!;
    }).immediate();
  }

  list(threadId: string) {
    return this.db.query<Alarm, [string]>(`SELECT * FROM conversation_alarms WHERE threadId=?
      ORDER BY status IN ('pending','dispatching','review') DESC, dueAt DESC`).all(threadId);
  }

  inspect(threadId: string) {
    // Limit completed history without hiding any outstanding or uncertain wake.
    return this.db.query<Alarm, [string, string]>(`
      SELECT * FROM conversation_alarms WHERE threadId=? AND status IN ('pending','dispatching','review')
      UNION ALL SELECT * FROM (
        SELECT * FROM conversation_alarms WHERE threadId=? AND status IN ('cancelled','fired')
        ORDER BY rowid DESC LIMIT 10
      )`).all(threadId, threadId);
  }

  cancel(threadId: string, id: string) {
    return this.db.transaction(() => {
      this.db.run("UPDATE conversation_alarms SET status='cancelled',nextCheck=NULL,reason=NULL WHERE threadId=? AND id=? AND status='pending'", [threadId, id]);
      return this.db.query<Alarm, [string,string]>("SELECT * FROM conversation_alarms WHERE threadId=? AND id=?").get(threadId, id);
    }).immediate();
  }

  cancelAll(threadId: string) {
    this.db.run("UPDATE conversation_alarms SET status='cancelled',nextCheck=NULL,reason='archive' WHERE threadId=? AND status='pending'", [threadId]);
  }

  next() {
    return this.db.query<Alarm, []>("SELECT * FROM conversation_alarms WHERE status='pending' ORDER BY nextCheck,rowid LIMIT 1").get();
  }

  defer(id: string, nextCheck: number, reason: string, failures: number) {
    this.db.run("UPDATE conversation_alarms SET nextCheck=?,reason=?,failures=? WHERE id=? AND status='pending'", [nextCheck, reason, failures, id]);
  }

  deferQuota(id: string, nextCheck: number, reason: string) {
    this.db.run(`UPDATE conversation_alarms SET nextCheck=?,reason=?,failures=0,quotaDeferrals=quotaDeferrals+1
      WHERE id=? AND status='pending'`, [nextCheck, reason, id]);
  }

  claim(id: string, now: number) {
    return this.db.query("UPDATE conversation_alarms SET status='dispatching',nextCheck=NULL,reason=NULL WHERE id=? AND status='pending' AND nextCheck<=? RETURNING id").get(id, now) !== null;
  }

  finish(id: string, status: "review" | "fired", reason: string | null, turnId: string | null = null) {
    this.db.run(`UPDATE conversation_alarms SET status=?,reason=?,turnId=?,nextCheck=NULL
      WHERE id=? AND (status='dispatching' OR (status='pending' AND ?='review'))`, [status, reason, turnId, id, status]);
  }
}
