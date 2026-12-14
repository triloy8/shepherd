import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import type { WebHostStatus } from "../../../shared/protocol/host";
import type { Device } from "../fleet";
import { ApiError, apiFor, explainError } from "../api";
import { Icon } from "./Icon";

type Pending = { instanceId: string; requestId: string };
const readPending = (key: string): Pending | null => {
  try { const value = JSON.parse(sessionStorage.getItem(key) ?? "null"); return typeof value?.instanceId === "string" && typeof value?.requestId === "string" ? value : null; } catch { return null; }
};

type ControlsProps = {
  devices: Device[]; current: string; onRecovered: (id: string) => Promise<void>;
  onOpen?: () => void; onClosed?: () => void;
};

export function HostControls({ devices, current, onRecovered, onOpen, onClosed }: ControlsProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState(current);
  const [sending, setSending] = useState(false);
  const selected = devices.find(d => d.id === target);
  const [lastTarget, setLastTarget] = useState<Device | undefined>(selected);
  useEffect(() => { if (selected) setLastTarget(selected); }, [selected]);
  const name = selected?.name ?? (lastTarget?.id === target ? lastTarget.name : target);
  useEffect(() => { if (open) dialog.current?.showModal(); else dialog.current?.close(); }, [open]);
  return <>
    <button className="sidebar-control" aria-label="Host controls" onClick={() => { onOpen?.(); setOpen(true); }}><Icon name="host" /><span>Host controls</span><Icon name="chevron" className="ml-auto size-3.5" /></button>
    {typeof document !== "undefined" && createPortal(<dialog ref={dialog} className="project-dialog settings-dialog" aria-labelledby="host-title" onCancel={(event) => { if (sending) event.preventDefault(); else setOpen(false); }} onClose={() => { setOpen(false); onClosed?.(); }}>
      <div className="mb-5 flex items-center justify-between"><h2 id="host-title" className="text-lg font-medium">Host controls</h2><button className="icon-button" aria-label="Close host controls" disabled={sending} onClick={() => setOpen(false)}><Icon name="close" /></button></div>
      {(devices.length > 1 || target) && <label className="mb-4 block text-sm">Device
        <select aria-label="Host device" className="mt-2 block w-full rounded-lg border border-line bg-canvas p-3 text-sm text-ink"
          disabled={sending} value={target} onChange={event => setTarget(event.target.value)}>
          {!selected && <option disabled value={target}>{name} (offline)</option>}
          {devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </label>}
      <DeviceControls key={target} id={target} name={name} connected={!!selected} open={open} sending={sending} setSending={setSending} onRecovered={onRecovered} />
    </dialog>, document.body)}
  </>;
}

// A switch discards the previous confirmation and status. A lost response is never replayed.
function DeviceControls({ id, name, connected, open, sending, setSending, onRecovered }: {
  id: string; name: string; connected: boolean; open: boolean; sending: boolean; setSending: (value: boolean) => void;
  onRecovered: ControlsProps["onRecovered"];
}) {
  const [api] = useState(() => apiFor(id));
  const key = "shepherd.host-operation" + (id ? "." + id : "");
  const [status, setStatus] = useState<WebHostStatus | null>(null);
  const [pending, setPending] = useState<Pending | null>(() => readPending(key));
  const [confirmation, setConfirm] = useState<{ action: "restart" | "deploy"; instanceId: string } | null>(null);
  const [branch, setBranch] = useState("");
  const [online, setOnline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => { if (!open) setConfirm(null); }, [open]);
  const lock = useRef(false);
  const recovered = useRef(onRecovered); recovered.current = onRecovered;
  function track(value: Pending | null) {
    setPending(value);
    try { if (value) sessionStorage.setItem(key, JSON.stringify(value)); else sessionStorage.removeItem(key); } catch { /* Storage is optional. */ }
  }

  useEffect(() => {
    if (!open && !pending) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await api.host(abort.signal);
        if (abort.signal.aborted) return;
        setStatus(next); setOnline(true); setError(null);
        if (pending && pending.instanceId !== next.instanceId) {
          track(null); setNotice("Host reconnected. Check the running and checkout commits below to verify the deployment outcome.");
          void recovered.current(id).catch((error) => setError(explainError(error)));
        } else if (pending && next.operation?.id === pending.requestId) {
          setNotice(null);
          if (next.operation.phase === "finished") track(null);
        } else if (pending && next.operation?.id !== pending.requestId) {
          // A lost POST response does not authorize resending an operation.
          setNotice("No matching operation is recorded yet. Check host status before trying again.");
        }
      } catch (error) {
        if (abort.signal.aborted) return;
        setOnline(false);
        if (id && error instanceof ApiError && error.status === 403) {
          setError("Worker controls unavailable. Update this worker, then use “bun run service:install”.");
          return;
        }
        setError(pending ? "Waiting for Shepherd to reconnect. The operation may still be running. It will not be sent again automatically." : explainError(error));
      } finally { if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 2000); }
    }
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [open, pending, revision, api, id]);

  const confirm = confirmation && status?.instanceId === confirmation.instanceId ? confirmation.action : null;
  async function run() {
    if (!connected || !confirm || !status || lock.current || pending || !online) return;
    lock.current = true; setSending(true); setError(null); setNotice(null);
    const requestId = crypto.randomUUID();
    track({ instanceId: status.instanceId, requestId });
    try {
      const operation = await api.hostAction({ requestId, action: confirm, ...(confirm === "deploy" && branch.trim() ? { branch: branch.trim() } : {}) });
      setStatus((current) => current && ({ ...current, operation }));
    } catch (error) { setError(`${explainError(error)} Check host status before retrying; the request may have been accepted.`); }
    finally { setConfirm(null); lock.current = false; setSending(false); setRevision((value) => value + 1); }
  }
  const running = status?.operation && status.operation.phase !== "finished";
  const blocked = !connected || !online || !status?.available || sending || Boolean(pending) || Boolean(running) || status?.checkout?.deploymentInProgress;
  return <>
      <p className="mb-4 text-xs text-muted">{id ? `Actions affect only ${name}. The hub stays online.` : "These actions affect the hub and all its surfaces."} Active turns and pending approvals must finish first.</p>
      {status ? <dl className="settings-facts"><dt>Connection</dt><dd>{online && connected ? "Connected" : "Reconnecting"}</dd><dt>Started</dt><dd>{status.startedAt}</dd><dt>Running commit</dt><dd className="break-all">{status.runningCommit ?? "Unavailable"}</dd><dt>Checkout commit</dt><dd className="break-all">{status.checkout?.deployedCommit ?? "Unavailable"}</dd><dt>Remote refs</dt><dd className="break-all">{status.checkout?.matchingRemoteRefs.join(", ") || "None"}</dd></dl> : !error && <p role="status">Loading host status…</p>}
      {status && !status.available && <p className="notice mt-4">{id ? "Status only. Use “bun run service:install” on this device to enable restart and deploy." : "Lifecycle controls are unavailable on this host."}</p>}
      {status?.operation && <section className="mt-5" aria-label="Host operation"><h3 className="text-sm">{status.operation.action} · {status.operation.phase}</h3><pre role="status" className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs">{status.operation.message}</pre></section>}
      {notice && <p role="status" className="mt-4 text-xs text-muted">{notice}</p>}
      {error && <p role="alert" className="notice mt-4">{error}</p>}
      {confirm ? <section className="mt-5 space-y-3"><p className="text-sm">{confirm === "restart" ? "Restart Shepherd now?" : `Deploy origin/${branch.trim() || "main"}, validate it, and restart Shepherd?`}</p><p className="text-xs text-muted">Target device <strong>{name}</strong> will disconnect briefly. Shepherd will check for reconnection and resume the selected conversation when possible.</p><div className="flex gap-2"><button className="button-secondary" disabled={sending} onClick={() => setConfirm(null)}>Cancel host action</button><button className="button-primary" disabled={blocked} onClick={() => void run()}>Confirm {confirm}</button></div></section> : <section className="mt-5 space-y-3"><button className="button-secondary" disabled={blocked} onClick={() => status && setConfirm({ action: "restart", instanceId: status.instanceId })}>Restart host</button><label className="block text-sm">Deployment branch<input aria-label="Deployment branch" placeholder="main (stable)" value={branch} maxLength={256} disabled={blocked} onChange={(event) => setBranch(event.target.value)} /></label><p className="text-xs text-muted">{id ? "Choose a branch with service support. Blank uses main." : "Leave blank for stable main. A named branch deploys a preview."}</p><button className="button-secondary" disabled={blocked} onClick={() => status && setConfirm({ action: "deploy", instanceId: status.instanceId })}>Deploy host</button></section>}
      {pending && online && !running && !sending && <button className="button-secondary mt-4" onClick={() => { track(null); setNotice("Review the current checkout and operation outcome before requesting another action."); }}>I checked the outcome</button>}
      <button className="button-secondary mt-4" disabled={sending} onClick={() => setRevision((value) => value + 1)}>Refresh host status</button>
  </>;
}
