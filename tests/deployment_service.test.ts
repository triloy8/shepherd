import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  DEFAULT_DEPLOYMENT_COMMAND_TIMEOUT_MS,
  LocalDeployment,
  type LocalDeploymentOptions,
  type DeploymentCommandRunner,
} from "../server/infrastructure/deployment.js";
import { DeploymentService } from "../server/core/lifecycle/deployment_service.js";

function makeService({ serviceRole, ...options }: LocalDeploymentOptions & { serviceRole?: "hub" | "node" }) {
  return new DeploymentService(new LocalDeployment(options), serviceRole);
}

function makeRunner(options?: {
  status?: string;
  previousCommit?: string;
  deployedCommit?: string;
  failCommand?: string;
  remoteRefs?: string;
  uiDiff?: string;
}) {
  const calls: string[] = [];
  const timeoutValues: number[] = [];
  const environments: Array<Record<string, string | undefined> | undefined> = [];
  const previousCommit = options?.previousCommit ?? "1111111111111111111111111111111111111111";
  const deployedCommit = options?.deployedCommit ?? "2222222222222222222222222222222222222222";
  let checkout = previousCommit;

  const runCommand: DeploymentCommandRunner = async (executable, args, commandOptions) => {
    const command = [executable, ...args].join(" ");
    calls.push(command);
    timeoutValues.push(commandOptions.timeoutMs);
    environments.push(commandOptions.environment);

    if (command === "git status --porcelain --untracked-files=all") {
      return { stdout: options?.status ?? "", stderr: "" };
    }
    if (command === "git rev-parse HEAD") {
      return { stdout: `${checkout}\n`, stderr: "" };
    }
    if (command === "git rev-parse FETCH_HEAD") {
      return { stdout: `${deployedCommit}\n`, stderr: "" };
    }
    if (command.startsWith("git for-each-ref ")) {
      return { stdout: options?.remoteRefs ?? "", stderr: "" };
    }
    if (command.startsWith("git diff --name-only ")) {
      return { stdout: options?.uiDiff ?? "", stderr: "" };
    }
    if (executable === "git" && args[0] === "checkout") {
      checkout = args.at(-1) ?? checkout;
      return { stdout: "", stderr: "" };
    }
    if (options?.failCommand && command === options.failCommand) {
      const error = new Error(`${command} failed`) as Error & { stderr: string };
      error.stderr = "validation output";
      throw error;
    }
    return { stdout: "", stderr: "" };
  };

  return {
    calls,
    timeoutValues,
    environments,
    runCommand,
    getCheckout: () => checkout,
  };
}

describe("DeploymentService", () => {
  test("checks out and validates the latest origin/main commit", async () => {
    const runner = makeRunner();
    const service = makeService({
      projectDir: "/srv/shepherd",
      runCommand: runner.runCommand,
    });

    await expect(service.deploy()).resolves.toEqual({
      previousCommit: "1111111111111111111111111111111111111111",
      deployedCommit: "2222222222222222222222222222222222222222",
      changed: true,
      target: { kind: "main" },
    });
    expect(runner.calls).toEqual([
      "git status --porcelain --untracked-files=all",
      "git rev-parse HEAD",
      "git fetch --quiet --no-tags origin +refs/heads/main:refs/remotes/origin/main",
      "git rev-parse FETCH_HEAD",
      "git checkout --quiet --detach 2222222222222222222222222222222222222222",
      "bun install --frozen-lockfile",
      "bun run check",
      "bun run check:config",
      "bun test --timeout 30000",
    ]);
    expect(new Set(runner.timeoutValues)).toEqual(
      new Set([DEFAULT_DEPLOYMENT_COMMAND_TIMEOUT_MS]),
    );
  });

  test("refuses to deploy over a dirty checkout", async () => {
    const runner = makeRunner({ status: " M server/adapters/discord/bot.ts\n" });
    const service = makeService({
      runCommand: runner.runCommand,
    });

    await expect(service.deploy()).rejects.toThrow("deployed checkout has local changes");
    expect(runner.calls).toEqual(["git status --porcelain --untracked-files=all"]);
  });

  test("validates and restarts even when main is already checked out", async () => {
    const commit = "1111111111111111111111111111111111111111";
    const runner = makeRunner({ deployedCommit: commit });
    const service = makeService({
      projectDir: "/srv/shepherd",
      runCommand: runner.runCommand,
    });

    await expect(service.deploy()).resolves.toEqual({
      previousCommit: commit,
      deployedCommit: commit,
      changed: false,
      target: { kind: "main" },
    });
    expect(runner.calls).not.toContain(`git checkout --quiet --detach ${commit}`);
    expect(runner.calls.slice(-4)).toEqual([
      "bun install --frozen-lockfile",
      "bun run check",
      "bun run check:config",
      "bun test --timeout 30000",
    ]);
  });

  test("restores source, dependencies and generated assets when validation fails", async () => {
    const runner = makeRunner({ failCommand: "bun run check" });
    const service = makeService({
      projectDir: "/srv/shepherd",
      runCommand: runner.runCommand,
    });

    await expect(service.deploy()).rejects.toThrow(
      "restored 1111111111111111111111111111111111111111",
    );
    expect(runner.getCheckout()).toBe("1111111111111111111111111111111111111111");
    expect(runner.calls.slice(-3)).toEqual([
      "git checkout --quiet --detach 1111111111111111111111111111111111111111",
      "bun install --frozen-lockfile",
      "bun run build",
    ]);
  });

  test("passes a configured timeout to every deployment command", async () => {
    const runner = makeRunner();
    const service = makeService({
      runCommand: runner.runCommand,
      commandTimeoutMs: 45 * 60 * 1000,
    });

    await service.deploy();

    expect(new Set(runner.timeoutValues)).toEqual(new Set([45 * 60 * 1000]));
  });

  test("passes the composed child environment to every deployment command", async () => {
    const environment = { PATH: "/bin", SHEPHERD_SURFACES: undefined, DISCORD_BOT_TOKEN: "explicit" };
    const runner = makeRunner();
    const service = makeService({ runCommand: runner.runCommand, environment });

    await service.deploy();

    expect(runner.environments).toHaveLength(runner.calls.length);
    expect(runner.environments.every(value => value === environment)).toBe(true);
  });

  test("rejects invalid deployment command timeouts", () => {
    expect(() => makeService({ commandTimeoutMs: 0 })).toThrow(
      "Deployment command timeout must be a positive number.",
    );
  });

  test("validates, fetches, and checks out an exact preview branch", async () => {
    const runner = makeRunner();
    const service = makeService({
      runCommand: runner.runCommand,
    });

    await expect(service.deploy({ kind: "branch", branch: "feat/user-test" })).resolves.toEqual({
      previousCommit: "1111111111111111111111111111111111111111",
      deployedCommit: "2222222222222222222222222222222222222222",
      changed: true,
      target: { kind: "branch", branch: "feat/user-test" },
    });
    expect(runner.calls.slice(0, 5)).toEqual([
      "git check-ref-format --branch feat/user-test",
      "git status --porcelain --untracked-files=all",
      "git rev-parse HEAD",
      "git fetch --quiet --no-tags origin +refs/heads/feat/user-test:refs/remotes/origin/feat/user-test",
      "git rev-parse FETCH_HEAD",
    ]);
  });

  test("rejects an invalid preview branch before touching the checkout", async () => {
    const runner = makeRunner({ failCommand: "git check-ref-format --branch invalid..branch" });
    const service = makeService({
      runCommand: runner.runCommand,
    });

    await expect(service.deploy({ kind: "branch", branch: "invalid..branch" })).rejects.toThrow(
      "Invalid deployment branch: invalid..branch",
    );
    expect(runner.calls).toEqual(["git check-ref-format --branch invalid..branch"]);
  });

  test("derives matching remote refs from Git without deployment metadata", async () => {
    const runner = makeRunner({
      remoteRefs: "origin/feat/user-test\norigin/HEAD\norigin/main\n",
    });
    const service = makeService({ runCommand: runner.runCommand });

    await expect(service.readStatus()).resolves.toEqual({
      deployedCommit: "1111111111111111111111111111111111111111",
      matchingRemoteRefs: ["origin/feat/user-test", "origin/main"],
      deploymentInProgress: false,
    });
    expect(runner.calls).toEqual([
      "git rev-parse HEAD",
      "git for-each-ref --format=%(refname:short) --points-at 1111111111111111111111111111111111111111 refs/remotes/origin",
    ]);
  });

});

test("deployment diagnostics prioritize failures and retain both streams without execFile duplication", async () => {
  const runner = makeRunner();
  const output = "error: expected fixture failure\n(pass) fine\n\u001b[31m(fail) failing test\u001b[0m\nerror: timed out\n";
  const service = makeService({ projectDir: "/srv/shepherd", runCommand: async (exe, args, options) => {
    if (exe === "bun" && args[0] === "test") {
      throw Object.assign(new Error(`Command failed: bun test\n${output}`), { stderr: output, stdout: "stdout-marker" });
    }
    return runner.runCommand(exe, args, options);
  } });
  let message = "";
  try { await service.deploy(); } catch (error) { message = (error as Error).message; }
  expect(message).toContain("restored");
  expect(message).toContain("stdout-marker");
  const summary = message.split("Failure summary:")[1]!.split("Command output:")[0]!;
  expect(summary).toContain("(fail) failing test");
  expect(summary).not.toContain("expected fixture failure");
  expect(message).toContain("error: expected fixture failure");
  expect(message).not.toContain("\u001b");
  expect(message.indexOf("(fail) failing test")).toBeLessThan(message.indexOf("(pass) fine"));
  expect(message.match(/\(pass\) fine/g)).toHaveLength(1);
  expect(runner.getCheckout()).toBe("1111111111111111111111111111111111111111");
});

test("invalid selected surface configuration rolls back before tests or restart", async () => {
  const runner = makeRunner({ failCommand: "bun run check:config" });
  const service = makeService({ runCommand: runner.runCommand });
  await expect(service.deploy()).rejects.toThrow("restored 1111111111111111111111111111111111111111");
  expect(runner.getCheckout()).toBe("1111111111111111111111111111111111111111");
  expect(runner.calls).not.toContain("bun test --timeout 30000");
});

test("rollback reports artifact rebuild failure instead of claiming restoration succeeded", async () => {
  const runner = makeRunner({ failCommand: "bun run check" });
  const service = makeService({ projectDir: "/srv/shepherd", runCommand: async (command, args, options) => {
    if (command === "bun" && args.join(" ") === "run build") throw new Error("asset rebuild failed");
    return runner.runCommand(command, args, options);
  } });
  await expect(service.deploy()).rejects.toThrow("Automatic rollback");
});

test("skips UI rebuild during deploy when ui/dist exists and UI inputs did not change", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "shepherd-deploy-ui-skip-"));
  try {
    mkdirSync(path.join(dir, "ui", "dist"), { recursive: true });
    writeFileSync(path.join(dir, "ui", "dist", "index.html"), "<!doctype html>");

    const redeploy = makeRunner({ previousCommit: "a".repeat(40), deployedCommit: "a".repeat(40) });
    await makeService({ projectDir: dir, runCommand: redeploy.runCommand }).deploy();
    expect(redeploy.calls).toContain("bun run check");
    expect(redeploy.calls).not.toContain("bun run check:server");

    const unchanged = makeRunner({ uiDiff: "" });
    await makeService({ projectDir: dir, runCommand: unchanged.runCommand }).deploy();
    expect(unchanged.calls).toContain("bun run check:server");
    expect(unchanged.calls).not.toContain("bun run check");

    const touched = makeRunner({ uiDiff: "ui/src/App.tsx\n" });
    await makeService({ projectDir: dir, runCommand: touched.runCommand }).deploy();
    expect(touched.calls).toContain("bun run check");
    expect(touched.calls).not.toContain("bun run check:server");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("service deployments build UI only on the hub and reject unsupported targets before checkout", async () => {
  const valid = makeRunner();
  await makeService({ serviceRole: "node", runCommand: valid.runCommand }).deploy();
  expect(valid.calls).toContain("bun run check:server");
  expect(valid.calls).toContain("bun run check:config --fleet --supervised");
  const hub = makeRunner({ uiDiff: "ui/src/App.tsx" });
  await makeService({ serviceRole: "hub", runCommand: hub.runCommand }).deploy();
  expect(hub.calls).toContain("bun run check");
  expect(hub.calls).toContain("bun run check:config --fleet --supervised");
  for (const file of ["supervisor.sh", "manage.sh"]) {
    const unsupported = makeRunner({ failCommand: "git cat-file -e " + "2".repeat(40) + ":deploy/service/" + file });
    await expect(makeService({ serviceRole: "node", runCommand: unsupported.runCommand }).deploy())
      .rejects.toThrow("does not support the Shepherd service");
    expect(unsupported.calls.some(command => command.startsWith("git checkout"))).toBe(false);
  }
});

test("worker rollback uses only the deployment port and never requests UI work", async () => {
  const events: string[] = [];
  const service = new DeploymentService({
    async checkBranch() { throw Error("unexpected branch check"); },
    async hasLocalChanges() { return false; },
    async currentCommit() { return "before"; },
    async matchingRemoteRefs() { return []; },
    async fetchBranch(branch) { events.push("fetch " + branch); return "after"; },
    async checkServiceSupport(commit) { events.push("support " + commit); },
    async requiresUiBuild() { throw Error("unexpected UI check"); },
    async checkout(commit) { events.push("checkout " + commit); },
    async validate({ buildUi, supervised }) {
      events.push(`validate ui=${buildUi} supervised=${supervised}`);
      throw Error("validation failed");
    },
    async rebuild(buildUi) { events.push("rebuild ui=" + buildUi); },
  }, "node");
  await expect(service.deploy()).rejects.toThrow("restored before");
  expect(events).toEqual([
    "fetch main", "support after", "checkout after", "validate ui=false supervised=true",
    "checkout before", "rebuild ui=false",
  ]);
  expect(service.isDeploymentInProgress()).toBe(false);
});

test("rollback revalidates the recorded pair without fetching and restores the current revision on failure", async () => {
  const events: string[] = [];
  let checkout = "current";
  let fail = true;
  const service = new DeploymentService({
    async checkBranch() { throw Error("unexpected branch"); },
    async hasLocalChanges() { return false; },
    async currentCommit() { return checkout; },
    async matchingRemoteRefs() { return []; },
    async rollbackCommit(commit) { return commit === "current" ? "previous" : null; },
    async recordDeployment(before, after) { events.push("record " + before + " " + after); },
    async fetchBranch() { throw Error("unexpected fetch"); },
    async checkServiceSupport(commit) { events.push("support " + commit); },
    async requiresUiBuild() { return true; },
    async checkout(commit) { events.push("checkout " + commit); checkout = commit; },
    async validate({ buildUi, supervised }) {
      events.push("validate " + buildUi + " " + supervised);
      if (fail) throw Error("validation failed");
    },
    async rebuild(buildUi) { events.push("rebuild " + buildUi); },
  }, "hub");
  const target = { kind: "rollback", checkout: "current", commit: "previous" } as const;
  expect((await service.readStatus()).rollbackCommit).toBe("previous");
  await expect(service.deploy({ ...target, checkout: "stale" })).rejects.toThrow("unavailable or changed");
  await expect(service.deploy({ ...target, commit: "arbitrary" })).rejects.toThrow("unavailable or changed");
  expect(events).toEqual([]);
  await expect(service.deploy(target)).rejects.toThrow("restored current");
  expect(events.splice(0)).toEqual(["support previous", "checkout previous", "validate true true", "checkout current", "rebuild true"]);
  fail = false;
  expect((await service.deploy(target)).deployedCommit).toBe("previous");
  expect(events).toEqual(["support previous", "checkout previous", "validate true true", "record current previous"]);
  await expect(service.deploy(target)).rejects.toThrow("unavailable or changed");
});

test("only the running revision is retained for rollback across service instances", async () => {
  const projectDir = mkdtempSync(path.join(tmpdir(), "shepherd-rollback-"));
  const metadata = path.join(projectDir, ".git");
  const boot = "1".repeat(40), next = "2".repeat(40);
  const local = () => new LocalDeployment({ projectDir, runCommand: async (_, args) => {
    expect(args).toEqual(["rev-parse", "--verify", boot + "^{commit}"]);
    return { stdout: boot, stderr: "" };
  } });
  try {
    mkdirSync(path.join(metadata, "objects"), { recursive: true });
    mkdirSync(path.join(metadata, "refs"));
    writeFileSync(path.join(metadata, "HEAD"), boot + "\n");
    const initial = local();
    expect(await initial.runningCommit()).toBe(boot);
    await initial.recordDeployment(boot, next);
    writeFileSync(path.join(metadata, "HEAD"), next + "\n");
    const restarted = local();
    expect(await restarted.runningCommit()).toBe(next);
    expect(await restarted.rollbackCommit(next)).toBe(boot);
    expect(await restarted.rollbackCommit(boot)).toBeNull();
    await restarted.recordDeployment(boot, next);
    expect(await restarted.rollbackCommit(next)).toBeNull();
    writeFileSync(path.join(metadata, "shepherd-rollback"), "invalid");
    expect(await restarted.rollbackCommit(next)).toBeNull();
  } finally { rmSync(projectDir, { recursive: true, force: true }); }
});
