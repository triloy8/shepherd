import { useEffect, useState } from "react";
import { apiFor, explainError } from "../api";
import type { Device } from "../fleet";
import type { ConversationRow } from "../catalog";
import { HostBattery } from "./HostBattery";
import { ChevronRight, Monitor } from "../icons";

export function DeviceDetails({ device, current, rows, open, visit }: {
  device: Device; current: string; rows: ConversationRow[];
  open: (panel: "Host controls" | "Usage & limits") => void;
  visit: (row: ConversationRow) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [agents, setAgents] = useState("");
  useEffect(() => {
    if (!expanded) return;
    const abort = new AbortController();
    setAgents("");
    void apiFor(device.id).providers(abort.signal).then(result => {
      if (!abort.signal.aborted) setAgents(result.providers.map(p => p.displayName).join(" · ") || "No agents");
    }).catch(error => { if (!abort.signal.aborted) setAgents(explainError(error)); });
    return () => abort.abort();
  }, [device.id, expanded]);
  const paths = new Set(rows.map(row => row.handle?.project || row.thread?.cwd).filter(Boolean));
  return <section className="centre-device">
    <button className="centre-event" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <Monitor /><span>{device.name}<small>{device.id || "Hub"}{device.id === current && " · Current device"}</small></span>
      {!device.id && <HostBattery />}<ChevronRight />
    </button>
    {expanded && <div className="centre-detail">
      <p>{agents || "Loading agents…"}</p>
      <div className="flex flex-wrap gap-2 my-3">
        <button className="button-secondary" onClick={() => open("Host controls")}>Host controls</button>
        <button className="button-secondary" onClick={() => open("Usage & limits")}>Usage & limits</button>
      </div>
      <h3 className="centre-eyebrow">Workspaces</h3>
      {[...paths].map(path => <p className="centre-hint" key={path}>{path}</p>)}
      {!paths.size && <p className="centre-hint">No workspace paths in the current list.</p>}
      {rows.filter(row => !row.thread?.archived).map(row => <button key={row.key} className="centre-event" onClick={() => visit(row)}>
        <span className="truncate">{row.title}</span><ChevronRight />
      </button>)}
    </div>}
  </section>;
}
