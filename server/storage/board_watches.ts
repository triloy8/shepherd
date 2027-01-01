import { randomUUID } from "node:crypto";
import type { Database } from "bun:sqlite";
import type { BoardFilter, BoardSubscription } from "../../shared/protocol/logbook.js";
import type { BoardWatchStore } from "../ports/project_board.js";

export const watchSchema = `
  CREATE TABLE board_watches (
    id TEXT PRIMARY KEY, scope TEXT NOT NULL, filter TEXT NOT NULL, cursor INTEGER NOT NULL,
    UNIQUE(scope, filter)
  ) STRICT;
  CREATE TABLE board_notices (
    watch TEXT NOT NULL REFERENCES board_watches(id) ON DELETE CASCADE,
    post INTEGER NOT NULL, PRIMARY KEY(watch, post)
  ) STRICT;
  PRAGMA user_version = 6;
`;

export class SqliteBoardWatches implements BoardWatchStore {
  constructor(private db: Database) {}

  list(scope: string): BoardSubscription[] {
    return this.db.query<{ id: string; filter: string; cursor: number }, [string]>(
      "SELECT id, filter, cursor FROM board_watches WHERE scope = ? ORDER BY rowid"
    ).all(scope).map(({ id, filter, cursor }) => ({ ...JSON.parse(filter), id, cursor }));
  }

  add(scope: string, filter: BoardFilter, cursor: number) {
    this.db.run("INSERT INTO board_watches VALUES (?,?,?,?) ON CONFLICT(scope,filter) DO NOTHING",
      [randomUUID(), scope, JSON.stringify(filter), cursor]);
  }

  remove(scope: string, id: string) {
    this.db.run("DELETE FROM board_watches WHERE scope = ? AND id = ?", [scope, id]);
  }

  advance(scope: string, changes: { id: string; from: number; to: number; posts: number[] }[]) {
    this.db.transaction(() => {
      for (const change of changes) {
        const updated = this.db.run("UPDATE board_watches SET cursor = ? WHERE scope = ? AND id = ? AND cursor = ?",
          [change.to, scope, change.id, change.from]);
        if (!updated.changes) continue; // Removed or advanced by a concurrent reader.
        for (const post of change.posts) this.db.run("INSERT OR IGNORE INTO board_notices VALUES (?,?)", [change.id, post]);
      }
    })();
  }

  pending(scope: string, mode: string, limit: number) {
    return this.db.query<{ post: number }, [string, string, number]>(`
      SELECT DISTINCT post FROM board_notices JOIN board_watches ON watch = id
      WHERE scope = ? AND json_extract(filter,'$.mode') = ? ORDER BY post LIMIT ?
    `).all(scope, mode, limit).map(row => row.post);
  }

  clear(scope: string, mode: string, through: number) {
    this.db.run(`DELETE FROM board_notices WHERE post <= ? AND watch IN
      (SELECT id FROM board_watches WHERE scope = ? AND json_extract(filter,'$.mode') = ?)`, [through, scope, mode]);
  }
}
