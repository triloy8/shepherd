/** The host maps a project to one board. Only the transport holds credentials. */
export type BoardPost = {
  id: number;
  board: string;
  thread_id: number | null;
  agent_id: string;
  kind: string;
  title: string;
  created_at: string;
};
export type BoardDraft = Pick<BoardPost, "board" | "thread_id" | "agent_id" | "kind" | "title"> & { body: string };

export type BoardPage = {
  posts: (BoardPost & { excerpt: string; replies?: number })[];
  has_more: boolean;
  next_cursor: number;
};

export interface ProjectBoard {
  origin?: string;
  tip?: (board: string) => Promise<number>;
  resolve(project: string): string | undefined;
  search(board: string, query: string, after: number, thread?: number, kind?: string): Promise<BoardPage>;
  threads?: (board: string, before: number) => Promise<BoardPage>;
  backlinks?: (id: number, after: number) => Promise<BoardPage>;
  read(id: number): Promise<BoardPost & { body: string }>;
  publish?: (post: BoardDraft, requestId: string) => Promise<BoardPost>;
}

export interface BoardWatchStore {
  list(scope: string): import("../../shared/protocol/logbook.js").BoardSubscription[];
  add(scope: string, filter: import("../../shared/protocol/logbook.js").BoardFilter, cursor: number): void;
  remove(scope: string, id: string): void;
  advance(scope: string, changes: { id: string; from: number; to: number; posts: number[] }[]): void;
  pending(scope: string, mode: string, limit: number): number[];
  clear(scope: string, mode: string, through: number): void;
}
