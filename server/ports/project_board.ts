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

export interface ProjectBoard {
  resolve(project: string): string | undefined;
  search(board: string, query: string, after: number, thread?: number): Promise<{
    posts: (BoardPost & { excerpt: string })[]; has_more: boolean; next_cursor: number;
  }>;
  read(id: number): Promise<BoardPost & { body: string }>;
  publish?: (post: BoardDraft, requestId: string) => Promise<BoardPost>;
}
