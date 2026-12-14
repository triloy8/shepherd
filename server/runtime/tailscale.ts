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
  UserID?: number;
  Tags?: string[];
  ShareeNode?: boolean;
  Online?: boolean;
  Active?: boolean;
  Expired?: boolean;
  InNetworkMap?: boolean;
};
type Status = { BackendState?: string; MagicDNSSuffix?: string; Self?: StatusPeer; Peer?: Record<string, StatusPeer> };

function peer(p: StatusPeer, suffix: string, owner: number): FleetPeer | null {
  const name = p.DNSName?.replace(/\.$/, "").toLowerCase();
  if (
    p.UserID !== owner ||
    p.ShareeNode ||
    (p.Tags != null && (!Array.isArray(p.Tags) || p.Tags.length !== 0)) ||
    !p.ID ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(p.ID) ||
    !name ||
    !name.endsWith("." + suffix) ||
    !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name.slice(0, -suffix.length - 1)) ||
    p.Expired ||
    p.InNetworkMap === false ||
    !p.TailscaleIPs?.length ||
    !p.TailscaleIPs.every((ip) => isIP(ip))
  )
    return null;
  const host = name.split(".")[0];
  const role = host === "shepherd-host" ? "hub" : /^shepherd-[a-z0-9]/.test(host) ? "node" : null;
  // Mobile clients can exchange traffic through Serve while presence still says offline.
  // Only dashboard clients can use active traffic as evidence of liveness.
  if (!p.Online && (role || p.Active !== true || p.InNetworkMap !== true)) return null;
  return {
    id: p.ID,
    name: host,
    origin: "https://" + name,
    addresses: p.TailscaleIPs,
    role,
  };
}

export function networkView(status: Status): FleetView {
  const suffix = status.MagicDNSSuffix?.toLowerCase();
  if (status.BackendState !== "Running" || !status.Self || !suffix || !/^[a-z0-9-]+\.ts\.net$/.test(suffix))
    throw Error("Fleet requires connected Tailscale with MagicDNS and a ts.net name.");
  const owner = status.Self.UserID;
  if (typeof owner !== "number" || !Number.isSafeInteger(owner) || owner <= 0)
    throw Error("Fleet requires a Tailscale user identity.");
  const self = peer(status.Self, suffix, owner);
  if (!self?.role) throw Error("Fleet requires a user-owned online machine named shepherd-host or shepherd-<name> in MagicDNS.");
  const peers = Object.values(status.Peer ?? {}).flatMap((p) => {
    const member = peer(p, suffix, owner);
    return member && member.id !== self.id ? [member] : [];
  });
  return { owner, self, peers };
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
          current?.owner === initial.owner &&
            self &&
            self.id === initial.self.id &&
            self.role === initial.self.role &&
            self.origin === initial.self.origin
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
