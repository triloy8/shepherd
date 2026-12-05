import { execFile, type ChildProcess } from "node:child_process";
import type { ListModelsRequest, ListModelsResponse } from "../../../shared/protocol/requests.js";
import { paginate } from "../shared/history_pages.js";
import type { AntigravityConfig } from "./config.js";

type ModelEntry = ListModelsResponse["data"][number];

const CACHE_TTL_MS = 10 * 60_000;
const COMMAND_TIMEOUT_MS = 15_000;
const EFFORT_ORDER = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;
const EFFORT_SUFFIX = new RegExp(`-(${EFFORT_ORDER.join("|")})$`);

export function parseAntigravityModels(stdout: string, defaults: { model?: string; effort?: string } = {}): ModelEntry[] {
  const entries = new Map<string, { displayName: string; efforts: Map<string, string> }>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\S+)\s+(.+)$/.exec(line);
    if (!match) continue;
    const rawId = match[1]!;
    const rawName = match[2]!.trim();
    const effortMatch = EFFORT_SUFFIX.exec(rawId);
    const effort = effortMatch?.[1] ?? null;
    const id = effort ? rawId.slice(0, -(effort.length + 1)) : rawId;
    const displayName = effort ? rawName.replace(/\s*\([^()]+\)\s*$/, "").trim() || id : rawName;
    const effortLabel = effort ? (/\(([^()]+)\)\s*$/.exec(rawName)?.[1]?.trim() || effort) : null;
    let entry = entries.get(id);
    if (!entry) {
      entry = { displayName, efforts: new Map() };
      entries.set(id, entry);
    }
    if (effort && effortLabel) entry.efforts.set(effort, effortLabel);
  }

  const ids = [...entries.keys()];
  const defaultModelId = defaults.model && entries.has(defaults.model) ? defaults.model : ids[0] ?? null;

  return ids.map(id => {
    const entry = entries.get(id)!;
    const sortedEfforts = [...entry.efforts.entries()]
      .sort(([a], [b]) => EFFORT_ORDER.indexOf(a as (typeof EFFORT_ORDER)[number]) - EFFORT_ORDER.indexOf(b as (typeof EFFORT_ORDER)[number]))
      .map(([value, description]) => ({ value, description }));
    const defaultEffort = sortedEfforts.length
      ? (defaults.effort && sortedEfforts.some(row => row.value === defaults.effort) ? defaults.effort : sortedEfforts[0]!.value)
      : null;
    return {
      id,
      displayName: entry.displayName,
      description: "",
      hidden: false,
      isDefault: id === defaultModelId,
      inputModalities: ["text", "image"] as const,
      supportedEfforts: sortedEfforts.length ? sortedEfforts : null,
      defaultEffort,
    };
  });
}

export class AntigravityModelCatalog {
  private cached: { models: ModelEntry[]; at: number } | null = null;
  private pending: Promise<ModelEntry[]> | null = null;
  private running: ChildProcess | null = null;
  private stopped = false;

  constructor(
    private readonly config: AntigravityConfig,
    private readonly fetchStdout?: () => Promise<string>,
  ) {}

  async list(request: ListModelsRequest): Promise<ListModelsResponse> {
    const models = await this.load();
    const page = paginate(models, request);
    return { data: page.data, nextCursor: page.nextCursor };
  }

  stop(): void {
    this.stopped = true;
    this.running?.kill();
    this.running = null;
  }

  private async load(): Promise<ModelEntry[]> {
    if (this.cached && Date.now() - this.cached.at < CACHE_TTL_MS) return this.cached.models;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      try {
        const stdout = this.fetchStdout ? await this.fetchStdout() : await this.execModels();
        const models = parseAntigravityModels(stdout, { model: this.config.defaultModel, effort: this.config.defaultEffort });
        if (models.length) this.cached = { models, at: Date.now() };
        return models;
      } catch (error) {
        if (this.cached) return this.cached.models;
        throw error;
      }
    })().finally(() => { this.pending = null; });
    return this.pending;
  }

  private execModels(): Promise<string> {
    if (this.stopped) return Promise.reject(new Error("Antigravity model catalog stopped."));
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.config.executable,
        ["models"],
        { env: this.config.env, timeout: COMMAND_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
        (error, stdout) => {
          if (this.running === child) this.running = null;
          if (error) { reject(new Error(`Could not list Antigravity models: ${error.message}`)); return; }
          resolve(stdout);
        },
      );
      this.running = child;
    });
  }
}
