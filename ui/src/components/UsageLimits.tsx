import { useEffect, useRef, useState } from "react";
import type { ProviderDescriptor } from "../../../shared/protocol/providers";
import type { ProviderAccountLimits, ResetCredit } from "../../../shared/protocol/account_limits";
import { readAccountReset, writeAccountReset, type PendingAccountReset } from "../account-reset-state";
import { useApi, explainError } from "../api";
import { RefreshCw } from "../icons";

// Resets are hub-only. Retain the identity across device switches even if storage is unavailable.
const outstanding = new Map<string, PendingAccountReset>();
const pendingFor = (id: string) => outstanding.get(id) ?? readAccountReset(id);
const date = (seconds: number) => new Date(seconds * 1000).toLocaleString(undefined,
  { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

function countdown(seconds: number, now: number) {
  const minutes = Math.ceil((seconds * 1000 - now) / 60000);
  if (minutes <= 0) return "Reset due";
  if (minutes >= 1440) return `in ${Math.floor(minutes / 1440)}d ${Math.floor(minutes % 1440 / 60)}h`;
  return minutes >= 60 ? `in ${Math.floor(minutes / 60)}h ${minutes % 60}m` : `in ${minutes}m`;
}

function usable(credit: ResetCredit, now: number) {
  return credit.supported && credit.status === "available" && (credit.expiresAt === null || credit.expiresAt * 1000 > now);
}

type Confirmation = { kind: "credit"; credit: ResetCredit } | { kind: "available" } | { kind: "retry"; request: PendingAccountReset };

export function UsageLimits({ defaultProvider, open, host, setSending }: {
  defaultProvider?: string; open: boolean; host: string; setSending: (value: boolean) => void;
}) {
  const api = useApi();
  const [providers, setProviders] = useState<ProviderDescriptor[]>([]);
  const [provider, setProvider] = useState("");
  const [storedLimits, setLimits] = useState<ProviderAccountLimits | null>(null);
  const limits = storedLimits?.provider === provider ? storedLimits : null;
  const agent = providers.find(entry => entry.id === provider);
  const reportsUsage = agent?.accountReporting !== false;
  const supportsReset = !api.deviceId && !!agent?.capabilities.accountReset;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAccountReset | null>(null);
  const [confirm, ask] = useState<Confirmation | null>(null);
  const [revision, setRevision] = useState(0);
  const [retryCatalog, setRetryCatalog] = useState(0);
  const [now, setNow] = useState(Date.now);
  const lock = useRef(false), generation = useRef(0);

  useEffect(() => {
    if (!open) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 10000);
    return () => clearInterval(timer);
  }, [open]);

  useEffect(() => {
    ask(null);
    if (!open) { setProviders([]); setLimits(null); setPending(null); return; }
    setError(null);
    setBusy(true);
    const abort = new AbortController();
    void api.providers(abort.signal).then(({ providers }) => {
      if (abort.signal.aborted) return;
      setProviders(providers);
      setProvider(current => (providers.find(entry => entry.id === defaultProvider)
        ?? providers.find(entry => !api.deviceId && pendingFor(entry.id))
        ?? providers.find(entry => entry.id === current)
        ?? providers.find(entry => entry.isDefault) ?? providers[0])?.id ?? "");
      if (!providers.length) { setError("No agents available."); setBusy(false); }
    }).catch(failure => {
      if (!abort.signal.aborted) { setError(explainError(failure)); setBusy(false); }
    });
    return () => abort.abort();
  }, [open, defaultProvider, api, retryCatalog]);

  useEffect(() => {
    generation.current++;
    ask(null);
    setNotice(null);
    if (!open || !agent) return;
    setPending(supportsReset ? pendingFor(provider) : null);
    setError(null);
    if (!reportsUsage) { setLimits(null); setBusy(false); return; }
    const abort = new AbortController();
    setBusy(true);
    void api.account(provider, abort.signal, revision > 0).then(value => {
      if (!abort.signal.aborted) setLimits(value);
    }).catch(failure => {
      if (!abort.signal.aborted) {
        setError(explainError(failure));
        setLimits(current => current?.provider === provider ? { ...current, stale: true } : null);
      }
    }).finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [open, provider, agent, revision, api, reportsUsage, supportsReset]);

  const disabled = busy || !!pending || !limits || limits.stale || limits.resets.availableCount === 0;
  async function reset(choice: Confirmation) {
    if (lock.current || busy || !supportsReset || !reportsUsage) return;
    const existing = pendingFor(provider);
    if (choice.kind === "retry") {
      if (!existing || existing.idempotencyKey !== choice.request.idempotencyKey || existing.creditId !== choice.request.creditId) return;
    } else {
      if (disabled || existing) return;
      if (choice.kind === "credit" && (!limits?.resets.credits?.includes(choice.credit) || !usable(choice.credit, Date.now()))) return;
    }
    const version = generation.current;
    const input = choice.kind === "retry" ? choice.request : {
      idempotencyKey: crypto.randomUUID(), ...(choice.kind === "credit" ? { creditId: choice.credit.id } : {}),
    };
    ask(null);
    setPending(input); outstanding.set(provider, input); writeAccountReset(provider, input);
    lock.current = true; setSending(true); setBusy(true); setError(null); setNotice(null);
    try {
      const result = await api.resetAccount(provider, input);
      writeAccountReset(provider, null); outstanding.delete(provider);
      if (version !== generation.current) return;
      setPending(null);
      setNotice({ reset: "Reset used.", already_redeemed: "This reset was already used.", nothing_to_reset: "No usage window is eligible for a reset.", no_credit: "No resets are available." }[result.outcome]);
      try {
        const next = await api.account(provider, undefined, true);
        if (version === generation.current) setLimits(next);
      } catch (failure) {
        if (version === generation.current) {
          setLimits(previous => previous && { ...previous, stale: true });
          setError(`${explainError(failure)} The reset outcome above is recorded. Refresh usage to read the allowances.`);
        }
      }
    } catch (failure) {
      if (version === generation.current) setError(`${explainError(failure)} Retry to check the same request.`);
    } finally {
      lock.current = false; setSending(false);
      if (version === generation.current) setBusy(false);
    }
  }

  function action(choice: Confirmation, label: string, unavailable: boolean) {
    const active = confirm?.kind === choice.kind && (choice.kind !== "credit" ||
      (confirm.kind === "credit" && confirm.credit.id === choice.credit.id));
    if (!active) return <button className="button-secondary" disabled={unavailable} onClick={() => ask(choice)}>{label}</button>;
    const what = choice.kind === "credit" ? choice.credit.title || "this reset" : "one available reset";
    const question = choice.kind === "retry"
      ? `Retry the same request for ${agent?.displayName} on ${host}? If the first request never arrived, this can spend a reset.`
      : `Use ${what} for ${agent?.displayName} on ${host}?`;
    return <div className="centre-confirm">
      <p>{question}</p>
      <div className="centre-choices">
        <button className="button-primary" disabled={unavailable} onClick={() => void reset(choice)}>Confirm reset</button>
        <button onClick={() => ask(null)}>Cancel</button>
      </div>
    </div>;
  }

  if (!open) return null;
  return <div className="centre-usage">
    {!!providers.length && <div className="centre-providers" role="group" aria-label="Provider">
      {providers.map(entry => <button key={entry.id} disabled={lock.current} aria-pressed={provider === entry.id} onClick={() => {
        if (entry.id === provider) return;
        ask(null); setLimits(null); setPending(null); setProvider(entry.id);
      }}>{entry.displayName}</button>)}
    </div>}
    {busy && <p role="status" className="centre-hint">Loading…</p>}
    {error && <p role="alert" className="notice">{error}</p>}
    {notice && <p role="status" className="centre-good">{notice}</p>}
    {agent && !reportsUsage && <p className="centre-hint">This agent does not report account usage.</p>}
    {supportsReset && pending && reportsUsage && action({ kind: "retry", request: pending }, "Check unresolved reset request", busy)}
    {limits && <>
      <div className="centre-line">
        <strong>{limits.account.plan ?? limits.account.authentication}{limits.stale ? " · Last known data" : ""}</strong>
        <small>{limits.account.plan && limits.account.authentication}</small>
      </div>
      <p className="centre-hint">Shared across conversations using this account. Times are local.</p>
      {limits.message && <p className="centre-hint">{limits.message}</p>}
      {limits.windows.map(window => <section key={window.id} className="centre-quota">
        <div className="centre-line">
          <strong>{window.label}{window.subtitle ? ` · ${window.subtitle}` : ""}</strong>
          <span>{window.usedPercent === null ? "Usage unavailable" : `${window.usedPercent.toFixed(0)}% used`}{window.stale ? " · Last known data" : ""}</span>
        </div>
        {window.usedPercent !== null && <div role="progressbar" aria-label={window.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={window.usedPercent}>
          <div style={{ width: `${Math.max(0, Math.min(100, window.usedPercent))}%`, background: window.usedPercent >= 90 ? "#e4b776" : "var(--accent)" }} />
        </div>}
        {window.resetsAt != null && <div className="centre-line">
          <small>Resets {date(window.resetsAt)}</small><small>{countdown(window.resetsAt, now)}</small>
        </div>}
      </section>)}
      {limits.extraUsage && <div className="centre-line centre-extra"><span>Extra usage</span>
        <small>{limits.extraUsage.unlimited ? "Unlimited" : limits.extraUsage.balanceLabel ?? (limits.extraUsage.enabled === null ? "Unknown" : limits.extraUsage.enabled ? "Enabled" : "Disabled")}
          {limits.extraUsage.usedPercent !== null ? ` · ${limits.extraUsage.usedPercent.toFixed(1)}% used` : ""}</small>
      </div>}
      {supportsReset ? <section className="centre-credits" aria-label="Banked resets">
        <div className="centre-line"><h3>Banked resets</h3><span>{limits.resets.availableCount ?? "Unknown"} available</span></div>
        <p className="centre-hint">Each reset clears eligible usage windows for this account.</p>
        {limits.resets.credits?.map(credit => <div className="centre-credit" key={credit.id}>
          <div className="centre-line"><strong>{credit.title ?? "Usage reset"}</strong>
            <small className={usable(credit, now) ? "centre-good" : ""}>{credit.expiresAt !== null && credit.expiresAt * 1000 <= now && credit.status === "available" ? "Expired" : credit.status}</small>
          </div>
          {credit.description && <small>{credit.description}</small>}
          <small>Granted {credit.grantedAt === null ? "Unknown" : date(credit.grantedAt)}</small>
          <small>{credit.expiresAt === null ? "Does not expire" : `Expires ${date(credit.expiresAt)}`}</small>
          {action({ kind: "credit", credit }, "Use reset", disabled || !usable(credit, now))}
        </div>)}
        {action({ kind: "available" }, "Use available reset", disabled)}
      </section> : api.deviceId && agent?.capabilities.accountReset && <p className="centre-hint">Manual resets are only available on the hub.</p>}
    </>}
    <div className="centre-line">
      <small>{limits?.checkedAt != null && `Checked ${new Date(limits.checkedAt * 1000).toLocaleTimeString()}`}</small>
      <button disabled={busy || !reportsUsage} onClick={() => {
        ask(null);
        if (!agent) setRetryCatalog(value => value + 1);
        else setRevision(value => value + 1);
      }}><RefreshCw />Refresh usage</button>
    </div>
  </div>;
}
