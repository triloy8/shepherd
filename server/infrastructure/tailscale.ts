import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isIP } from "node:net";
import { homedir, release } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { FleetDiscovery, FleetFailure, FleetPeer, FleetView } from "../ports/fleet.js";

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
  KeyExpiry?: string;
  InNetworkMap?: boolean;
};
type Status = { BackendState?: string; MagicDNSSuffix?: string; Self?: StatusPeer; Peer?: Record<string, StatusPeer> };

// Only static, non-identifying messages from this module may reach discovery logs.
class StatusError extends Error {
  constructor(readonly failure: FleetFailure, reason: string) { super(reason); }
}

function peer(p: StatusPeer, suffix: string, owner: number, local = false): FleetPeer | null {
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
    (p.KeyExpiry != null && !(Date.parse(p.KeyExpiry) > Date.now())) ||
    p.InNetworkMap === false ||
    !p.TailscaleIPs?.length ||
    !p.TailscaleIPs.every((ip) => isIP(ip))
  )
    return null;
  const host = name.split(".")[0];
  const role = host === "shepherd-host" ? "hub" : /^shepherd-[a-z0-9]/.test(host) ? "node" : null;
  // Tailscale sets Self.Online from GetInPollNetMap (control-plane long poll).
  // Only the local machine can rely on a running daemon and its current map.
  if (local) {
    if (p.InNetworkMap !== true) return null;
  } else if (p.Online !== true && (role || p.Active !== true || p.InNetworkMap !== true)) return null;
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
  if (status.BackendState !== "Running") {
    if (["NeedsLogin", "NeedsMachineAuth"].includes(status.BackendState ?? ""))
      throw new StatusError("denied", "Tailscale requires authentication.");
    throw new StatusError("unavailable", "Tailscale is not running. Check the local daemon.");
  }
  if (!status.Self || !suffix || !/^[a-z0-9-]+\.ts\.net$/.test(suffix))
    throw new StatusError("unavailable", "Fleet requires a Tailscale network map with MagicDNS and a ts.net name.");
  const owner = status.Self.UserID;
  if (typeof owner !== "number" || !Number.isSafeInteger(owner) || owner <= 0)
    throw new StatusError("denied", "Fleet requires a Tailscale user identity.");
  const self = peer(status.Self, suffix, owner, true);
  if (!self?.role)
    throw new StatusError("denied", "Fleet requires a valid user-owned machine in the network map named shepherd-host or shepherd-<name>.");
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
    if (error instanceof StatusError) throw error;
    throw new StatusError("unavailable", "Unable to read Tailscale status. Check daemon connectivity and CLI access.");
  }
}

export function discovery(
  initial: FleetView,
  read: () => Promise<FleetView>,
  interval = 10_000,
  log: (message: string) => void = console.warn,
): FleetDiscovery {
  return {
    initial,
    watch(update) {
      let stopped = false;
      let timer: ReturnType<typeof setTimeout>;
      let lastWarning = -Infinity;
      let reported = false;
      async function refresh() {
        let view: FleetView | null = null;
        let failure: FleetFailure | undefined;
        try {
          const current = await read();
          if (current.owner !== initial.owner || current.self.id !== initial.self.id ||
              current.self.role !== initial.self.role || current.self.origin !== initial.self.origin)
            throw new StatusError("denied", "Local account, device, role or origin changed.");
          view = current;
        } catch (error) {
          if (stopped) return;
          failure = error instanceof StatusError ? error.failure : "unavailable";
          const now = performance.now();
          if (now - lastWarning >= 60_000) {
            const reason = error instanceof StatusError ? error.message : "Tailscale status read failed.";
            log(`Fleet discovery ${failure}. Remote access suspended. ${reason}`);
            lastWarning = now;
            reported = true;
          }
        }
        if (stopped) return;
        if (view && reported) {
          log("Fleet discovery recovered. Local identity verified.");
          reported = false;
        }
        update(view, failure);
        if (!stopped) timer = setTimeout(refresh, interval);
      }
      timer = setTimeout(refresh, interval);
      return () => {
        stopped = true;
        clearTimeout(timer);
      };
    },
  };
}
