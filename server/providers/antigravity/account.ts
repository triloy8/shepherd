import { execFile, type ChildProcess } from "node:child_process";
import type { AccountLimitWindow, ProviderAccountLimits } from "../../../shared/protocol/account_limits.js";
import type { ProviderAccount } from "../../ports/provider_services.js";
import { fields, list, string } from "./acp.js";
import { antigravityConfig, type AntigravityConfig } from "./config.js";

const CACHE_TTL_MS = 60_000;
const COMMAND_TIMEOUT_MS = 15_000;

const finite = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;

function parseResetTime(value: unknown): number | null {
  const raw = string(value);
  if (!raw) return null;
  const ms = Date.parse(raw);
  // Antigravity reports Unix epoch (1970-01-01T00:00:00Z) for untouched quota buckets.
  return Number.isFinite(ms) && ms > 0 ? ms / 1000 : null;
}

function windowDetails(window: string | null, fallbackName: string | null): { durationMinutes: number | null; subtitle: string | null } {
  switch (window) {
    case "5h": return { durationMinutes: 300, subtitle: "5-hour window" };
    case "weekly": return { durationMinutes: 10080, subtitle: "Weekly window" };
    default: return { durationMinutes: null, subtitle: fallbackName };
  }
}

export function mapAntigravityUsage(payload: unknown, plan: string | null = null, now = Date.now() / 1000): ProviderAccountLimits {
  const root = fields(payload);
  const data = fields(fields(root.command).data);
  const groups = list(data.groups).map(fields);
  const windows: AccountLimitWindow[] = [];

  for (const group of groups) {
    const groupName = string(group.name)?.trim() || "Antigravity";
    const groupWindows: AccountLimitWindow[] = [];
    for (const bucket of list(group.buckets).map(fields)) {
      const id = string(bucket.id)?.trim();
      if (!id) continue;
      const remaining = finite(bucket.remaining_fraction);
      const clamped = remaining === null ? null : Math.max(0, Math.min(1, remaining));
      const used = clamped === null ? null : Math.round((1 - clamped) * 1000) / 10;
      const { durationMinutes, subtitle } = windowDetails(string(bucket.window), string(bucket.name));
      groupWindows.push({
        id,
        groupId: groupName,
        label: groupName,
        subtitle,
        durationMinutes,
        usedPercent: used,
        resetsAt: parseResetTime(bucket.reset_time),
        status: used === null ? null : used >= 100 ? "limited" : used >= 90 ? "warning" : "available",
        observedAt: now,
        stale: false,
      });
    }
    groupWindows.sort((a, b) => (a.durationMinutes ?? Number.MAX_SAFE_INTEGER) - (b.durationMinutes ?? Number.MAX_SAFE_INTEGER));
    windows.push(...groupWindows);
  }

  return {
    provider: "antigravity",
    account: { plan, authentication: "subscription", signedIn: windows.length > 0 ? true : null },
    availability: windows.length ? "available" : "unavailable",
    source: windows.length ? "provider" : "none",
    checkedAt: now,
    stale: false,
    ordinaryUsageAllowed: windows.length
      ? windows.some(window => window.status === "limited")
        ? false
        : windows.every(window => window.usedPercent !== null) ? true : null
      : null,
    windows,
    extraUsage: null,
    resets: { availableCount: null, credits: null },
    message: windows.length ? null : "Antigravity has not reported account quota windows.",
  };
}

export class AntigravityAccount implements ProviderAccount {
  private cached: { limits: ProviderAccountLimits; at: number } | null = null;
  private pending: Promise<ProviderAccountLimits> | null = null;
  private running: ChildProcess | null = null;
  private plan: string | null = null;
  private stopped = false;

  constructor(
    private readonly config: AntigravityConfig = antigravityConfig(),
    private readonly fetchUsage?: () => Promise<unknown>,
  ) {}

  observePlan(plan: string | null): void {
    const trimmed = plan?.trim() || null;
    if (!trimmed) return;
    this.plan = trimmed;
    if (this.cached) {
      this.cached = {
        ...this.cached,
        limits: { ...this.cached.limits, account: { ...this.cached.limits.account, plan: trimmed } },
      };
    }
  }

  async read(refresh = false): Promise<ProviderAccountLimits> {
    if (!refresh && this.cached && Date.now() - this.cached.at < CACHE_TTL_MS) {
      return this.cached.limits;
    }
    if (this.pending) return this.pending;
    this.pending = this.load().finally(() => { this.pending = null; });
    return this.pending;
  }

  stop(): void {
    this.stopped = true;
    this.running?.kill();
    this.running = null;
  }

  private async load(): Promise<ProviderAccountLimits> {
    const now = Date.now() / 1000;
    try {
      const payload = this.fetchUsage ? await this.fetchUsage() : await this.execUsage();
      const limits = mapAntigravityUsage(payload, this.plan, now);
      if (limits.availability === "available") this.cached = { limits, at: Date.now() };
      return limits;
    } catch (error) {
      if (this.cached) {
        return {
          ...this.cached.limits,
          stale: true,
          windows: this.cached.limits.windows.map(window => ({ ...window, stale: true })),
        };
      }
      const message = error instanceof Error ? error.message : "Could not read Antigravity usage.";
      return {
        provider: "antigravity",
        account: { plan: this.plan, authentication: "subscription", signedIn: null },
        availability: "unavailable",
        source: "none",
        checkedAt: now,
        stale: false,
        ordinaryUsageAllowed: null,
        windows: [],
        extraUsage: null,
        resets: { availableCount: null, credits: null },
        message,
      };
    }
  }

  private execUsage(): Promise<unknown> {
    if (this.stopped) return Promise.reject(new Error("Antigravity account reader stopped."));
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.config.executable,
        ["usage", "--json"],
        { env: this.config.env, timeout: COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
        (error, stdout) => {
          if (this.running === child) this.running = null;
          if (error) { reject(new Error(`Could not read Antigravity usage: ${error.message}`)); return; }
          try { resolve(JSON.parse(stdout)); }
          catch { reject(new Error("Antigravity returned invalid usage JSON.")); }
        },
      );
      this.running = child;
    });
  }
}
