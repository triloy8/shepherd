import { RefreshCw } from "../icons";
import { readAccountReset, writeAccountReset, type PendingAccountReset } from "../account-reset-state";
import { useEffect, useRef, useState } from "react";
import type { ProviderDescriptor } from "../../../shared/protocol/providers";
import type { ProviderAccountLimits } from "../../../shared/protocol/account_limits";
import { useApi, explainError } from "../api";


export function UsageLimits({ defaultProvider, open, setSending }: {
  defaultProvider?: string; open: boolean; setSending: (value: boolean) => void;
}) {
  const api = useApi();
  const [providers, setProviders] = useState<ProviderDescriptor[]>([]);
  const [provider, setProvider] = useState(defaultProvider ?? ""), [storedLimits, setLimits] = useState<ProviderAccountLimits | null>(null);
  const limits = storedLimits?.provider === provider ? storedLimits : null;
  const selectedProvider = providers.find(entry => entry.id === provider);
  const reportsUsage = selectedProvider?.accountReporting !== false;
  const supportsReset = !api.deviceId && providers.some(entry => entry.id === provider && entry.capabilities.accountReset);
  useEffect(() => { setLimits(null); }, [provider]);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingAccountReset | null>(() => readAccountReset(defaultProvider ?? ""));
  const [revision, setRevision] = useState(0);
  const pendingMemory = useRef(new Map<string, PendingAccountReset>());
  const lock = useRef(false), generation = useRef(0);
  useEffect(() => { generation.current++; }, [open, provider]);
  useEffect(() => {
    if (!open) return;
    const abort = new AbortController();
    void api.providers(abort.signal).then(value => { if (!abort.signal.aborted) { setProviders(value.providers); setProvider(current => value.providers.find(entry => pendingMemory.current.has(entry.id) || readAccountReset(entry.id))?.id || value.providers.find(entry => entry.id === defaultProvider)?.id || value.providers.find(entry => entry.id === current)?.id || (value.providers.find(entry => entry.isDefault) ?? value.providers[0])?.id || ""); } }).catch(failure => { if (!abort.signal.aborted) setError(explainError(failure)); });
    return () => abort.abort();
  }, [open]);
  useEffect(() => {
    if (!open || !provider || !selectedProvider) return;
    if (!reportsUsage) { setLimits(null); setPending(null); setBusy(false); setError(null); setNotice(null); return; }
    const abort = new AbortController(); setPending(pendingMemory.current.get(provider) ?? readAccountReset(provider)); setBusy(true); setError(null); setNotice(null);
    void api.account(provider, abort.signal, revision > 0).then(value => { if (!abort.signal.aborted) setLimits(value); }).catch(failure => { if (!abort.signal.aborted) { setError(explainError(failure)); setLimits(current => current?.provider === provider ? { ...current, stale: true } : current); } }).finally(() => { if (!abort.signal.aborted) setBusy(false); });
    return () => abort.abort();
  }, [open, provider, revision, !!selectedProvider, reportsUsage]);
  async function reset(creditId?: string) {
    if (lock.current || busy || !supportsReset || (!pending && (!limits || limits.resets.availableCount === 0))) return;
    const version = generation.current;
    const selected = provider;
    const input = pending ?? { idempotencyKey: crypto.randomUUID(), ...(creditId ? { creditId } : {}) };
    setPending(input); pendingMemory.current.set(selected, input); writeAccountReset(selected, input);
    lock.current = true; setSending(true); setBusy(true); setError(null);
    try {
      const result = await api.resetAccount(selected, input);
      writeAccountReset(selected, null); pendingMemory.current.delete(selected);
      if (version !== generation.current) return;
      setPending(null);
      setNotice({ reset: "Reset used.", already_redeemed: "This reset was already used.", nothing_to_reset: "No usage window is eligible for a reset.", no_credit: "No resets are available." }[result.outcome]);
      try { const next = await api.account(selected); if (version === generation.current) setLimits(next); }
      catch (failure) { if (version === generation.current) setError(`${explainError(failure)} The reset outcome above is recorded; refresh usage to read the allowances.`); }
    } catch (failure) { if (version === generation.current) setError(`${explainError(failure)} Retry to check the same request.`); }
    finally { lock.current = false; setSending(false); if (version === generation.current) setBusy(false); }
  }
  if (!open) return null;
  return <>
      <label className="block text-xs text-muted">Agent<select value={provider} disabled={lock.current} onChange={event => setProvider(event.target.value)}>{providers.map(entry => <option key={entry.id} value={entry.id}>{entry.displayName}</option>)}</select></label>
      <p className="mt-4 mb-5 text-xs text-muted">Shared across all conversations using this account.</p>
      {busy && <p role="status" className="mt-4 text-sm text-muted">Loading…</p>}{error && <p role="alert" className="notice mt-4">{error}</p>}{notice && <p role="status" className="mt-4 text-sm text-muted">{notice}</p>}
      {selectedProvider && !reportsUsage && <p className="mt-4 text-sm text-muted">This agent does not report account usage.</p>}
      {supportsReset && pending && <button className="button-secondary mt-4" disabled={busy} onClick={() => void reset()}>Check unresolved reset request</button>}
      {limits && <div className="mt-5 space-y-4">
        <p className="centre-plan">{limits.account.plan ?? limits.account.authentication}{limits.stale ? " · Last known data" : ""}</p>
        {limits.message && <p className="text-sm text-muted">{limits.message}</p>}
        {limits.windows.map(window => <section key={window.id} className="centre-quota">
          <div>
            <strong>{window.label}{window.subtitle ? ` · ${window.subtitle}` : ""}</strong>
            <span>{window.usedPercent === null ? "Usage unavailable" : `${window.usedPercent.toFixed(0)}% used`}{window.stale ? " · Last known data" : ""}</span>
          </div>
          {window.usedPercent !== null && <div role="progressbar" aria-label={window.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={window.usedPercent}>
            <div style={{ width: `${Math.max(0, Math.min(100, window.usedPercent))}%`, background: window.usedPercent >= 90 ? "var(--color-warning)" : "var(--accent)" }} />
          </div>}
          {window.resetsAt && <p className="text-xs text-muted">Resets {new Date(window.resetsAt * 1000).toLocaleString()}</p>}
        </section>)}
        {limits.extraUsage && <p className="text-xs text-muted">Extra usage: {limits.extraUsage.unlimited ? "Unlimited" : limits.extraUsage.balanceLabel ?? (limits.extraUsage.enabled === null ? "Unknown" : limits.extraUsage.enabled ? "Enabled" : "Disabled")}{limits.extraUsage.usedPercent !== null ? ` · ${limits.extraUsage.usedPercent.toFixed(1)}% used` : ""}</p>}
        {supportsReset && <section className="mt-5 space-y-3 border-t border-line pt-4" aria-label="Banked resets"><h3 className="text-sm font-medium">Banked resets: {limits.resets.availableCount ?? "Unknown"}</h3>{limits.resets.credits?.map(credit => <div className="centre-credit" key={credit.id}><p className="text-xs text-muted">{credit.title ?? "Usage reset"}{credit.description ? ` · ${credit.description}` : ""}</p><p className="text-xs text-muted">Status: {credit.status}</p><p className="text-xs text-muted">Granted: {credit.grantedAt === null ? "Unknown" : new Date(credit.grantedAt * 1000).toLocaleString()}</p><p className="text-xs text-muted">{credit.expiresAt === null ? "Does not expire" : `Expires: ${new Date(credit.expiresAt * 1000).toLocaleString()}`}</p><button className="button-secondary mt-2" disabled={busy || !!pending || !credit.supported || credit.status !== "available" || (credit.expiresAt !== null && credit.expiresAt <= Date.now() / 1000)} onClick={() => void reset(credit.id)}>Use reset</button></div>)}<button className="button-secondary" disabled={busy || !!pending || limits.resets.availableCount === 0} onClick={() => void reset()}>Use available reset</button></section>}
      </div>}
      <button className="button-secondary mt-5" disabled={busy || !reportsUsage} onClick={() => setRevision(value => value + 1)}><RefreshCw />Refresh usage</button>
  </>;
}
