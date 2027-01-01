import { useEffect, useState } from "react";
import { explainError, type useApi } from "./api";

type Client = ReturnType<typeof useApi>;

// Bind results to the device client as well as the URL. Never display a previous
// conversation's data while switching routes or after a failed access check.
export function useRead<T>(client: Client, url: string, version?: unknown) {
  const [result, set] = useState<{ client: Client; url: string; version: unknown; data?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    client.request<T>(url, "GET", undefined, abort.signal).then(data => {
      if (!abort.signal.aborted) set({ client, url, version, data });
    }).catch(error => {
      if (!abort.signal.aborted) set({ client, url, version, error: explainError(error) });
    });
    return () => abort.abort();
  }, [client, url, version]);
  return result && result.client === client && result.url === url && result.version === version ? result : undefined;
}
