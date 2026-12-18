import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isIP } from "node:net";
import path from "node:path";
import { readNetwork } from "../../server/infrastructure/tailscale.js";
import type { FleetView } from "../../server/ports/fleet.js";

const DEFAULT_PORT = 8789;
const DEFAULT_SKILLS_REPO = "triloy8/shepherd-skills";
const NETWORK_CACHE_TTL_MS = 10_000;

/** Explicit allowlist of relative paths under HOME that may be synced to trusted same-owner peers. */
const SYNCABLE_AUTH_FILES = [
  ".codex/auth.json",
  ".config/gh/hosts.yml",
] as const;

export type ProvisionBundle = {
  commonEnv: string | null;
  skillsRepo: string;
  skillsLocalEnv: string | null;
  files: Record<string, string>;
};

export type ProvisionHubOptions = {
  projectDir?: string;
  homeDir?: string;
  port?: number;
  skillsRepo?: string;
  syncAuth?: boolean;
  readView?: () => Promise<FleetView>;
};

export function normalizeIp(address: string | undefined | null): string | null {
  if (!address) return null;
  const trimmed = address.trim();
  const normalized = trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
  return isIP(normalized) ? normalized : null;
}

export function selectBindAddress(addresses: readonly string[]): string {
  const ipv4 = addresses.find((ip) => isIP(ip) === 4);
  if (ipv4) return ipv4;
  const first = addresses.find((ip) => isIP(ip) !== 0);
  if (first) return first;
  throw new Error("No valid Tailscale IP address found for this host.");
}

export function isLoopbackIp(address: string | null): boolean {
  return address === "127.0.0.1" || address === "::1";
}

export function resolveClientIp(request: Request, socketAddress: string | null): { ip: string | null; local: boolean } {
  const peerIp = normalizeIp(socketAddress);
  if (!peerIp) return { ip: null, local: false };
  if (isLoopbackIp(peerIp)) {
    const forwarded = request.headers.get("x-forwarded-for");
    if (!forwarded) return { ip: peerIp, local: true };
    const first = forwarded.split(",")[0]?.trim();
    return { ip: normalizeIp(first), local: false };
  }
  return { ip: peerIp, local: false };
}

export function isAuthorizedPeerIp(view: FleetView, clientIp: string | null): boolean {
  if (!clientIp) return false;
  if (view.self.addresses.includes(clientIp)) return true;
  return view.peers.some((peer) => peer.addresses.includes(clientIp));
}

function readOptionalFile(filePath: string): string | null {
  if (!existsSync(filePath)) return null;
  return readFileSync(filePath, "utf8");
}

export function buildProvisionBundle(options: {
  projectDir: string;
  homeDir: string;
  skillsRepo: string;
  syncAuth: boolean;
}): ProvisionBundle {
  const commonEnv = readOptionalFile(path.join(options.projectDir, "envs", "common.env"));
  const skillsLocalEnv = readOptionalFile(path.join(options.homeDir, ".agents", "skills", "github", "local.env"));
  const files: Record<string, string> = {};

  if (options.syncAuth) {
    for (const relPath of SYNCABLE_AUTH_FILES) {
      const content = readOptionalFile(path.join(options.homeDir, relPath));
      if (content !== null) {
        files[relPath] = content;
      }
    }
  }

  return {
    commonEnv,
    skillsRepo: options.skillsRepo,
    skillsLocalEnv,
    files,
  };
}

export function renderBootstrapScript(scriptTemplate: string, hubUrl: string): string {
  const escaped = hubUrl.replace(/['\\]/g, "");
  return scriptTemplate.replace(
    /^SHEPHERD_HUB_URL="\$\{SHEPHERD_HUB_URL:-[^}]*\}"$/m,
    `SHEPHERD_HUB_URL="\${SHEPHERD_HUB_URL:-${escaped}}"`,
  );
}

export function createProvisionHandler(options: {
  projectDir: string;
  homeDir: string;
  hubUrl: string;
  skillsRepo: string;
  syncAuth: boolean;
  readView: () => Promise<FleetView>;
}) {
  let cached: { view: FleetView; at: number } | null = null;

  async function currentView(forceRefresh = false): Promise<FleetView> {
    if (!forceRefresh && cached && Date.now() - cached.at < NETWORK_CACHE_TTL_MS) {
      return cached.view;
    }
    const view = await options.readView();
    cached = { view, at: Date.now() };
    return view;
  }

  async function authorize(clientIp: string | null): Promise<FleetView | null> {
    if (!clientIp) return null;
    const view = await currentView(false);
    if (isAuthorizedPeerIp(view, clientIp)) return view;
    // Refresh once on miss so a brand-new device that just joined Tailscale works immediately.
    const refreshed = await currentView(true);
    return isAuthorizedPeerIp(refreshed, clientIp) ? refreshed : null;
  }

  return async function handle(request: Request, clientAddress: string | null): Promise<Response> {
    if (request.method !== "GET") {
      return new Response("Method Not Allowed\n", { status: 405 });
    }

    const resolved = resolveClientIp(request, clientAddress);
    let view: FleetView | null;
    try {
      view = resolved.local ? await currentView(false) : await authorize(resolved.ip);
    } catch {
      return new Response("Tailscale discovery unavailable\n", { status: 503 });
    }

    if (!view) {
      return new Response("Forbidden: caller is not an authorized peer on this tailnet\n", { status: 403 });
    }

    const url = new URL(request.url);
    const headers = { "cache-control": "no-store" };

    if (url.pathname === "/health") {
      return Response.json(
        { ok: true, hub: view.self.name, address: selectBindAddress(view.self.addresses) },
        { headers },
      );
    }

    if (url.pathname === "/bootstrap.sh") {
      const scriptPath = path.join(options.projectDir, "deploy", "bootstrap.sh");
      const raw = readFileSync(scriptPath, "utf8");
      const rendered = renderBootstrapScript(raw, options.hubUrl);
      return new Response(rendered, {
        headers: { ...headers, "content-type": "text/x-shellscript; charset=utf-8" },
      });
    }

    if (url.pathname === "/bundle") {
      const bundle = buildProvisionBundle({
        projectDir: options.projectDir,
        homeDir: options.homeDir,
        skillsRepo: options.skillsRepo,
        syncAuth: options.syncAuth,
      });
      return Response.json(bundle, { headers });
    }

    return new Response("Not Found\n", { status: 404, headers });
  };
}

export async function startProvisionHub(options: ProvisionHubOptions = {}) {
  const projectDir = options.projectDir ?? path.resolve(import.meta.dir, "../..");
  const homeDir = options.homeDir ?? homedir();
  const port = options.port ?? Number(process.env.SHEPHERD_PROVISION_PORT ?? DEFAULT_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`Invalid SHEPHERD_PROVISION_PORT: ${port}`);
  }
  const skillsRepo = options.skillsRepo ?? (process.env.SHEPHERD_SKILLS_REPO?.trim() || DEFAULT_SKILLS_REPO);
  const syncAuth = options.syncAuth ?? (process.env.SHEPHERD_PROVISION_SYNC_AUTH !== "false");
  const readView = options.readView ?? (() => readNetwork(process.env));

  const initialView = await readView();
  const tailscaleIp = selectBindAddress(initialView.self.addresses);
  const directHubUrl = `http://${tailscaleIp}:${port}`;
  const serveHubUrl = `${initialView.self.origin}:${port}`;

  let bindAddress = tailscaleIp;
  let hubUrl = directHubUrl;
  let userspaceFallback = false;
  let handle = createProvisionHandler({
    projectDir,
    homeDir,
    hubUrl,
    skillsRepo,
    syncAuth,
    readView,
  });

  let server: ReturnType<typeof Bun.serve>;
  try {
    server = Bun.serve({
      hostname: bindAddress,
      port,
      fetch(request, srv) {
        const ip = srv.requestIP(request)?.address ?? null;
        return handle(request, ip);
      },
    });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code !== "EADDRNOTAVAIL") throw error;
    // Userspace networking (chroot) has no kernel Tailscale interface; bind loopback for private Tailscale Serve.
    userspaceFallback = true;
    bindAddress = "127.0.0.1";
    hubUrl = serveHubUrl;
    handle = createProvisionHandler({
      projectDir,
      homeDir,
      hubUrl,
      skillsRepo,
      syncAuth,
      readView,
    });
    server = Bun.serve({
      hostname: bindAddress,
      port,
      fetch(request, srv) {
        const ip = srv.requestIP(request)?.address ?? null;
        return handle(request, ip);
      },
    });
  }

  return { server, bindAddress, port, hubUrl, hubName: initialView.self.name, userspaceFallback };
}

if (import.meta.main) {
  const { bindAddress, port, hubUrl, hubName, userspaceFallback } = await startProvisionHub();
  if (userspaceFallback) {
    console.log(`Shepherd provisioning hub (${hubName}) listening on http://${bindAddress}:${port} (userspace Tailscale mode)`);
    console.log("Expose privately over Tailscale Serve (never Funnel):");
    console.log(`  ./deploy/tailscale.sh cli serve --bg --https=${port} http://127.0.0.1:${port}`);
    console.log();
    console.log("Then on a new Linux / chroot device on your tailnet:");
    console.log(`  curl -fsSL ${hubUrl}/bootstrap.sh | bash -s -- --name <device-name>`);
  } else {
    console.log(`Shepherd provisioning hub (${hubName}) listening on ${hubUrl} (Tailscale IP only)`);
    console.log(`Bind address: ${bindAddress}:${port}`);
    console.log();
    console.log("On a new Linux / chroot device already on your tailnet:");
    console.log(`  curl -fsSL ${hubUrl}/bootstrap.sh | bash -s -- --name <device-name>`);
  }
  console.log();
  console.log("Press Ctrl-C to stop.");
}
