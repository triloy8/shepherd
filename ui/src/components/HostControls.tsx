import { useEffect, useRef, useState } from "react";
import type { WebHostStatus } from "../../../shared/protocol/host";
import type { Device } from "../fleet";
import { ApiError, apiFor, explainError } from "../api";
import { RefreshCw, RotateCw } from "../icons";
import CloudUpload from "lucide-react/dist/esm/icons/cloud-upload.js";
import { ConversationLink, isActive, type ConversationRow } from "../catalog";

type Pending = { instanceId: string; requestId: string };
const readPending = (key: string): Pending | null => {
  try { const value = JSON.parse(sessionStorage.getItem(key) ?? "null"); return typeof value?.instanceId === "string" && typeof value?.requestId === "string" ? value : null; } catch { return null; }
};

const operationKey = (id: string) => "shepherd.host-operation" + (id ? "." + id : "");
export const pendingHostOperation = (id: string) => readPending(operationKey(id));

export type ControlsProps = {
  devices: Device[]; current: string; onRecovered: (id: string) => Promise<void>;
  onOpen?: () => void; onClosed?: () => void;
};

export function HostControls({ devices, onRecovered, target, setTarget, open, sending, setSending, rows, visit }: Pick<ControlsProps, "devices" | "onRecovered"> & {
  rows: ConversationRow[]; visit: (row: ConversationRow) => void;
  target: string; setTarget: (id: string) => void; open: boolean;
  sending: boolean; setSending: (value: boolean) => void;
}) {
  const selected = devices.find(d => d.id === target);
  const [lastTarget, setLastTarget] = useState<Device | undefined>(selected);
  useEffect(() => { if (selected) setLastTarget(selected); }, [selected]);
  const name = selected?.name ?? (lastTarget?.id === target ? lastTarget.name : target);
  return <div hidden={!open} className="centre-host">
      <label className="centre-device-select">Host device
        <select aria-label="Host device" className="mt-2 block w-full rounded-lg border border-line bg-canvas p-3 text-sm text-ink"
          disabled={sending} value={target} onChange={event => setTarget(event.target.value)}>
          {!selected && <option disabled value={target}>{name} (offline)</option>}
          {devices.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </label>
      <DeviceControls key={target} id={target} name={name} connected={!!selected} open={open} sending={sending} setSending={setSending} onRecovered={onRecovered} />
      {open && <HostBlockers disabled={sending} rows={rows.filter(row => row.device.id === target && isActive(row) && !row.thread?.archived)} visit={visit} />}
  </div>;
}

function HostBlockers({ rows, visit, disabled }: { disabled: boolean; rows: ConversationRow[]; visit: (row: ConversationRow) => void }) {
  if (!rows.length) return null;
  return <section className="centre-blockers">
    <p>Restart waits for active work and pending requests to finish.</p>
    {rows.map(row => <ConversationLink key={row.key} row={row} open={visit} disabled={disabled} />)}
  </section>;
}

// A switch discards the previous confirmation and status. A lost response is never replayed.
function DeviceControls({ id, name, connected, open, sending, setSending, onRecovered }: {
  id: string; name: string; connected: boolean; open: boolean; sending: boolean; setSending: (value: boolean) => void;
  onRecovered: ControlsProps["onRecovered"];
}) {
  const [api] = useState(() => apiFor(id));
  const key = operationKey(id);
  const [status, setStatus] = useState<WebHostStatus | null>(null);
  const [pending, setPending] = useState<Pending | null>(() => readPending(key));
  const [confirmation, setConfirm] = useState<{ action: "restart" | "deploy" | "rollback"; instanceId: string; checkout?: string; commit?: string } | null>(null);
  const [branch, setBranch] = useState("");
  const [checked, setChecked] = useState<Date>();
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
        setStatus(next); setChecked(new Date()); setOnline(true); setError(null);
        if (pending && pending.instanceId !== next.instanceId) {
          track(null); setNotice("Host reconnected. Check the running and checkout commits to verify the deployment outcome.");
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
          setError("Worker controls unavailable. Update this worker, then use “bun run service:run”.");
          return;
        }
        setError(pending ? "Waiting for Shepherd to reconnect. The operation may still be running. It will not be sent again automatically." : explainError(error));
      } finally { if (!abort.signal.aborted) timer = setTimeout(() => void poll(), 2000); }
    }
    void poll();
    return () => { abort.abort(); clearTimeout(timer); };
  }, [open, pending, revision, api, id]);

  const checkout = status?.checkout?.deployedCommit;
  const commit = status?.checkout?.rollbackCommit;
  const confirm = confirmation && status?.instanceId === confirmation.instanceId &&
    confirmation.checkout === checkout && confirmation.commit === commit ? confirmation.action : null;
  const branchName = branch.trim() || "main";
  const valid = !branchName.startsWith("-") && !branchName.includes("..") && !branchName.includes("@{")
    && !/[\s\x00-\x1f\x7f~^:?*\[\\]/.test(branchName)
    && branchName.split("/").every(part => part && !part.startsWith(".") && !part.endsWith(".lock")) && !branchName.endsWith(".");
  function ask(action: "restart" | "deploy" | "rollback") {
    if (status) setConfirm({ action, instanceId: status.instanceId, checkout, commit });
  }
  async function run() {
    if (blocked || !confirm || !status || lock.current || (confirm === "deploy" && !valid)) return;
    if (confirm === "rollback" && (!checkout || !commit)) return;
    lock.current = true; setSending(true); setError(null); setNotice(null);
    const requestId = crypto.randomUUID();
    track({ instanceId: status.instanceId, requestId });
    try {
      const operation = await api.hostAction(confirm === "rollback"
        ? { requestId, action: confirm, checkout: checkout!, commit: commit! }
        : { requestId, action: confirm, ...(confirm === "deploy" && branch.trim() ? { branch: branch.trim() } : {}) });
      setStatus((current) => current && ({ ...current, operation }));
    } catch (error) { setError(`${explainError(error)} Check host status before retrying; the request may have been accepted.`); }
    finally { setConfirm(null); lock.current = false; setSending(false); setRevision((value) => value + 1); }
  }
  const running = status?.operation && status.operation.phase !== "finished";
  const blocked = !connected || !online || !status?.available || sending || Boolean(pending) || Boolean(running) || status?.checkout?.deploymentInProgress;
  return <>
      {status ? <>
        <div className="centre-line"><strong className={online && connected ? "centre-good" : ""}>{online && connected ? "Connected" : "Reconnecting"}</strong>
          <small>{name} · {id ? "Worker" : "Hub"}</small></div>
        <dl>
          <div><dt>Started</dt><dd>{Number.isNaN(Date.parse(status.startedAt)) ? status.startedAt : new Date(status.startedAt).toLocaleString()}</dd></div>
          <div><dt>Running</dt><dd>{status.runningCommit ?? "Unavailable"}</dd></div>
          <div><dt>Checkout</dt><dd>{checkout ?? "Unavailable"}</dd></div>
          <div><dt>Matching ref</dt><dd>{status.checkout?.matchingRemoteRefs.join(", ") || "None"}</dd></div>
          {commit && <div><dt>Previous</dt><dd>{commit}</dd></div>}
        </dl>
      </> : !error && <p role="status">Loading host status…</p>}
      <div className="centre-line"><small>{checked && `Checked ${checked.toLocaleTimeString()}`}</small>
        <button aria-label="Refresh host status" disabled={sending} onClick={() => setRevision(value => value + 1)}><RefreshCw />Refresh status</button>
      </div>
      <h3>Deployment</h3>
      <label>Deployment branch<input aria-label="Deployment branch" placeholder="main" value={branch} maxLength={256}
        disabled={blocked} onChange={event => { setBranch(event.target.value); setConfirm(null); }} /></label>
      <small>{!valid ? "Enter a valid branch name." : id ? "Leave blank for main. Choose a branch with service support. Only this worker restarts." : "Leave blank for main. Deploying restarts the hub and all its surfaces."}</small>
      {status && !status.available && <p className="notice mt-4">{id ? "Status only. Use “bun run service:run” on this device to enable restart and deploy." : "Lifecycle controls are unavailable on this host."}</p>}
      {status?.operation && <section className="mt-5" aria-label="Host operation"><h3 className="text-sm">{status.operation.action} · {status.operation.phase}</h3><pre role="status" className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words text-xs">{status.operation.message}</pre></section>}
      {notice && <p role="status" className="mt-4 text-xs text-muted">{notice}</p>}
      {error && <p role="alert" className="notice mt-4">{error}</p>}
      {confirm ? <section>
        <p>{confirm === "restart" ? "Restart Shepherd now?" : confirm === "rollback" ? `Roll back to ${commit}, validate it, and restart Shepherd?` : `Deploy origin/${branchName}, validate it, and restart Shepherd?`}</p>
        <p className="centre-hint">Target device <strong>{name}</strong> will disconnect briefly after running work and approvals finish. Shepherd will check for reconnection and resume the selected conversation when possible.</p>
        <div className="centre-choices">
          <button className="button-primary" disabled={blocked} onClick={() => void run()}>Confirm {confirm}</button>
          <button aria-label="Cancel host action" disabled={sending} onClick={() => setConfirm(null)}>Cancel</button>
        </div>
      </section> : <div className="centre-choices">
        <button aria-label="Restart host" disabled={blocked} onClick={() => ask("restart")}><RotateCw />Restart</button>
        <button aria-label="Deploy host" disabled={blocked || !valid} onClick={() => ask("deploy")}><CloudUpload />Deploy</button>
        {commit && <button disabled={blocked} onClick={() => ask("rollback")}>Rollback</button>}
      </div>}
      {pending && online && !running && !sending && <button className="button-secondary mt-4" onClick={() => { track(null); setNotice("Review the current checkout and operation outcome before requesting another action."); }}>I checked the outcome</button>}
  </>;
}
