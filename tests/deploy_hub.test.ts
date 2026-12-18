import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { FleetView } from "../server/ports/fleet.js";
import {
  buildProvisionBundle,
  createProvisionHandler,
  isAuthorizedPeerIp,
  normalizeIp,
  renderBootstrapScript,
  resolveClientIp,
  selectBindAddress,
} from "../deploy/hub/server.js";

function sampleView(peers: FleetView["peers"] = []): FleetView {
  return {
    owner: 42,
    self: {
      id: "hub-1",
      name: "shepherd-host",
      origin: "https://shepherd-host.example.ts.net",
      addresses: ["100.64.0.10", "fd7a:115c:a1e0::10"],
      role: "hub",
    },
    peers,
  };
}

function tempWorkspace() {
  const root = mkdtempSync(path.join(tmpdir(), "shepherd-hub-test-"));
  const projectDir = path.join(root, "shepherd");
  const homeDir = path.join(root, "home");
  mkdirSync(path.join(projectDir, "envs"), { recursive: true });
  mkdirSync(path.join(projectDir, "deploy"), { recursive: true });
  mkdirSync(path.join(homeDir, ".codex"), { recursive: true });
  mkdirSync(path.join(homeDir, ".config", "gh"), { recursive: true });
  mkdirSync(path.join(homeDir, ".agents", "skills", "github"), { recursive: true });
  mkdirSync(path.join(homeDir, ".ssh"), { recursive: true });

  writeFileSync(path.join(projectDir, "envs", "common.env"), "SHEPHERD_POLICY=bypass\nCODEX_MODEL=gpt-6.3-astra\n");
  writeFileSync(
    path.join(projectDir, "deploy", "bootstrap.sh"),
    '#!/usr/bin/env bash\nSHEPHERD_HUB_URL="${SHEPHERD_HUB_URL:-}"\necho "$SHEPHERD_HUB_URL"\n',
  );
  writeFileSync(path.join(homeDir, ".codex", "auth.json"), '{"tokens":{"access":"demo"}}');
  writeFileSync(path.join(homeDir, ".config", "gh", "hosts.yml"), "github.com:\n  user: demo\n");
  writeFileSync(path.join(homeDir, ".agents", "skills", "github", "local.env"), "ALLOWED_REPOS=triloy8/shepherd\n");
  writeFileSync(path.join(homeDir, ".ssh", "id_ed25519"), "SECRET-SSH-KEY");

  return {
    projectDir,
    homeDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

test("normalizeIp handles IPv4, IPv6, and IPv4-mapped IPv6", () => {
  expect(normalizeIp("100.64.0.10")).toBe("100.64.0.10");
  expect(normalizeIp("::ffff:100.64.0.22")).toBe("100.64.0.22");
  expect(normalizeIp("fd7a:115c:a1e0::10")).toBe("fd7a:115c:a1e0::10");
  expect(normalizeIp("not-an-ip")).toBeNull();
  expect(normalizeIp(null)).toBeNull();
});

test("selectBindAddress prefers Tailscale IPv4", () => {
  expect(selectBindAddress(["fd7a:115c:a1e0::10", "100.64.0.10"])).toBe("100.64.0.10");
  expect(selectBindAddress(["fd7a:115c:a1e0::10"])).toBe("fd7a:115c:a1e0::10");
  expect(() => selectBindAddress([])).toThrow();
});

test("isAuthorizedPeerIp allows self and same-owner peers only", () => {
  const view = sampleView([
    {
      id: "peer-1",
      name: "shepherd-phone2",
      origin: "https://shepherd-phone2.example.ts.net",
      addresses: ["100.64.0.22"],
      role: "node",
    },
  ]);
  expect(isAuthorizedPeerIp(view, "100.64.0.10")).toBe(true);
  expect(isAuthorizedPeerIp(view, "100.64.0.22")).toBe(true);
  expect(isAuthorizedPeerIp(view, "100.64.0.99")).toBe(false);
  expect(isAuthorizedPeerIp(view, "192.168.1.5")).toBe(false);
});

test("buildProvisionBundle includes allowlisted files and never leaks unrelated secrets", () => {
  const ws = tempWorkspace();
  try {
    const bundle = buildProvisionBundle({
      projectDir: ws.projectDir,
      homeDir: ws.homeDir,
      skillsRepo: "triloy8/shepherd-skills",
      syncAuth: true,
    });
    expect(bundle.commonEnv).toContain("SHEPHERD_POLICY=bypass");
    expect(bundle.skillsRepo).toBe("triloy8/shepherd-skills");
    expect(bundle.skillsLocalEnv).toContain("ALLOWED_REPOS=triloy8/shepherd");
    expect(bundle.files[".codex/auth.json"]).toContain("demo");
    expect(bundle.files[".config/gh/hosts.yml"]).toContain("github.com");
    expect(Object.keys(bundle.files)).not.toContain(".ssh/id_ed25519");

    const noAuth = buildProvisionBundle({
      projectDir: ws.projectDir,
      homeDir: ws.homeDir,
      skillsRepo: "triloy8/shepherd-skills",
      syncAuth: false,
    });
    expect(Object.keys(noAuth.files)).toEqual([]);
  } finally {
    ws.cleanup();
  }
});

test("renderBootstrapScript injects the hub URL default", () => {
  const rendered = renderBootstrapScript(
    '#!/usr/bin/env bash\nSHEPHERD_HUB_URL="${SHEPHERD_HUB_URL:-}"\n',
    "http://100.64.0.10:8789",
  );
  expect(rendered).toContain('SHEPHERD_HUB_URL="${SHEPHERD_HUB_URL:-http://100.64.0.10:8789}"');
});

test("provision handler enforces Tailscale peer identity and refreshes on miss", async () => {
  const ws = tempWorkspace();
  try {
    let reads = 0;
    const handle = createProvisionHandler({
      projectDir: ws.projectDir,
      homeDir: ws.homeDir,
      hubUrl: "http://100.64.0.10:8789",
      skillsRepo: "triloy8/shepherd-skills",
      syncAuth: true,
      readView: async () => {
        reads++;
        return sampleView(
          reads >= 2
            ? [{
                id: "peer-new",
                name: "shepherd-phone2",
                origin: "https://shepherd-phone2.example.ts.net",
                addresses: ["100.64.0.33"],
                role: "node",
              }]
            : [],
        );
      },
    });

    // Unknown IP is rejected even after refresh.
    const denied = await handle(new Request("http://100.64.0.10:8789/bundle"), "10.0.0.5");
    expect(denied.status).toBe(403);

    // Newly joined peer is authorized on refresh (including IPv4-mapped IPv6).
    const bundleRes = await handle(new Request("http://100.64.0.10:8789/bundle"), "::ffff:100.64.0.33");
    expect(bundleRes.status).toBe(200);
    expect(bundleRes.headers.get("cache-control")).toBe("no-store");
    const payload = await bundleRes.json();
    expect(payload.commonEnv).toContain("SHEPHERD_POLICY=bypass");
    expect(payload.skillsRepo).toBe("triloy8/shepherd-skills");

    // Bootstrap script injects hub URL.
    const scriptRes = await handle(new Request("http://100.64.0.10:8789/bootstrap.sh"), "100.64.0.33");
    expect(scriptRes.status).toBe(200);
    expect(await scriptRes.text()).toContain("http://100.64.0.10:8789");

    // Non-GET requests are rejected.
    const postRes = await handle(new Request("http://100.64.0.10:8789/bundle", { method: "POST" }), "100.64.0.33");
    expect(postRes.status).toBe(405);

    // Loopback with x-forwarded-for (Tailscale Serve in chroot userspace mode) verifies the forwarded peer IP.
    const serveOk = await handle(
      new Request("http://127.0.0.1:8789/health", { headers: { "x-forwarded-for": "100.64.0.33" } }),
      "127.0.0.1",
    );
    expect(serveOk.status).toBe(200);

    const serveDenied = await handle(
      new Request("http://127.0.0.1:8789/health", { headers: { "x-forwarded-for": "10.0.0.99" } }),
      "127.0.0.1",
    );
    expect(serveDenied.status).toBe(403);

    // Direct loopback without x-forwarded-for is trusted locally.
    expect(resolveClientIp(new Request("http://127.0.0.1:8789/health"), "127.0.0.1")).toEqual({
      ip: "127.0.0.1",
      local: true,
    });
  } finally {
    ws.cleanup();
  }
});
