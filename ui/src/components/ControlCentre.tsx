import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, ChartNoAxesColumn, ChevronLeft, ChevronRight, MessageSquarePlus, Monitor, Palette, Server, SlidersHorizontal, X } from "../icons";
import { HostControls, type ControlsProps } from "./HostControls";
import { DeviceDetails } from "./DeviceDetails";
import { NewConversationDefaults } from "./NewConversationDefaults";
import { initialDefaults, type Defaults } from "../preferences";
import type { ConversationRow } from "../catalog";
import { ApiContext, apiFor } from "../api";
import { UsageLimits } from "./UsageLimits";
import "../Centre.css";

const sections = [
  ["Essentials", [["Devices", Monitor], ["Host controls", Server], ["Usage & limits", ChartNoAxesColumn]]],
  ["Preferences", [["New conversations", MessageSquarePlus], ["Display & alerts", Palette]]],
  ["System", [["Diagnostics", Activity]]],
] as const;
type Panel = "Control Centre" | (typeof sections)[number][1][number][0];

const displayKey = "shepherd.display";
function readDisplay() {
  let prefs;
  try { prefs = JSON.parse(localStorage.getItem(displayKey) ?? "{}"); } catch { /* Optional storage. */ }
  return { contrast: prefs?.contrast === true, large: prefs?.large === true, motion: prefs?.motion !== false };
}

export function ControlCentre({ devices, current, onRecovered, onOpen, onClosed, defaultProvider,
  rows, rosterError, start, visit, defaults, save, notify, setNotify, request, retry }: ControlsProps & {
  request?: { panel: "Usage & limits" | "Devices"; device: string; provider?: string };
  retry?: () => void;
  rosterError: string; start: (id: string) => void;
  defaultProvider?: string; rows: ConversationRow[]; visit: (row: ConversationRow) => void;
  defaults: Defaults; save: (defaults: Defaults) => void; notify: boolean; setNotify: (enabled: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const gripStart = useRef(0);
  const [panel, show] = useState<Panel | null>(null);
  const [back, setBack] = useState<Panel | null>(null);
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  const [expanded, expand] = useState<string | null>(null);
  const [target, setTarget] = useState(current);
  const [usageDevice, setUsageDevice] = useState(current);
  const [usageProvider, setUsageProvider] = useState(defaultProvider);
  const usageHost = devices.find(device => device.id === usageDevice);
  const missing = expanded !== null && !devices.some(device => device.id === expanded);
  const usageApi = useMemo(() => apiFor(usageDevice), [usageDevice]);
  const [sending, setSending] = useState(false);
  const [display, setDisplay] = useState(readDisplay);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("shepherd-contrast", display.contrast);
    root.classList.toggle("shepherd-large", display.large);
    root.classList.toggle("shepherd-still", !display.motion);
    try { localStorage.setItem(displayKey, JSON.stringify(display)); } catch { /* Use in-memory preferences. */ }
  }, [display]);

  useEffect(() => {
    if (!panel) return;
    dialog.current?.showModal();
    title.current?.focus();
    if (dialog.current) dialog.current.scrollTop = 0;
  }, [panel]);

  useEffect(() => {
    if (!request || sending) return;
    onOpen?.();
    setBack(null);
    if (request.panel === "Devices") expand(request.device);
    else {
      setUsageDevice(request.device);
      setUsageProvider(request.provider);
    }
    show(request.panel);
  }, [request]);

  function open(next: Panel) {
    if (!panel) onOpen?.();
    if (next === "Devices") expand(null);
    if (next === "Usage & limits" && panel !== "Devices") {
      setUsageDevice(current);
      setUsageProvider(defaultProvider);
    }
    setBack(panel);
    show(next);
  }
  function close() {
    if (!sending) dialog.current?.close();
  }

  return <>
    <button className="centre-launch" aria-haspopup="dialog" aria-label="User · Control Centre"
      title="Control Centre" onClick={() => open("Control Centre")}>
      <strong aria-hidden="true">U</strong>User<SlidersHorizontal />
    </button>
    {typeof document !== "undefined" && createPortal(
      <dialog ref={dialog} className="centre-sheet" aria-labelledby="centre-title"
        onCancel={event => { if (sending) event.preventDefault(); }}
        onClose={() => { show(null); onClosed?.(); }}
        onClick={event => { if (event.target === event.currentTarget) close(); }}>
        <div className="centre-body">
          <div className="centre-grip" aria-hidden="true"
            onTouchStart={event => { gripStart.current = event.touches[0].clientY; }}
            onTouchEnd={event => { if (event.changedTouches[0].clientY - gripStart.current > 55) close(); }} />
          <div className="centre-title">
            {back && <button aria-label={`Back to ${back}`} disabled={sending} onClick={() => {
              show(back);
              setBack(back === "Devices" ? "Control Centre" : null);
            }}><ChevronLeft /></button>}
            <h2 tabIndex={-1} ref={title} id="centre-title">{panel}</h2>
            <button aria-label={`Close ${panel?.toLowerCase()}`} disabled={sending} onClick={close}><X /></button>
          </div>
          {panel === "Control Centre" && sections.map(([title, rows]) => <section key={title}>
            <h3 className="centre-eyebrow">{title}</h3>
            {rows.map(([name, Icon]) => <button key={name} className="centre-event" onClick={() => open(name)}>
              <Icon />{name}<ChevronRight />
            </button>)}
          </section>)}
          {panel === "Control Centre" && <p className="centre-hint centre-note">Preferences are saved in this browser.</p>}
          {panel === "Devices" && <>
            <h3 className="centre-eyebrow">Connected devices · {!online ? 0 : rosterError ? "—" : devices.length}</h3>
            {rosterError && <p className="notice" role="alert">{rosterError}</p>}
            {missing && <p role="status">{rows.find(row => row.device.id === expanded)?.device.name || expanded} is offline.</p>}
            {retry && (missing || (expanded === null && (rosterError || !online))) && <button className="button-secondary" onClick={retry}>Reconnect</button>}
            {devices.map(device => <DeviceDetails retry={retry} key={device.id} device={device} current={current}
              connection={!online ? "Offline" : rosterError ? "Unknown" : "Online"}
              expanded={expanded === device.id} toggle={() => expand(expanded === device.id ? null : device.id)}
              start={() => { close(); start(device.id); }}
              rows={rows.filter(row => row.device.id === device.id)}
              visit={row => { close(); visit(row); }}
              open={next => {
                if (next === "Host controls") setTarget(device.id);
                else { setUsageDevice(device.id); setUsageProvider(device.id === current ? defaultProvider : undefined); }
                open(next);
              }} />)}
          </>}
          {panel === "New conversations" && <NewConversationDefaults devices={devices} current={current}
            defaults={defaults} save={save} rows={rows} done={close} />}
          {panel === "Display & alerts" && <>
            <label>Theme<select value={display.contrast ? "Contrast" : "Tomorrow"}
              onChange={event => setDisplay({ ...display, contrast: event.target.value === "Contrast" })}>
              <option>Tomorrow</option><option>Contrast</option>
            </select></label>
            <label className="centre-toggle">Activity notifications
              <input type="checkbox" checked={notify} onChange={event => setNotify(event.target.checked)} />
            </label>
            <p className="centre-hint">Show an unread dot on the Home notifications bell.</p>
            {(["motion", "large"] as const).map(key => <label className="centre-toggle" key={key}>
              {key === "motion" ? "Motion" : "Larger text"}
              <input type="checkbox" checked={display[key]} onChange={event => setDisplay({ ...display, [key]: event.target.checked })} />
            </label>)}
          </>}
          {panel === "Diagnostics" && <><dl className="settings-facts">
            <dt>Device</dt><dd>{devices.find(device => device.id === current)?.name ?? current}</dd>
            <dt>Browser network</dt><dd>{navigator.onLine ? "Online" : "Offline"}</dd>
            <dt>Viewport</dt><dd>{window.innerWidth} × {window.innerHeight}</dd>
            <dt>Devices</dt><dd>{devices.length}</dd>
            <dt>Loaded chats</dt><dd>{rows.length}</dd>
          </dl>
          <p className="centre-hint my-4">Reset conversation defaults, display and notification preferences in this browser. Chats and drafts stay intact.</p>
          <button className="button-secondary" onClick={() => {
            save(initialDefaults); setDisplay({ contrast: false, large: false, motion: true }); setNotify(true); close();
          }}>Reset preferences</button></>}
          <HostControls rows={rows} visit={row => { close(); visit(row); }} devices={devices} target={target} setTarget={setTarget} onRecovered={onRecovered}
            open={panel === "Host controls"} sending={sending} setSending={setSending} />
          {panel === "Usage & limits" && <label className="centre-device-select">Usage device
            <select disabled={sending} value={usageDevice} onChange={event => { setUsageDevice(event.target.value); setUsageProvider(event.target.value === current ? defaultProvider : undefined); }}>
              {!devices.some(d => d.id === usageDevice) && <option value={usageDevice} disabled>{usageDevice} (offline)</option>}
              {devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </label>}
          {panel === "Usage & limits" && (!online || !usageHost) && <p role="status">
            {usageHost?.name || usageDevice || "Hub"} is offline. {retry && <button className="button-secondary" onClick={retry}>Reconnect</button>}
          </p>}
          <ApiContext.Provider value={usageApi}>
            <UsageLimits key={usageDevice} host={usageHost?.name ?? usageDevice} defaultProvider={usageProvider}
              open={panel === "Usage & limits" && (sending || (online && !!usageHost))} setSending={setSending} />
          </ApiContext.Provider>
        </div>
      </dialog>, document.body)}
  </>;
}
