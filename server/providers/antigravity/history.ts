import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HistoryTurn, ListStoredThreadsRequest, ThreadRecord, ThreadTokenUsage } from "../../../shared/protocol/requests.js";
import { paginate } from "../shared/history_pages.js";

export type StoredThread = ThreadRecord & {
  id: string;
  cwd: string;
  createdAt: number;
  updatedAt: number;
  effort: string | null;
  instructions: string;
  baselineEfforts?: Array<[string, string]>;
  tokenUsage?: ThreadTokenUsage | null;
  archived?: boolean;
  nameSource?: "shepherd" | "antigravity";
};

function atomicWrite(path: string, data: unknown): void {
  const temp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  try { renameSync(temp, path); }
  catch (error) { unlinkSync(temp); throw error; }
}

export function visibleThread({ instructions: _instructions, effort: _effort, baselineEfforts: _baselineEfforts, tokenUsage: _tokenUsage, archived: _archived, nameSource: _nameSource, ...thread }: StoredThread): ThreadRecord {
  return thread;
}

/** Separate thread metadata from turns so updating an active turn does not rewrite history. */
export class AntigravityHistory {
  constructor(private readonly root: string) {}

  private folder(id: string): string {
    return join(this.root, createHash("sha256").update(id).digest("hex"));
  }

  owns(id: string): boolean { return existsSync(join(this.folder(id), "thread.json")); }

  read(id: string): StoredThread {
    if (!this.owns(id)) throw new Error("Unknown Antigravity conversation.");
    const data = this.readMetadata(this.folder(id));
    if (data.id !== id) throw new Error("Invalid Antigravity conversation identity.");
    return data;
  }

  write(thread: StoredThread): void {
    const dir = this.folder(thread.id);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    atomicWrite(join(dir, "thread.json"), thread);
  }

  writeTurn(id: string, turn: HistoryTurn): void {
    const key = createHash("sha256").update(turn.id).digest("hex");
    atomicWrite(join(this.folder(id), `turn-${key}.json`), turn);
  }

  rename(id: string, name: string): StoredThread {
    const thread = this.read(id);
    thread.name = name;
    thread.nameSource = "shepherd";
    this.write(thread);
    return thread;
  }

  setArchived(id: string, archived: boolean): StoredThread {
    const thread = this.read(id);
    thread.archived = archived;
    this.write(thread);
    return thread;
  }

  copyTurns(sourceId: string, targetId: string): void {
    this.read(sourceId);
    const sourceDir = this.folder(sourceId);
    const targetDir = this.folder(targetId);
    mkdirSync(targetDir, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(sourceDir)) {
      if (/^turn-[0-9a-f]{64}\.json$/.test(name)) {
        copyFileSync(join(sourceDir, name), join(targetDir, name));
      }
    }
  }

  turns(id: string, active?: HistoryTurn): HistoryTurn[] {
    this.read(id);
    const dir = this.folder(id);
    return readdirSync(dir).filter(name => /^turn-[0-9a-f]{64}\.json$/.test(name)).map(name => {
      const turn = JSON.parse(readFileSync(join(dir, name), "utf8")) as HistoryTurn;
      if (active?.id === turn.id) return structuredClone(active);
      if (turn.status === "in_progress") {
        turn.status = "interrupted";
        for (const item of turn.items) if (item.type === "activity" && item.status === "started") item.status = "failed";
      }
      return turn;
    }).sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0) || a.id.localeCompare(b.id));
  }

  list(request: ListStoredThreadsRequest) {
    if (!existsSync(this.root)) return paginate([], request);
    const wantArchived = Boolean(request.archived);
    const roots = request.cwd ? [request.cwd].flat() : null;
    const query = request.searchTerm?.toLowerCase();
    const key = request.sortKey === "created_at" ? "createdAt" : "updatedAt";
    const direction = request.sortDirection === "asc" ? 1 : -1;
    const threads = readdirSync(this.root).filter(name => /^[0-9a-f]{64}$/.test(name))
      .map(name => join(this.root, name)).filter(dir => existsSync(join(dir, "thread.json")))
      .map(dir => this.readMetadata(dir))
      .filter(thread => Boolean(thread.archived) === wantArchived && (!roots || roots.includes(thread.cwd)) && (!query || `${thread.name ?? ""} ${thread.preview ?? ""}`.toLowerCase().includes(query)))
      .sort((a, b) => direction * (a[key] - b[key]) || a.id.localeCompare(b.id));
    return paginate(threads.map(visibleThread), request);
  }

  private readMetadata(dir: string): StoredThread {
    return JSON.parse(readFileSync(join(dir, "thread.json"), "utf8")) as StoredThread;
  }
}
