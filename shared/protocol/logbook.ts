export const postKinds = ["note", "context", "backlog", "finding", "decision", "run", "state"] as const;
export type LogbookPost = {
  id: number;
  thread: number;
  author: string;
  kind: string;
  title: string;
  createdAt: string;
  excerpt?: string;
  body?: string;
  replies?: number;
};

export type LogbookPage = {
  board: string;
  posts: LogbookPost[];
  post?: LogbookPost;
  next?: number;
};

export type BoardFilter = {
  mode: "observe" | "digest" | "notify";
  thread?: number;
  author?: string;
  kinds?: string[];
};
export type BoardSubscription = BoardFilter & { id: string; cursor: number };
export type BoardUpdates = {
  board: string;
  subscriptions: BoardSubscription[];
  pending: Partial<Record<BoardFilter["mode"], number[]>>;
  more: boolean;
};
