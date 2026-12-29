import { useRef, useState } from "react";
import { Activity, type ConversationRow } from "../catalog";
import { Bell, X } from "../icons";

export function Notifications({ rows, enabled, open }: {
  rows: ConversationRow[]; enabled: boolean; open: (row: ConversationRow) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [seen, setSeen] = useState("");
  const pending = rows.filter(row => row.activity === "review" || row.activity === "waiting");
  const recent = rows.filter(row => !row.activity && row.thread?.updatedAt).slice(0, 5);
  const signature = JSON.stringify([...pending, ...recent].map(row => [row.key, row.activity, row.thread?.updatedAt]));
  function entry(row: ConversationRow) {
    return <button className="centre-event" key={row.key} onClick={() => { dialog.current?.close(); open(row); }}>
      <span className="min-w-0 flex-1 truncate">{row.title}<small>{row.device.name}</small></span><Activity row={row} />
    </button>;
  }
  return <>
    <button className="icon-button relative" aria-label="Notifications" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      <Bell size={18} />
      {enabled && signature !== seen && pending.length + recent.length > 0 && <span className="status-dot absolute top-2 right-2" />}
    </button>
    <dialog ref={dialog} className="centre-sheet" aria-labelledby="notifications-title" onClose={() => setSeen(signature)}>
      <div className="centre-body">
        <div className="centre-title"><h2 id="notifications-title">Notifications</h2>
          <button aria-label="Close notifications" onClick={() => dialog.current?.close()}><X /></button>
        </div>
        {!!pending.length && <><h3 className="centre-eyebrow">Needs attention</h3>{pending.map(entry)}</>}
        {!!recent.length && <><h3 className="centre-eyebrow">Recently updated</h3>{recent.map(entry)}</>}
        {!pending.length && !recent.length && <p className="centre-hint">No recent notifications.</p>}
      </div>
    </dialog>
  </>;
}
