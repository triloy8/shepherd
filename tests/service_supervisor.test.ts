import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const root = resolve(import.meta.dir, "..");

test.skipIf(process.platform !== "linux")("shared supervisor recovers after a crash and a requested restart and excludes duplicates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shepherd-worker-"));
  const env = { ...process.env, PATH: dir + ":" + process.env.PATH, XDG_STATE_HOME: dir, SHEPHERD_LOG_DIR: dir };
  const args = ["bash", join(root, "deploy/service/run.sh")];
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
echo '{"BackendState":"Running","MagicDNSSuffix":"example.ts.net","Self":{"ID":"self","DNSName":"${name}.example.ts.net.","UserID":123,"Online":true,"TailscaleIPs":["100.65.0.1"]}}'
`, { mode: 0o700 });
      const managed = Bun.spawn([process.execPath, join(root, "server/main.ts"), "--supervised", "--check-config"], {
        cwd: dir, env: { HOME: dir, PATH: process.env.PATH, SHEPHERD_TAILSCALE_BIN: cli, SHEPHERD_SURFACES: "web" }, stdout: "pipe",
      });
      expect(await managed.exited).toBe(0);
      expect(await new Response(managed.stdout).text()).toContain(`Fleet ${role} ${name}`);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 15000);

// Keep all process managers and Tailscale isolated from the machine running the suite.
test.skipIf(process.platform !== "linux")("service commands select the OS launcher, keep Termux boot idempotent and preserve logs", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shepherd-service-"));
  const calls = join(dir, "calls");
  const env = {
    HOME: dir, PATH: dir + ":" + process.env.PATH, XDG_STATE_HOME: dir, XDG_CONFIG_HOME: dir,
    SHEPHERD_LOG_DIR: dir, TERMUX_VERSION: "test", SHEPHERD_TMUX_SESSION: "isolated",
  };
  async function mock(name: string, body: string) {
    await writeFile(join(dir, name), '#!/bin/bash\necho "' + name + ' $*" >> "$HOME/calls"\n' + body + '\n', { mode: 0o700 });
  }
  async function run(action: string, extra = {}) {
    const proc = Bun.spawn(["bash", join(root, "deploy/service/manage.sh"), action], {
      env: { ...env, ...extra }, stdout: "pipe", stderr: "pipe",
    });
    const output = await new Response(proc.stdout).text();
    const errors = await new Response(proc.stderr).text();
    expect(await proc.exited, errors).toBe(0);
    return output;
  }
  try {
    await mock("bun", `if [[ "$*" == *--check-config* ]]; then echo 'Fleet node shepherd-laptop'; exit; fi
echo 'starting worker'
exec /bin/sleep 30`);
    await mock("tmux", '[[ "$1" == has-session ]]');
    await mock("systemctl", "exit 1");
    await mock("powershell.exe", "exit 0");
    await mock("wslpath", 'echo "$2"');
    await expect(run("install")).rejects.toThrow("Stop the old launcher");
    expect(await run("boot")).toContain("not installed");
    const tmux = Bun.which("tmux");
    if (tmux) {
      await mock("tmux", `exec "${tmux}" -f /dev/null -S "$HOME/test.sock" "$@"`);
      try {
        await run("install");
        await run("install");
        await run("boot");
        expect(await run("status")).toContain("running in tmux");
        for (let i = 0; i < 100; i++) {
          if ((await readFile(join(dir, "shepherd.log"), "utf8").catch(() => "")).includes("starting worker")) break;
          await Bun.sleep(25);
        }
        expect(await run("logs")).toContain("starting worker");
        const actions = await readFile(calls, "utf8");
        expect(actions.match(/tmux new-session/g)).toHaveLength(1);
        expect(actions).not.toContain("systemctl");
        Bun.spawnSync([tmux, "-S", join(dir, "test.sock"), "kill-server"]);
        const pid = join(dir, "shepherd-service/supervisor.pid");
        for (let i = 0; i < 100 && await Bun.file(pid).exists(); i++) await Bun.sleep(25);
        expect(await run("boot")).toContain("running in tmux");
        await run("uninstall");
        expect(await run("boot")).toContain("not installed");
        expect(await readFile(join(dir, "shepherd.log"), "utf8")).toContain("starting worker");
      } finally {
        Bun.spawnSync([tmux, "-S", join(dir, "test.sock"), "kill-server"]);
      }
    }
    for (const action of ["install", "status", "uninstall"]) await run(action, { WSL_DISTRO_NAME: "Ubuntu" });
    const wsl = await readFile(calls, "utf8");
    for (const action of ["install", "status", "uninstall"]) expect(wsl).toContain("task.ps1 -Action " + action);
    expect(wsl).toContain("deploy/service/run.sh");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 15000);
