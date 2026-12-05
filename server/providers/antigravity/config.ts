import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { ProviderUnavailableError } from "../../ports/provider_session.js";

export const profileName = "shepherd";
export const profileFile = join(".gemini", "config", "agents", `${profileName}.md`);

export const profileContents = `---
name: shepherd
description: A coding agent for Shepherd-managed workspaces.
mainAgent: true
subagent: false
excludeDefaultComponents: true
tools:
  - read_file
  - edit_file
  - write_file
  - run_command
---

Follow the workspace instructions and any role guidance supplied by Shepherd. Work independently by default. When parallel agent work is requested, use Shepherd Swarm if its tools are available. Keep changes in the workspace unless the user asks you to stage, commit, push, or open a pull request. Keep agent attribution out of commits and pull requests.
`;

export const defaultModel = "gemini-4-neon";
export const defaultEffort = "medium";

export interface AntigravityConfig {
  executable: string;
  home: string;
  env: NodeJS.ProcessEnv;
  defaultModel: string;
  defaultEffort: string;
  explicitModel?: boolean;
  explicitEffort?: boolean;
}

export function antigravityConfig(environment: NodeJS.ProcessEnv = process.env): AntigravityConfig {
  const home = homedir();
  const executable = environment.AGY_EXECUTABLE?.trim() || join(home, ".local", "bin", "agy");
  if (!isAbsolute(executable)) throw new Error("AGY_EXECUTABLE must be an absolute path.");
  const configuredModel = environment.AGY_MODEL?.trim();
  const configuredEffort = environment.AGY_EFFORT?.trim();
  const env = Object.fromEntries(Object.entries(environment).filter(([key]) =>
    ["HOME", "USER", "LOGNAME", "PATH", "SHELL", "TERM", "LANG", "TZ", "TMPDIR", "DBUS_SESSION_BUS_ADDRESS",
      "XDG_RUNTIME_DIR", "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "SSH_CONNECTION",
      "SSL_CERT_FILE", "SSL_CERT_DIR"].includes(key) || key.startsWith("LC_")));
  return {
    executable, home, env: { ...env, HOME: home },
    defaultModel: configuredModel || defaultModel,
    defaultEffort: configuredEffort || defaultEffort,
    explicitModel: Boolean(configuredModel),
    explicitEffort: Boolean(configuredEffort),
  };
}

/** A missing or shadowed profile could change the native tool set. */
export function assertProfile(home: string, cwd?: string): void {
  const path = join(home, profileFile);
  if (!existsSync(path) || readFileSync(path, "utf8") !== profileContents) {
    throw new ProviderUnavailableError(`The Antigravity profile at ${path} differs from the profile Shepherd expects.`);
  }
  if (!cwd) return;
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    for (const scope of [".agents", ".agent", ".gemini", ".gemini/config"]) {
      const agents = join(dir, scope, "agents");
      const candidate = join(agents, `${profileName}.md`);
      if ((candidate !== path && existsSync(candidate)) || existsSync(join(agents, profileName, "agent.md"))) {
        throw new ProviderUnavailableError("Workspace defines a conflicting Shepherd Antigravity agent.");
      }
    }
    if (dirname(dir) === dir) break;
  }
}

export function prepareProfile(home: string): void {
  const path = join(home, profileFile);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    try { writeFileSync(path, profileContents, { flag: "wx", mode: 0o600 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  }
  assertProfile(home);
}
