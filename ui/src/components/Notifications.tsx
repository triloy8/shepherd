import { useState } from "react";
import { ConversationLink, type ConversationRow } from "../catalog";
import { Bell, ChevronRight, Network } from "../icons";
import { NavigationSheet } from "./WorkspaceNavigation";

export function Notifications({ rows, enabled, open, inspect }: {
  rows: ConversationRow[]; enabled: boolean; open: (row: ConversationRow) => void;
  inspect: (device: string, manager: string, worker: string) => void;
}) {
  const [shown, show] = useState(false);
  const [seen, setSeen] = useState("");
  const decisions = rows.flatMap(row => (row.decisions ?? []).map(item => ({ row, item })));
  const updates = rows.filter(row => row.activity !== "offline" && row.activity !== "running" && !row.decisions?.length);
  const signature = JSON.stringify(rows.map(row => [row.key, row.activity, row.decisions, row.thread?.updatedAt]));
  return <>
    <button className="icon-button notification-button" aria-label="Notifications" aria-haspopup="dialog"
      onClick={() => { show(true); setSeen(signature); }}>
      <Bell size={18} />
      {enabled && signature !== seen && decisions.length + updates.length > 0 && <span className="status-dot absolute top-2 right-2" />}
    </button>
    {shown && <NavigationSheet title="Notifications" close={() => show(false)}>
      {decisions.map(({ row, item }) => <button className="centre-event" key={JSON.stringify([row.key, item.threadId])}
        onClick={() => { show(false); inspect(row.device.id, item.manager, item.threadId); }}>
        <Network />{item.name} needs a decision<ChevronRight />
      </button>)}
      {updates.map(row => <ConversationLink key={row.key} row={row} open={item => { show(false); open(item); }} />)}
      {!decisions.length && !updates.length && <p className="centre-hint">No recent notifications.</p>}
    </NavigationSheet>}
  </>;
}
