import { useEffect, useRef, useState } from "react";
import AlarmClock from "lucide-react/dist/esm/icons/alarm-clock.js";
import type { AlarmReceipt } from "../../../shared/protocol/conversation_alarms";
import type { SwarmGroup } from "../../../shared/protocol/swarm";
import { RefreshCw } from "../icons";
import { explainError, useApi } from "../api";
import { useSwarmApi } from "../swarm/api";
import "./ScheduledWakes.css";

type Props = { id: string; worker?: { group: SwarmGroup; threadId: string } };
const labels = {
  pending: "Scheduled", dispatching: "Dispatch unconfirmed", fired: "Turn submitted",
  cancelled: "Cancelled", review: "Needs review",
};

function LocalTime({ iso }: { iso: string }) {
  const date = new Date(iso);
  return <time dateTime={iso} title={iso}>{date.toLocaleString(undefined, {
    day: "numeric", month: "short", year: date.getFullYear() === new Date().getFullYear() ? undefined : "numeric",
    hour: "2-digit", minute: "2-digit", second: date.getSeconds() ? "2-digit" : undefined, timeZoneName: "short",
  })}</time>;
}

function Wake({ row, children }: { row: AlarmReceipt; children?: React.ReactNode }) {
  const pending = row.status === "pending";
  const delayed = pending && row.nextCheck !== row.dueAt;
  return <article className="wake" data-status={row.status}>
    <div className="wake-line">
      <strong>{delayed ? "Waiting" : labels[row.status]}</strong>
      <span>{delayed ? "Next check " : pending ? "Due " : "Set for "}<LocalTime iso={row.nextCheck ?? row.dueAt} /></span>
    </div>
    {row.note && (row.note.length > 180 || row.note.split("\n").length > 4
      ? <details className="wake-long"><summary>Reminder</summary><p className="wake-note" dir="auto">{row.note}</p></details>
      : <p className="wake-note" dir="auto">{row.note}</p>)}
    {row.reason && <p>{row.reason}</p>}
    {row.minRemainingPercent !== null && <p>Minimum {row.minRemainingPercent}% remaining per window
      {row.quotaDeferrals > 0 && <> · {row.quotaDeferrals} {row.quotaDeferrals === 1 ? "delay" : "delays"}</>}</p>}
    <div className="wake-actions">
      <details>
        <summary>Receipt</summary>
        <dl>
          <dt>Original time</dt><dd><LocalTime iso={row.dueAt} /></dd>
          <dt>Request</dt><dd><bdi>{row.requestId}</bdi></dd>
          <dt>Alarm ID</dt><dd>{row.id}</dd>
          {row.turnId && <><dt>Turn ID</dt><dd>{row.turnId}</dd></>}
        </dl>
      </details>
      {children}
    </div>
  </article>;
}

export function ScheduledWakes(props: Props) {
  const client = useApi();
  return <WakeList key={JSON.stringify([client.deviceId, props.id])} {...props} />;
}

function WakeList({ id, worker }: Props) {
  const client = useApi();
  const swarm = useSwarmApi();
  const path = "/conversations/" + encodeURIComponent(id) + "/schedules";
  const [rows, setRows] = useState<AlarmReceipt[]>();
  const [error, fail] = useState("");
  const [notice, report] = useState("");
  const [confirm, choose] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const lock = useRef(false);

  useEffect(() => {
    if (busy) return;
    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout>;
    async function read() {
      clearTimeout(timer);
      controller?.abort();
      if (document.hidden) return;
      const request = new AbortController();
      controller = request;
      try {
        const data = await client.request<AlarmReceipt[]>(path, "GET", undefined, request.signal);
        if (request.signal.aborted || lock.current) return;
        setRows(data);
        fail("");
        choose(previous => data.some(row => row.id === previous && row.status === "pending") ? previous : undefined);
      } catch (e) {
        if (request.signal.aborted || lock.current) return;
        setRows(undefined);
        choose(undefined);
        fail(explainError(e));
      } finally {
        if (!request.signal.aborted) timer = setTimeout(read, 30_000);
      }
    }
    void read();
    document.addEventListener("visibilitychange", read);
    return () => {
      controller?.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [client, path, revision, busy]);

  async function cancel(alarmId: string) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    report("");
    try {
      const result = worker
        ? await swarm.cancelWake(worker.group, worker.threadId, alarmId)
        : await client.request<AlarmReceipt>(path + "/cancel", "POST", { id: alarmId });
      setRows(current => current?.map(row => row.id === alarmId ? result : row));
      report(result.status === "cancelled" ? "Scheduled wake cancelled." :
        "Wake could not be cancelled. " + labels[result.status] + ". Check the conversation history.");
    } catch {
      report("Cancellation unconfirmed. Check the latest status before retrying.");
    } finally {
      choose(undefined);
      lock.current = false;
      setBusy(false);
      refresh(n => n + 1);
      requestAnimationFrame(() => refreshButton.current?.focus({ preventScroll: true }));
    }
  }

  const pending = (rows ?? []).filter(row => row.status === "pending").sort((a, b) => a.nextCheck!.localeCompare(b.nextCheck!));
  const uncertain = rows?.filter(row => row.status === "dispatching" || row.status === "review") ?? [];
  const history = rows?.filter(row => row.status === "cancelled" || row.status === "fired") ?? [];
  return <section className="scheduled-wakes" aria-label="Scheduled wakes">
    <div className="wake-header">
      <AlarmClock size={17} aria-hidden="true" />
      <h3>Scheduled wakes</h3>
      {rows && <span>{pending.length ? pending.length + " pending" : "None pending"}</span>}
      <button ref={refreshButton} type="button" className="icon-button" disabled={busy} aria-label="Refresh scheduled wakes"
        onClick={() => { refresh(n => n + 1); report(""); }}><RefreshCw size={15} /></button>
    </div>
    {!rows && !error && <p role="status">Checking scheduled wakes…</p>}
    {error && <p role="alert">Couldn’t load scheduled wakes. {error}</p>}
    {notice && <p role="status">{notice}</p>}
    {uncertain.map(row => <Wake row={row} key={row.id} />)}
    {pending.map(row => <Wake row={row} key={row.id}>
      {confirm === row.id ? <div className="wake-confirm">
        <p>Cancel this wake? Other turns and waits will continue.</p>
        <button type="button" autoFocus disabled={busy} onClick={() => choose(undefined)}>Keep wake</button>
        <button type="button" className="wake-cancel" disabled={busy} onClick={() => void cancel(row.id)}>
          {busy ? "Cancelling…" : "Confirm cancellation"}</button>
      </div> : <button type="button" disabled={busy} onClick={() => { report(""); choose(row.id); }}>Cancel wake</button>}
    </Wake>)}
    {history.length > 0 && <details className="wake-history">
      <summary>Recent receipts ({history.length})</summary>
      {history.map(row => <Wake row={row} key={row.id} />)}
    </details>}
  </section>;
}
