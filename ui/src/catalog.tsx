import type { ListedConversation } from "../../shared/protocol/web";
import type { StoredThreadSummary } from "../../shared/protocol/requests";
import { threadKey } from "./device";
import { rowsFor, type Catalog, type Device } from "./fleet";

export type ConversationRow = {
  key: string;
  device: Device;
  title: string;
  provider?: string;
  thread?: StoredThreadSummary;
  handle?: ListedConversation;
  activity?: ListedConversation["activity"];
};

export function conversationRows(pages: Catalog[], archived: boolean): ConversationRow[] {
  const stored = rowsFor(pages);
  const known = new Set(stored.map(item => item.key));
  const live = archived ? [] : pages.flatMap(({ handles, device }) => handles.flatMap(handle => {
    const key = threadKey(device.id, handle.threadId);
    return known.has(key) ? [] : [{
      key, device, handle, title: handle.name || "Untitled conversation", provider: handle.provider,
      activity: handle.activity,
    }];
  }));
  return [...live, ...stored.map(row => ({
    ...row, activity: row.handle?.activity, provider: row.thread.provider,
    title: row.thread.name || row.thread.preview?.trim().slice(0, 70) || "Untitled conversation",
  }))];
}

export function matchesRow(row: ConversationRow, query: string) {
  const term = query.trim().toLowerCase();
  return !term || [row.title, row.device.name, row.provider, row.thread?.preview, row.handle?.project, row.thread?.cwd]
    .some(field => field?.toLowerCase().includes(term));
}

export function Activity({ row }: { row: ConversationRow }) {
  if (row.activity) return <small className={`activity ${row.activity}`}>{
    { review: "Review", waiting: "Waiting", running: "Running" }[row.activity]
  }</small>;
  const time = row.thread?.updatedAt || row.thread?.createdAt;
  if (!time) return row.handle ? <span className="status-dot" title="Attached" /> : null;
  const timestamp = time < 1e12 ? time * 1000 : time;
  const minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes > 30 * 1440) {
    const date = new Date(timestamp);
    return <small className="activity" title={date.toLocaleString()}>{date.getFullYear() === new Date().getFullYear()
      ? date.toLocaleDateString(undefined, { month: "short", day: "numeric" }) : date.getFullYear()}</small>;
  }
  return <small className="activity">{minutes < 1 ? "now" : minutes < 60 ? minutes + "m" : minutes < 1440 ? Math.floor(minutes / 60) + "h" : Math.floor(minutes / 1440) + "d"}</small>;
}

export function ConversationLink({ row, open, disabled }: {
  row: ConversationRow; open: (row: ConversationRow) => void; disabled?: boolean;
}) {
  return <button className="home-row" disabled={disabled}
    aria-label={`Open ${row.title} on ${row.device.name}`} onClick={() => open(row)}>
    <span className="min-w-0"><span className="block truncate">{row.title}</span>
      <small className="block truncate">{[row.provider, row.device.name].filter(Boolean).join(" · ")}</small></span>
    <Activity row={row} />
  </button>;
}
