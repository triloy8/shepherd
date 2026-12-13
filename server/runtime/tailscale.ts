import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { homedir, release } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { FleetDiscovery, FleetPeer, FleetView } from "../ports/fleet.js";

const run = promisify(execFile);
type Environment = Record<string, string | undefined>;
type StatusPeer = {
  ID?: string;
  DNSName?: string;
  TailscaleIPs?: string[];
  Tags?: string[];
  Online?: boolean;
  Expired?: boolean;
  InNetworkMap?: boolean;
};
type Status = { BackendState?: string; MagicDNSSuffix?: string; Self?: StatusPeer; Peer?: Record<string, StatusPeer> };

function peer(p: StatusPeer, suffix: string): FleetPeer | null {
  const name = p.DNSName?.replace(/\.$/, "").toLowerCase();
  if (
    !p.ID ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(p.ID) ||
    !name ||
    !name.endsWith("." + suffix) ||
    !/^[a-z0-9-]+$/.test(name.slice(0, -suffix.length - 1)) ||
    !p.Online ||
    p.Expired ||
    p.InNetworkMap === false ||
    !p.TailscaleIPs?.length ||
    !p.TailscaleIPs.every((ip) => isIP(ip)) ||
    (p.Tags != null && !Array.isArray(p.Tags))
  )
    return null;
  const tags = new Set(p.Tags);
  const hub = tags.has("tag:shepherd-hub");
  const node = tags.has("tag:shepherd-node");
  if (hub && node) return null;
  return {
    id: p.ID,
    name: name.split(".")[0],
    origin: "https://" + name,
    addresses: p.TailscaleIPs,
    role: hub ? "hub" : node ? "node" : null,
    operator: tags.has("tag:shepherd-operator"),
  };
}

export function networkView(status: Status): FleetView {
  const suffix = status.MagicDNSSuffix?.toLowerCase();
  if (status.BackendState !== "Running" || !status.Self || !suffix || !/^[a-z0-9-]+\.ts\.net$/.test(suffix))
    throw Error("Fleet requires connected Tailscale with MagicDNS and a ts.net name.");
  const self = peer(status.Self, suffix);
  if (!self?.role) throw Error("Fleet requires exactly one local role tag (tag:shepherd-hub or tag:shepherd-node).");
  const peers = Object.values(status.Peer ?? {}).flatMap((p) => {
    const member = peer(p, suffix);
    return member && member.id !== self.id ? [member] : [];
  });
  return { self, peers };
}

export function statusCommand(env: Environment, kernel = release()): string[] {
  const args = ["status", "--json"];
  if (env.SHEPHERD_TAILSCALE_BIN) return [env.SHEPHERD_TAILSCALE_BIN, ...args];
  if (/microsoft|wsl/i.test(kernel)) {
    const windows = "/mnt/c/Program Files/Tailscale/tailscale.exe";
    return [existsSync(windows) ? windows : "tailscale.exe", ...args];
  }
  if (existsSync(join(homedir(), ".local/state/tailscale/tailscaled.sock")) && existsSync("deploy/ubuntu/tailscale.sh"))
    return ["bash", "deploy/ubuntu/tailscale.sh", "cli", ...args];
  return ["tailscale", ...args];
}

export async function readNetwork(env: Environment): Promise<FleetView> {
  const [bin, ...args] = statusCommand(env);
  try {
    const { stdout } = await run(bin, args, { timeout: 5000, maxBuffer: 16 * 1024 * 1024, encoding: "utf8" });
    return networkView(JSON.parse(stdout));
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Fleet requires")) throw error;
    throw Error("Unable to read Tailscale status via " + bin + ". Check Tailscale connectivity and CLI access.");
  }
}

export function discovery(initial: FleetView, read: () => Promise<FleetView>, interval = 10_000): FleetDiscovery {
  return {
    initial,
    watch(update) {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout>;
      async function refresh() {
        const current = await read().catch(() => null);
        if (stopped) return;
        const self = current?.self;
        update(
          self && self.id === initial.self.id && self.role === initial.self.role && self.origin === initial.self.origin
            ? current
            : null,
        );
        timer = setTimeout(refresh, interval);
      }
      timer = setTimeout(refresh, interval);
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
  };
}

export function fleetEnvironment(env: Environment, view: FleetView): Environment {
  if (view.self.role === "node") {
    return {
      ...env,
      SHEPHERD_SURFACES: "web",
      SHEPHERD_SIGNAL_WEBHOOK_ENABLED: "false",
      SHEPHERD_POLICY: env.SHEPHERD_POLICY === "workspace" ? "workspace" : "read_only",
    };
  }
  const surfaces = (env.SHEPHERD_SURFACES ?? "web").split(",").map((s) => s.trim());
  if (!surfaces.includes("web")) surfaces.push("web");
  return { ...env, SHEPHERD_SURFACES: surfaces.join(",") };
}
