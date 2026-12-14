import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

const root = resolve(import.meta.dir, "..");

test.skipIf(process.platform !== "linux")("worker supervisor recovers after a crash and a requested restart and excludes duplicates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shepherd-worker-"));
  const env = { ...process.env, PATH: dir + ":" + process.env.PATH, XDG_STATE_HOME: dir };
  const args = ["bash", join(root, "deploy/worker/run.sh")];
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
    expect(await readFile(starts, "utf8")).toBe("run server/main.ts --managed-worker\n".repeat(3));
    const duplicate = Bun.spawn(args, { env, stderr: "pipe" });
    expect(await duplicate.exited).toBe(1);
    expect(await new Response(duplicate.stderr).text()).toContain("already running");
    const log = await readFile(join(dir, "shepherd-worker", "worker.log"), "utf8");
    expect(log).toContain("Worker exited (1)");
    expect(log).toContain("Worker exited (0)");
  } finally {
    worker.kill("SIGTERM");
    await worker.exited;
    await rm(dir, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== "linux")("worker installation refuses a hub before registering startup", async () => {
  const dir = await mkdtemp(join(tmpdir(), "shepherd-worker-role-"));
  try {
    const cli = join(dir, "tailscale");
    await writeFile(cli, `#!/bin/bash
echo '{"BackendState":"Running","MagicDNSSuffix":"example.ts.net","Self":{"ID":"hub","DNSName":"shepherd-host.example.ts.net.","UserID":123,"Online":true,"TailscaleIPs":["100.65.0.1"]}}'
`, { mode: 0o700 });
    const check = Bun.spawn([process.execPath, join(root, "server/main.ts"), "--managed-worker", "--check-config"], {
      cwd: dir, env: { HOME: dir, PATH: process.env.PATH, SHEPHERD_TAILSCALE_BIN: cli }, stderr: "pipe",
    });
    expect(await check.exited).toBe(1);
    expect(await new Response(check.stderr).text()).toContain("Refusing to start a hub");
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 15000);
