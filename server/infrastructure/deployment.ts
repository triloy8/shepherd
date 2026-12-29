import type { DeploymentPort } from "../ports/deployment.js";
import { randomUUID } from "node:crypto";
import { readFile, writeFile, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { promisify, stripVTControlCharacters } from "node:util";
import { execFile } from "node:child_process";
import path from "node:path";

const execFileAsync = promisify(execFile);

export const DEFAULT_DEPLOYMENT_COMMAND_TIMEOUT_MS = 30 * 60 * 1000;

export type DeploymentCommandResult = {
  stdout: string;
  stderr: string;
};

export type DeploymentCommandOptions = {
  cwd: string;
  timeoutMs: number;
  environment?: Record<string, string | undefined>;
};

export type DeploymentCommandRunner = (
  executable: string,
  args: string[],
  options: DeploymentCommandOptions,
) => Promise<DeploymentCommandResult>;

export type LocalDeploymentOptions = {
  projectDir?: string;
  runCommand?: DeploymentCommandRunner;
  commandTimeoutMs?: number;
  environment?: Record<string, string | undefined>;
};

function formatCommandError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const details = error as Error & { stderr?: string; stdout?: string };
  const output = [details.stderr?.trim(), details.stdout?.trim()].filter(Boolean).join("\n");
  if (!output) return error.message;
  // execFile includes stderr in Error.message already. Keep the command heading
  // once, then both output streams, with actionable failure lines first.
  const heading = error.message.split("\n", 1)[0];
  const cleanOutput = stripVTControlCharacters(output);
  const lines = cleanOutput.split("\n");
  const failedTests = lines.filter((line) => /^\s*\(fail\)/.test(line));
  // Passing failure-path tests may intentionally log "error:". Prefer the
  // runner's failure records; retain all diagnostics in the full output below.
  const failures = [...new Set(failedTests.length ? failedTests : lines.filter((line) =>
    /^\s*error:|timed out/i.test(line),
  ))].slice(0, 12);
  return [heading, ...(failures.length ? ["Failure summary:", ...failures, "", "Command output:"] : []), cleanOutput].join("\n");
}

async function defaultCommandRunner(
  executable: string,
  args: string[],
  options: DeploymentCommandOptions,
): Promise<DeploymentCommandResult> {
  const result = await execFileAsync(executable, args, {
    cwd: options.cwd,
    env: options.environment ?? process.env,
    timeout: options.timeoutMs,
    killSignal: "SIGTERM",
    maxBuffer: 1024 * 1024 * 20,
  });
  return {
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

export class LocalDeployment implements DeploymentPort {
  private readonly projectDir: string;
  private readonly runCommand: DeploymentCommandRunner;
  private readonly commandTimeoutMs: number;
  private readonly environment?: Record<string, string | undefined>;

  constructor(options: LocalDeploymentOptions = {}) {
    this.projectDir = options.projectDir ?? process.cwd();
    this.runCommand = options.runCommand ?? defaultCommandRunner;
    this.commandTimeoutMs = options.commandTimeoutMs ?? DEFAULT_DEPLOYMENT_COMMAND_TIMEOUT_MS;
    this.environment = options.environment;
    if (!Number.isFinite(this.commandTimeoutMs) || this.commandTimeoutMs <= 0) {
      throw new Error("Deployment command timeout must be a positive number.");
    }
  }

  private boot?: Promise<string | null>;
  private historyFile?: string;

  // Capture the running revision at startup, independently of later checkouts.
  runningCommit(): Promise<string | null> {
    return this.boot ??= execFileAsync("git", ["rev-parse", "--absolute-git-dir", "HEAD"], { cwd: this.projectDir, timeout: 5000 })
      .then(({ stdout }) => {
        const [directory, commit] = stdout.trimEnd().split("\n");
        if (!directory || !path.isAbsolute(directory) || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) return null;
        this.historyFile = path.join(directory, "shepherd-rollback");
        return commit;
      }, () => null);
  }

  // Keep the pair outside the checkout, scoped to this worktree. Only a
  // revision that actually ran here may become the previous deployment.
  async recordDeployment(previous: string, deployed: string) {
    const running = await this.boot;
    if (!this.historyFile) return;
    if (previous !== running) {
      await rm(this.historyFile, { force: true });
      return;
    }
    const temp = this.historyFile + "." + randomUUID();
    try {
      await writeFile(temp, JSON.stringify({ previous, deployed }), { flag: "wx", mode: 0o600 });
      await rename(temp, this.historyFile);
    } finally { await rm(temp, { force: true }); }
  }

  async rollbackCommit(checkout: string) {
    await this.boot;
    if (!this.historyFile) return null;
    try {
      const { previous, deployed } = JSON.parse(await readFile(this.historyFile, "utf8"));
      if (deployed !== checkout || previous === checkout || typeof previous !== "string" ||
          !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(previous)) return null;
      const resolved = await this.git(["rev-parse", "--verify", previous + "^{commit}"]);
      return resolved.trim() === previous ? previous : null;
    } catch { return null; }
  }

  async checkBranch(branch: string) {
    await this.git(["check-ref-format", "--branch", branch]);
  }

  async hasLocalChanges() {
    const status = await this.git(["status", "--porcelain", "--untracked-files=all"]);
    return Boolean(status.trim());
  }

  currentCommit() {
    return this.readCommit("HEAD");
  }

  async matchingRemoteRefs(commit: string) {
    const refs = await this.git([
      "for-each-ref", "--format=%(refname:short)", "--points-at", commit, "refs/remotes/origin",
    ]);
    return refs.split(/\r?\n/).map(ref => ref.trim()).filter(ref => ref && ref !== "origin/HEAD").sort();
  }

  async fetchBranch(branch: string) {
    await this.git([
      "fetch",
      "--quiet",
      "--no-tags",
      "origin",
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`,
    ]);
    return this.readCommit("FETCH_HEAD");
  }

  async checkServiceSupport(commit: string) {
    for (const file of ["supervisor.sh", "common.sh", "manage.sh"]) {
      await this.git(["cat-file", "-e", commit + ":deploy/service/" + file]);
    }
  }

  async checkout(commit: string) {
    await this.git(["checkout", "--quiet", "--detach", commit]);
  }

  async validate({ buildUi, supervised }: { buildUi: boolean; supervised: boolean }) {
    await this.run("bun", ["install", "--frozen-lockfile"]);
    await this.run("bun", ["run", buildUi ? "check" : "check:server"]);
    await this.run("bun", ["run", "check:config", ...(supervised ? ["--fleet", "--supervised"] : [])]);
    await this.run("bun", ["test", "--timeout", "30000"]);
  }

  async rebuild(buildUi: boolean) {
    await this.run("bun", ["install", "--frozen-lockfile"]);
    await this.run("bun", ["run", buildUi ? "build" : "build:server"]);
  }

  async requiresUiBuild(previousCommit: string, deployedCommit: string): Promise<boolean> {
    if (!existsSync(path.join(this.projectDir, "ui", "dist", "index.html"))) return true;
    // An explicit redeploy of the current commit must repair stale or incomplete UI assets.
    if (previousCommit === deployedCommit) return true;
    try {
      const diff = await this.git(["diff", "--name-only", previousCommit, deployedCommit, "--", "ui", "shared", "package.json", "bun.lock"]);
      return diff.trim().length > 0;
    } catch {
      return true;
    }
  }

  private async readCommit(ref: string): Promise<string> {
    const output = await this.git(["rev-parse", ref]);
    const commit = output.trim();
    if (!commit) {
      throw new Error(`Unable to resolve Git commit ${ref}.`);
    }
    return commit;
  }

  private async git(args: string[]): Promise<string> {
    return (await this.run("git", args)).stdout;
  }

  private async run(executable: string, args: string[]): Promise<DeploymentCommandResult> {
    try {
      return await this.runCommand(executable, args, {
        cwd: this.projectDir,
        timeoutMs: this.commandTimeoutMs,
        environment: this.environment,
      });
    } catch (error) {
      throw new Error(formatCommandError(error), { cause: error });
    }
  }
}
