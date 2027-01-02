import { expect, test } from "bun:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const root = resolve(import.meta.dir, "..");

test.skipIf(process.platform !== "linux")("shared supervisor recovers after a crash and a requested restart and excludes duplicates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shepherd-worker-"));
  const env = { ...process.env, PATH: dir + ":" + process.env.PATH, XDG_STATE_HOME: dir, SHEPHERD_LOG_DIR: dir };
  const args = ["bash", join(root, "deploy/service/supervisor.sh")];
  const starts = join(dir, "starts");
  await writeFile(join(dir, "bun"), `#!/bin/bash
echo "$*" >> "$XDG_STATE_HOME/starts"
case $(wc -l < "$XDG_STATE_HOME/starts") in
  1) exit 1 ;;
  2) exit 0 ;;
  *) exec /bin/sleep 15 ;;
esac
`, { mode: 0o700 });
  await writeFile(join(dir, "sleep"), "#!/bin/bash\nexec /bin/sleep 0.1\n", { mode: 0o700 });
  const worker = Bun.spawn(args, { env });
  try {
    for (let i = 0; i < 100; i++) {
      if ((await readFile(starts, "utf8").catch(() => "")).trim().split("\n").length === 3) break;
      await Bun.sleep(25);
    }
    expect(await readFile(starts, "utf8")).toBe("run server/main.ts --fleet --supervised\n".repeat(3));
    const duplicate = Bun.spawn(args, { env, stderr: "pipe" });
    expect(await duplicate.exited).toBe(1);
    expect(await new Response(duplicate.stderr).text()).toContain("already running");
    const log = await readFile(join(dir, "shepherd.log"), "utf8");
    expect(log).toContain("Shepherd exited (1)");
    expect(log).toContain("Shepherd exited (0)");
  } finally {
    worker.kill("SIGTERM");
    await worker.exited;
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "linux")("the same supervised launch selects either Fleet role", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shepherd-worker-role-"));
  try {
    const cli = join(dir, "tailscale");
    for (const [name, role] of [["shepherd-host", "hub"], ["shepherd-laptop", "node"]]) {
      await writeFile(cli, `#!/bin/bash
echo '{"BackendState":"Running","MagicDNSSuffix":"example.ts.net","Self":{"ID":"self","DNSName":"${name}.example.ts.net.","UserID":123,"Online":true,"InNetworkMap":true,"TailscaleIPs":["100.65.0.1"]}}'
`, { mode: 0o700 });
      const managed = Bun.spawn([process.execPath, join(root, "server/main.ts"), "--supervised", "--check-config"], {
        cwd: dir, env: { HOME: dir, PATH: process.env.PATH, SHEPHERD_TAILSCALE_BIN: cli, SHEPHERD_SURFACES: "web" }, stdout: "pipe",
      });
      expect(await managed.exited).toBe(0);
      expect(await new Response(managed.stdout).text()).toContain(`Fleet ${role} ${name}`);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 15000);

const tmux = Bun.which("tmux");
test.skipIf(process.platform !== "linux" || !tmux)("tmux service starts once, stops only its own pane and preserves logs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shepherd-service-"));
  const socket = join(dir, "test.sock");
  const env = {
    HOME: dir, PATH: dir + ":" + process.env.PATH, XDG_STATE_HOME: dir,
    SHEPHERD_LOG_DIR: dir, SHEPHERD_TMUX_SESSION: "isolated",
  };
  function session(...args: string[]) {
    return Bun.spawnSync([tmux!, "-f", "/dev/null", "-S", socket, ...args], { env });
  }
  async function run(action: string, extra = {}, checkout = root) {
    const proc = Bun.spawn(["bash", join(checkout, "deploy/service/manage.sh"), action], {
      env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe",
    });
    const output = await new Response(proc.stdout).text();
    const errors = await new Response(proc.stderr).text();
    if (await proc.exited) throw new Error(errors);
    return output;
  }
  try {
    await writeFile(join(dir, "tmux"), `#!/bin/bash
exec "${tmux}" -f /dev/null -S "$HOME/test.sock" "$@"
`, { mode: 0o700 });
    await writeFile(join(dir, "bun"), `#!/bin/bash
if [[ "$*" == *--check-config* ]]; then echo 'Fleet node shepherd-laptop'; exit; fi
echo 'starting worker'
exec /bin/sleep 30
`, { mode: 0o700 });
    expect(session("new-session", "-d", "-s", "isolated", "sleep 30").exitCode).toBe(0);
    for (const action of ["run", "stop"]) await expect(run(action)).rejects.toThrow("unmanaged");
    expect(session("rename-session", "-t", "isolated", "other").exitCode).toBe(0);
    await expect(run("status")).rejects.toThrow("stopped");
    const start = await run("run", { WSL_DISTRO_NAME: "Ubuntu" });
    expect(start).toContain("Fleet node shepherd-laptop");
    const status = await run("status");
    expect(status).toContain("running in tmux");
    expect(start).toContain(status);
    const other = join(dir, "other checkout");
    await cp(join(root, "deploy/service"), join(other, "deploy/service"), { recursive: true });
    await expect(run("stop", {}, other)).rejects.toThrow("Another checkout");
    await expect(run("stop", { SHEPHERD_TMUX_SESSION: "missing" })).rejects.toThrow("outside tmux");
    expect(await run("run", { TERMUX_VERSION: "test" })).toBe(status);
    for (let i = 0; i < 100; i++) {
      if ((await readFile(join(dir, "shepherd.log"), "utf8").catch(() => "")).includes("starting worker")) break;
      await Bun.sleep(25);
    }
    expect(await run("stop")).toContain("stopped");
    expect(await run("stop")).toContain("stopped");
    expect((await run("logs")).match(/starting worker/g)).toHaveLength(1);
    expect(session("has-session", "-t", "=other").exitCode).toBe(0);
    expect(await run("run")).toContain("running in tmux");
    await run("stop");
  } finally {
    session("kill-server");
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);

test.skipIf(process.platform !== "linux")("explicit stop reaps an unresponsive child and releases the service lock", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shepherd-stuck-"));
  const env = { ...process.env, PATH: dir + ":" + process.env.PATH, XDG_STATE_HOME: dir, SHEPHERD_LOG_DIR: dir };
  await writeFile(join(dir, "bun"), `#!/bin/bash
trap '' TERM
echo $$ > "$XDG_STATE_HOME/child"
exec /bin/sleep 15
`, { mode: 0o700 });
  await writeFile(join(dir, "sleep"), "#!/bin/bash\nexit 0\n", { mode: 0o700 });
  const worker = Bun.spawn(["bash", join(root, "deploy/service/supervisor.sh")], { env });
  try {
    let child = 0;
    for (let i = 0; i < 80 && !child; i++) {
      await Bun.sleep(20);
      child = Number(await readFile(join(dir, "child"), "utf8").catch(() => ""));
    }
    expect(child).toBeGreaterThan(1);
    worker.kill("SIGTERM");
    expect(await Promise.race([worker.exited, Bun.sleep(3000).then(() => "stuck")])).toBe(0);
    expect(() => process.kill(child, 0)).toThrow();
    expect(await readFile(join(dir, "shepherd.log"), "utf8")).toContain("ignored TERM");
    expect(await Bun.file(join(dir, "shepherd-service/supervisor.pid")).exists()).toBe(false);
  } finally {
    if (worker.exitCode === null) worker.kill();
    await worker.exited;
    await rm(dir, { recursive: true, force: true });
  }
});
