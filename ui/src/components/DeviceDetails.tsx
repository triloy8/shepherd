import { useEffect, useState } from "react";
import type { WebHostStatus } from "../../../shared/protocol/host";
import { apiFor, explainError } from "../api";
import { whileAvailable, type Device } from "../fleet";
import { ConversationLink, type ConversationRow } from "../catalog";
import { HostBattery } from "./HostBattery";
import Smartphone from "lucide-react/dist/esm/icons/smartphone.js";
import Tablet from "lucide-react/dist/esm/icons/tablet.js";
import { Laptop, Activity, ArrowUpRight, ChevronDown, Cpu, Monitor, Server } from "../icons";

export function DeviceDetails({ device, current, rows, open, visit, connection, expanded, toggle, start, retry }: {
  device: Device; current: string; rows: ConversationRow[];
  retry?: () => void;
  connection: "Offline" | "Unknown" | "Online";
  expanded: boolean; toggle: () => void; start: () => void;
  open: (panel: "Host controls" | "Usage & limits") => void;
  visit: (row: ConversationRow) => void;
}) {
  const [revisionKey, reload] = useState(0);
  const [unreachable, setUnreachable] = useState(false);
  const [agents, setAgents] = useState("");
  const [status, setStatus] = useState<WebHostStatus | null>(null);
  useEffect(() => {
    if (!expanded || connection === "Offline") return;
    const client = apiFor(device.id);
    return whileAvailable(() => {
      const abort = new AbortController();
      const signal = abort.signal;
      void client.providers(signal).then(result => {
        if (!signal.aborted) setAgents(result.providers.map(p => p.displayName).join(" · ") || "No agents");
      }).catch(error => { if (!signal.aborted) setAgents(explainError(error)); });
      let timer: ReturnType<typeof setTimeout>;
      async function refresh() {
        const next = await client.deviceStatus(signal).catch(() => null);
        if (signal.aborted) return;
        setStatus(next); setUnreachable(!next);
        timer = setTimeout(refresh, 30_000);
      }
      void refresh();
      return () => { abort.abort(); clearTimeout(timer); };
    });
  }, [device.id, expanded, connection, revisionKey]);

  const paths = new Set(rows.map(row => row.handle?.project || row.thread?.cwd).filter(Boolean));
  const metrics = status?.metrics;
  const revision = status?.runningCommit?.slice(0, 7);
  const branch = status?.checkout?.matchingRemoteRefs[0]?.replace(/^origin\//, "");
  const updating = status?.checkout?.deploymentInProgress || (status?.operation && status.operation.phase !== "finished");
  const hardware = [device.name, device.id, metrics?.os].join(" ");
  const Icon = /tablet|ipad/i.test(hardware) ? Tablet : /phone|android|pixel/i.test(hardware) ? Smartphone
    : /laptop|notebook|macbook/i.test(hardware) ? Laptop : device.id ? Monitor : Server;
  const state = unreachable && connection === "Online" ? "Unknown" : connection;
  return <section className="centre-device">
    <button className="device-row" aria-expanded={expanded} onClick={toggle}>
      <span className="device-tile"><Icon /></span>
      <span className="device-description"><strong>{device.name}</strong>
        <small>{[metrics?.os, device.id || "Hub", device.id === current && "Current device"].filter(Boolean).join(" · ")}</small>
      </span>
      <span className="device-status" data-connection={state}><i />
        {state === "Online" && updating ? "Updating" : state}
      </span>
      <ChevronDown />
    </button>
    {expanded && state !== "Online" && <div className="centre-line">
      <small>Reconnect to refresh this device.</small>
      <button onClick={() => { retry?.(); reload(n => n + 1); }}>Reconnect</button>
    </div>}
    {expanded && connection !== "Offline" && <div className="centre-detail">
      <div className="centre-eyebrow">{["Shepherd", revision, branch].filter(Boolean).join(" · ")}</div>
      <div className="device-stats">
        {metrics?.cpu != null && <span><Cpu />CPU {metrics.cpu}%</span>}
        {metrics?.ram != null && <span><Activity />RAM {metrics.ram}%</span>}
        {!device.id && <HostBattery />}
      </div>
      <p>{agents || "Loading agents…"}</p>
      <div className="device-choices">
        <button onClick={() => open("Host controls")}>Host controls</button>
        <button onClick={() => open("Usage & limits")}>Usage & limits</button>
      </div>
      <h3>Workspaces</h3>
      {[...paths].map(path => <small key={path}>{path}</small>)}
      {!paths.size && <p className="centre-hint">No workspace paths in the current list.</p>}
      {rows.filter(row => !row.thread?.archived).map(row =>
        <ConversationLink key={row.key} row={row} open={visit} />)}
      <button className="device-start" onClick={start}>Start on {device.name}<ArrowUpRight /></button>
    </div>}
  </section>;
}
