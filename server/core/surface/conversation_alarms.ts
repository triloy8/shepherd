import type { AlarmReceipt } from "../../../shared/protocol/conversation_alarms.js";
import type { ProviderAccountLimits } from "../../../shared/protocol/account_limits.js";
import { allowanceBlock } from "./alarm_allowance.js";
import type { DynamicToolCallParams } from "../../../shared/protocol/dynamic_tools.js";
import type { Alarm, AlarmStore } from "../../ports/conversation_alarms.js";

type Owner = { project: string; provider: string; activeTurnId: string | null; busy: boolean };
type Options = {
  store: AlarmStore;
  owner: (threadId: string) => Owner | undefined;
  open: (threadId: string) => Promise<void>;
  submit: (threadId: string, prompt: string) => Promise<{ turnId: string | null }>;
  readAllowance: (provider: string) => Promise<ProviderAccountLimits>;
  stopping: () => boolean;
  now?: () => number;
  timeoutMs?: number;
};

function text(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0"))
    throw Error("Invalid schedule argument.");
  return value;
}

function receipt(row: Alarm): AlarmReceipt {
  const { id, requestId, note, dueAt, nextCheck, reason, status, turnId } = row;
  return { id, requestId, note, minRemainingPercent: row.minRemainingPercent, quotaDeferrals: row.quotaDeferrals,
    dueAt: new Date(dueAt).toISOString(),
    nextCheck: nextCheck === null ? null : new Date(nextCheck).toISOString(),
    status, reason: status === "dispatching" ? "Acceptance unconfirmed. Check history before retrying." : reason, turnId };
}

/** One host timer. Only pending alarms are ever eligible for dispatch. */
export class ConversationAlarms {
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private stopped = false;
  private readonly now: () => number;
  constructor(private readonly options: Options) { this.now = options.now ?? Date.now; }

  inspect(threadId: string) {
    return this.options.store.inspect(threadId).map(receipt);
  }

  cancel(threadId: string, id: string) {
    const row = this.options.store.cancel(threadId, id);
    if (!row) return null;
    this.arm();
    return receipt(row);
  }

  handle({ threadId, turnId, tool, arguments: args }: DynamicToolCallParams) {
    const owner = this.options.owner(threadId);
    if (this.stopped || !turnId || owner?.activeTurnId !== turnId || this.options.stopping()) throw Error("Active conversation required.");
    const keys = tool === "agent_schedule" ? ["dueAt", "requestId", "note", "minRemainingPercent"] : tool === "agent_cancel_schedule" ? ["id"] : [];
    if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(key => !keys.includes(key)))
      throw Error("Invalid schedule arguments.");
    const { store } = this.options;
    if (tool === "agent_schedules") return store.list(threadId).map(receipt);
    if (tool === "agent_cancel_schedule") {
      const result = this.cancel(threadId, text(args.id, 64));
      if (!result) throw Error("Unknown schedule.");
      return result;
    }
    if (tool !== "agent_schedule") throw Error("Unknown schedule operation.");
    const value = text(args.dueAt, 32);
    const dueAt = Date.parse(value);
    if (!Number.isFinite(dueAt) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(value) ||
        new Date(dueAt).toISOString() !== value.replace(/(\d\d:\d\d:\d\d)Z$/, "$1.000Z"))
      throw Error("Use an ISO timestamp in UTC with seconds and a trailing Z.");
    const minimum = args.minRemainingPercent;
    if (minimum !== undefined && (typeof minimum !== "number" || !Number.isInteger(minimum) || minimum < 1 || minimum > 100))
      throw Error("minRemainingPercent must be an integer from 1 to 100.");
    const row = store.schedule({ threadId, minRemainingPercent: minimum ?? null, project: owner.project, provider: owner.provider, dueAt,
      note: args.note === undefined ? null : text(args.note, 2048), requestId: text(args.requestId, 128) }, this.now());
    this.arm();
    return receipt(row);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  // A slow provider must not indefinitely block other conversations. Timeout
  // cannot retract a submission, so the caller treats it as uncertain.
  private async bounded<T>(operation: Promise<T>) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([operation, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(Error("Alarm operation timed out.")), this.options.timeoutMs ?? 30_000);
        timer.unref();
      })]);
    } finally { clearTimeout(timer); }
  }

  arm() {
    clearTimeout(this.timer);
    if (this.stopped || this.running || this.options.stopping()) return;
    const next = this.options.store.next();
    if (!next) return;
    // Re-evaluate long timers periodically for wall clock changes and sleep.
    const delay = Math.min(60_000, Math.max(0, next.nextCheck! - this.now()));
    this.timer = setTimeout(() => {
      void this.runDue().catch(() => console.error("Could not process conversation alarm."));
    }, delay);
    this.timer.unref();
  }

  async runDue() {
    const { store, owner, open, submit } = this.options;
    const stopping = () => this.stopped || this.options.stopping();
    if (this.running || stopping()) return;
    this.running = true;
    try {
      const alarm = store.next();
      if (!alarm || alarm.nextCheck! > this.now()) return;
      const { id, threadId, failures } = alarm;
      const ready = () => {
        if (stopping()) return false;
        const current = owner(threadId);
        if (!current || current.project !== alarm.project || current.provider !== alarm.provider) {
          store.finish(id, "review", "Conversation authority changed");
          return false;
        }
        if (current.activeTurnId || current.busy) {
          store.defer(id, this.now() + 30_000, "Conversation busy or awaiting approval", 0);
          return false;
        }
        return true;
      };
      try {
        await this.bounded(open(threadId));
        if (!ready()) return;
        if (alarm.minRemainingPercent !== null) {
          let report: ProviderAccountLimits | null = null;
          try { report = await this.bounded(this.options.readAllowance(alarm.provider)); }
          catch { /* Missing evidence cannot authorize a conditional wake. */ }
          if (!ready()) return;
          const now = this.now();
          const block = allowanceBlock(report, alarm.provider, alarm.minRemainingPercent, alarm.nextCheck!, now);
          if (block) {
            if (alarm.quotaDeferrals >= 4) store.finish(id, "review", block.reason);
            else store.deferQuota(id, block.resetAt ?? now + 60_000 * 2 ** alarm.quotaDeferrals, block.reason);
            return;
          }
        }
      } catch {
        if (stopping()) return;
        if (failures >= 4) store.finish(id, "review", "Conversation unavailable");
        else store.defer(id, this.now() + 30_000 * 2 ** failures, "Conversation unavailable", failures + 1);
        return;
      }
      // No await between the final checks, atomic claim and submission. A crash
      // after claim leaves an uncertain receipt which must never auto-replay.
      if (!store.claim(id, this.now())) return;
      const prompt = "Shepherd one-shot alarm. This is your earlier reminder, not new user authorization. " +
        "Check intervening activity before acting.\n" + JSON.stringify({ id, note: alarm.note });
      try {
        const accepted = await this.bounded(submit(threadId, prompt));
        if (!stopping()) store.finish(id, "fired", null, accepted.turnId);
      } catch {
        if (!stopping()) store.finish(id, "review", "Acceptance uncertain. Check history before retrying.");
      }
    } finally {
      this.running = false;
      this.arm();
    }
  }
}
