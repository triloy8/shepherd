import type { ConversationActivity, DetachedConversation, ListedConversation } from "../../shared/protocol/web";
import type { StoredThreadSummary } from "../../shared/protocol/requests";
import { threadKey } from "./device";
import { rowsFor, type Catalog, type Device } from "./fleet";

export type ConversationRow = Omit<ConversationActivity, "activity"> & {
  key: string;
  device: Device;
  title: string;
  provider?: string;
  thread?: StoredThreadSummary;
  handle?: ListedConversation;
  detached?: DetachedConversation;
  previewId?: string;
  activity?: ConversationActivity["activity"] | "offline";
};

export const priorities = ["review", "waiting", "failed", "running", "background", "offline", "idle"] as const;
export type Filter = typeof priorities[number] | "all" | "archived";
export const isActive = (row: ConversationRow) => !!row.activity && row.activity !== "failed" && row.activity !== "offline";
export function activityDetail(row: ConversationRow) {
  return [row.workers && row.workers + (row.workers === 1 ? " worker" : " workers"),
    row.approvals && row.approvals + (row.approvals === 1 ? " approval" : " approvals")].filter(Boolean).join(" · ");
}

export function conversationRows(pages: Catalog[], archived: boolean): ConversationRow[] {
  const stored = rowsFor(pages);
  const known = new Set(stored.map(item => item.key));
  const detached = new Map<string, DetachedConversation>();
  const previews = new Map<string, string>();
  const offline = new Set(pages.filter(p => p.offline).map(p => p.device.id));
  const live: ConversationRow[] = [];
  for (const page of pages) {
    const { device } = page;
    if (archived) {
      for (const preview of page.previews ?? []) previews.set(threadKey(device.id, preview.threadId), preview.id);
      continue;
    }
    for (const item of [...page.handles, ...page.detached ?? []]) {
      const key = threadKey(device.id, item.threadId);
      if (!("id" in item)) {
        // Idle rosters enrich their stored manager row, even on a later page.
        // Only actual activity warrants a separate row before history loads.
        detached.set(key, item);
        if (!item.activity) continue;
      }
      if (known.has(key)) continue;
      known.add(key);
      live.push({ key, device, handle: "id" in item ? item as ListedConversation : undefined,
        title: item.name || "Untitled conversation", provider: item.provider });
    }
  }
  const history = stored.map(row => ({ ...row, provider: row.thread.provider,
    title: row.thread.name || row.thread.preview?.trim().slice(0, 70) || "Untitled conversation" }));
  return [...live, ...history].map(row => {
    const detail = row.handle ?? detached.get(row.key);
    if (offline.has(row.device.id)) return { ...row, activity: "offline" };
    return { ...row, previewId: previews.get(row.key), detached: detached.get(row.key),
      activity: detail?.activity, workers: detail?.workers, approvals: detail?.approvals, decisions: detail?.decisions };
  });
}

export function matchesRow(row: ConversationRow, query: string) {
  const term = query.trim().toLowerCase();
  return !term || [row.title, row.device.name, row.provider, row.thread?.preview, row.handle?.project, row.detached?.project, row.thread?.cwd]
    .some(field => field?.toLowerCase().includes(term));
}

export function Activity({ row }: { row: ConversationRow }) {
  if (row.activity) return <small className={`activity ${row.activity}`}>{row.activity[0]!.toUpperCase() + row.activity.slice(1)}</small>;
  const time = row.thread?.updatedAt || row.thread?.createdAt;
  if (!time) return null;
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
  const detail = activityDetail(row);
  return <button className="home-row" disabled={disabled}
    aria-label={`Open ${row.title} on ${row.device.name}`} aria-description={[row.activity, detail].filter(Boolean).join(" · ")} onClick={() => open(row)}>
    <span className="min-w-0"><span className="block truncate">{row.title}</span>
      <small className="block">{[row.provider, row.device.name, row.detached && "Detached"].filter(Boolean).join(" · ")}</small></span>
    <span className="row-state"><Activity row={row} />{detail && <small>{detail}</small>}</span>
  </button>;
}
