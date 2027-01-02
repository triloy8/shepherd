import { createHash } from "node:crypto";

// The listener and its assets may disappear immediately after this response.
// Keep the waiting page self-contained and authorize only this exact script.
const retry = `
async function check() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch('/api/health', {
      cache: 'no-store', credentials: 'omit', signal: controller.signal
    });
    if (response.ok && (await response.json()).ok === true) {
      location.reload();
      return;
    }
  } catch {} finally { clearTimeout(timeout); }
  setTimeout(check, 3000);
}
setTimeout(check, 3000);`;
const digest = createHash("sha256").update(retry).digest("base64");

export function restarting(request: Request): Response {
  const path = new URL(request.url).pathname;
  const headers = { "cache-control": "no-store", "retry-after": "3" };
  if (request.method !== "GET" || (path !== "/" && path !== "/index.html") ||
      !request.headers.get("accept")?.includes("text/html")) {
    return Response.json({ error: { code: "host_stopping", message: "Shepherd is restarting." } }, { status: 503, headers });
  }
  return new Response(`<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Reconnecting to Shepherd</title>
<style>
body{margin:0;background:#1d1f21;color:#c5c8c6;display:grid;place-items:center;min-height:100vh;font:1rem/1.5 system-ui}
main{max-width:23rem;padding:2rem}h1{font-size:1.45rem;color:#fff}a{color:#81a2be}
</style>
<main><h1>Reconnecting to Shepherd…</h1>
<p role="status">The host is restarting. This page will reopen when it’s ready.</p>
<a href="/">Try again now</a></main><script>${retry}</script></html>`, {
    status: 503,
    headers: { ...headers, "content-type": "text/html; charset=utf-8",
      "content-security-policy": `default-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'` },
  });
}
