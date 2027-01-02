import { restarting } from "./reconnect.js";
import { WEB_MESSAGE_MAX_BODY_BYTES } from "./browser_image_input.js";
import type { SurfaceAdapter, SurfaceAdapterContext } from "../../core/surface_api.js";
import type { WebConfig } from "./browser_config.js";
import { WebSurfaceApi } from "./browser_api.js";
import { loadUiAssets, serveUiAsset, type UiAssets } from "./browser_ui_assets.js";

export type BrowserExtension = {
  websocket: object;
  authorize(request: Request): Request | Response | null;
  connect(request: Request, upgrade: (id: string) => boolean): Response | undefined;
  fetch(request: Request): Promise<Response>;
  dispose(): void;
};
type HttpServer = {
  upgrade?(request: Request, options: { data: { id: string } }): boolean;
  hostname: string;
  port: number;
  timeout: (request: Request, seconds: number) => void;
  stop: (closeActiveConnections?: boolean) => void | Promise<void>;
};
export type WebServe = (options: {
  hostname: string;
  port: number;
  maxRequestBodySize: number;
  idleTimeout: number;
  websocket?: object;
  fetch: (request: Request, server: HttpServer) => Response | Promise<Response> | undefined;
}) => HttpServer;

export function createWebAdapter(context: SurfaceAdapterContext, config: WebConfig, serve?: WebServe, assetsLoader: () => Promise<UiAssets> = loadUiAssets,
  options: { extension?: BrowserExtension; index?: string; createApi?: (config: WebConfig) => Pick<WebSurfaceApi, "fetch" | "dispose" | "presentSignal"> } = {},
): SurfaceAdapter & { url: () => string | null } {
  const activeConfig = { ...config, origins: [...config.origins] };
  const api = options.createApi?.(activeConfig) ?? new WebSurfaceApi(context, activeConfig);
  let allowedHosts = new Set<string>();
  let server: HttpServer | undefined;
  let stopped = false;
  let stopPromise: Promise<void> | undefined;
  let startPromise: Promise<void> | undefined;
  return {
    url: () => server ? `http://${server.hostname}:${server.port}` : null,
    start() {
      if (stopped || context.signal.aborted) return Promise.reject(new Error("Web adapter is stopping."));
      return startPromise ??= (async () => {
        if (stopped || context.signal.aborted) throw new Error("Web adapter is stopping.");
        if (server) return;
        if (config.hostname !== "127.0.0.1") throw new Error("Web API must bind to loopback.");
        const listen = serve ?? (globalThis as typeof globalThis & { Bun?: { serve: WebServe } }).Bun?.serve;
        if (!listen) throw new Error("Web API requires Bun.serve.");
        const assets = await assetsLoader();
        if (!assets.has(options.index ?? "/index.html")) throw new Error("Browser UI entry is missing. Run bun run build.");
        if (stopped || context.signal.aborted) throw new Error("Web adapter is stopping.");
        server = listen({
          hostname: config.hostname, port: config.port, maxRequestBodySize: WEB_MESSAGE_MAX_BODY_BYTES, idleTimeout: 30,
          ...(options.extension && { websocket: options.extension.websocket }),
          fetch(request, listener) {
            const url = new URL(request.url);
            const origin = request.headers.get("origin");
            // Never derive trusted origins from Host or forwarded headers (DNS rebinding).
            if (!allowedHosts.has(url.host) || (origin !== null && !activeConfig.origins.includes(origin))) {
              return Response.json({ error: { code: "origin_denied", message: "Host or origin is not allowed." } }, { status: 403, headers: { "cache-control": "no-store" } });
            }
            if (context.isQuiescing() || stopped) return restarting(request);
            const remote = url.pathname.startsWith("/api/fleet");
            if (remote && !options.extension) return Response.json({ error: { message: "Fleet disabled." } }, { status: 404 });
            if (url.pathname === "/api/fleet/connect")
              return options.extension!.connect(request, id => listener.upgrade?.(request, { data: { id } }) ?? false);
            const authorized = options.extension ? options.extension.authorize(request) : request;
            if (authorized instanceof Response) return authorized;
            if (!authorized)
              return Response.json({ error: { code: "fleet_forbidden", message: "Fleet operator access required." } }, { status: 403, headers: { "cache-control": "no-store" } });
            if (!url.pathname.startsWith("/api/")) return serveUiAsset(request, assets, options.index);
            const response = remote ? options.extension!.fetch(authorized) : api.fetch(authorized);
            return response.then(result => {
              if (result.headers.get("content-type") === "text/event-stream") listener.timeout(request, 0);
              return result;
            });
          },
        });
        activeConfig.origins = [...new Set([...config.origins, `http://127.0.0.1:${server.port}`, `http://localhost:${server.port}`])];
        allowedHosts = new Set(activeConfig.origins.map((origin) => new URL(origin).host));
        context.reportHealth({ state: "ready", detail: `listening on ${server.hostname}:${server.port}` });
      })();
    },
    stop() {
      return stopPromise ??= Promise.resolve().then(async () => {
        stopped = true;
        const current = server; server = undefined;
        // Cancel HTTP streams before disposing their controllers. Bun can leave
        // stop(true) pending when completed SSE responses still have queued data.
        options.extension?.dispose();
        const closing = (async () => { await current?.stop(true); })();
        const results = await Promise.allSettled([closing, Promise.resolve().then(() => api.dispose())]);
        const failures = results.flatMap(result => result.status === "rejected" ? [result.reason] : []);
        if (failures.length) throw new AggregateError(failures, "Browser adapter cleanup failed.");
      });
    },
    async presentSignal(signal) { api.presentSignal(signal); },
  };
}
