export type AlarmRequest = {
  threadId: string;
  project: string;
  provider: string;
  requestId: string;
  dueAt: number;
  note: string | null;
  minRemainingPercent: number | null;
};

export type Alarm = AlarmRequest & {
  id: string;
  nextCheck: number | null;
  status: import("../../shared/protocol/conversation_alarms.js").AlarmReceipt["status"];
  reason: string | null;
  turnId: string | null;
  failures: number;
  quotaDeferrals: number;
};

export interface AlarmStore {
  schedule(request: AlarmRequest, now: number): Alarm;
  list(threadId: string): Alarm[];
  inspect(threadId: string): Alarm[];
  cancel(threadId: string, id: string): Alarm | null;
  cancelAll(threadId: string): void;
  next(): Alarm | null;
  defer(id: string, nextCheck: number, reason: string, failures: number): void;
  deferQuota(id: string, nextCheck: number, reason: string): void;
  claim(id: string, now: number): boolean;
  finish(id: string, status: "review" | "fired", reason: string | null, turnId?: string | null): void;
}
