import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Activity, ChartNoAxesColumn, ChevronLeft, ChevronRight, Monitor, Palette, Server, X } from "../icons";
import { HostControls, type ControlsProps } from "./HostControls";
import { HostBattery } from "./HostBattery";
import { UsageLimits } from "./UsageLimits";
import "../Centre.css";

const sections = [
  ["Essentials", [["Devices", Monitor], ["Host controls", Server], ["Usage & limits", ChartNoAxesColumn]]],
  ["Preferences", [["Display", Palette]]],
  ["System", [["Diagnostics", Activity]]],
] as const;
type Panel = "Control Centre" | (typeof sections)[number][1][number][0];

const displayKey = "shepherd.display";
function readDisplay() {
  let prefs;
  try { prefs = JSON.parse(localStorage.getItem(displayKey) ?? "{}"); } catch { /* Optional storage. */ }
  return { contrast: prefs?.contrast === true, large: prefs?.large === true, motion: prefs?.motion !== false };
}

export function ControlCentre({ devices, current, onRecovered, onOpen, onClosed, defaultProvider }: ControlsProps & { defaultProvider?: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const gripStart = useRef(0);
  const [panel, show] = useState<Panel | null>(null);
  const [back, setBack] = useState<Panel | null>(null);
  const [target, setTarget] = useState(current);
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

  function open(next: Panel) {
    if (!panel) onOpen?.();
    setBack(panel);
    show(next);
  }
  function close() {
    if (!sending) dialog.current?.close();
  }

  return <>
    <div className="centre-launch">
      <button aria-haspopup="dialog" onClick={() => open("Control Centre")}>
        <strong aria-hidden="true">S</strong>Control Centre
      </button>
      <button aria-haspopup="dialog" title="Usage & limits" aria-label="Usage & limits" onClick={() => open("Usage & limits")}><ChartNoAxesColumn /></button>
      <button aria-haspopup="dialog" title="Host controls" aria-label="Host controls" onClick={() => open("Host controls")}><Server /></button>
    </div>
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
          {panel === "Devices" && <>
            <p className="centre-hint">Choose a device to see its host controls.</p>
            {devices.map(device => <button className="centre-event" key={device.id} onClick={() => { setTarget(device.id); open("Host controls"); }}>
              <Monitor /><span>{device.name}<small>{device.id || "Hub"}{device.id === current && " · Current device"}</small></span>
              {!device.id && <HostBattery />}<ChevronRight />
            </button>)}
          </>}
          {panel === "Display" && <>
            <label>Theme<select value={display.contrast ? "Contrast" : "Tomorrow"}
              onChange={event => setDisplay({ ...display, contrast: event.target.value === "Contrast" })}>
              <option>Tomorrow</option><option>Contrast</option>
            </select></label>
            {(["motion", "large"] as const).map(key => <label className="centre-toggle" key={key}>
              {key === "motion" ? "Motion" : "Larger text"}
              <input type="checkbox" checked={display[key]} onChange={event => setDisplay({ ...display, [key]: event.target.checked })} />
            </label>)}
          </>}
          {panel === "Diagnostics" && <dl className="settings-facts">
            <dt>Device</dt><dd>{devices.find(device => device.id === current)?.name ?? current}</dd>
            <dt>Browser network</dt><dd>{navigator.onLine ? "Online" : "Offline"}</dd>
            <dt>Viewport</dt><dd>{window.innerWidth} × {window.innerHeight}</dd>
          </dl>}
          <HostControls devices={devices} target={target} setTarget={setTarget} onRecovered={onRecovered}
            open={panel === "Host controls"} sending={sending} setSending={setSending} />
          <UsageLimits defaultProvider={defaultProvider} open={panel === "Usage & limits"} setSending={setSending} />
        </div>
      </dialog>, document.body)}
  </>;
}
