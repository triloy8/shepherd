import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import { ProviderUnavailableError } from "../../ports/provider_session.js";

export type Fields = Record<string, unknown>;
export type RpcId = string | number;

export function fields(value: unknown): Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Fields : {};
}
export const string = (value: unknown) => typeof value === "string" ? value : null;
export const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];

interface Handlers {
  update(params: Fields): void;
  permission(id: RpcId, params: Fields): void;
  closed(): void;
}

interface Pending {
  resolve(result: Fields): void;
  reject(error: Error): void;
  timeout?: ReturnType<typeof setTimeout>;
}

export class AcpProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pending = new Map<number, Pending>();
  private nextId = 0;
  private failure?: Error;

  constructor(command: string, args: string[], env: NodeJS.ProcessEnv, private readonly handlers: Handlers) {
    this.child = spawn(command, args, { env, stdio: "pipe" });
    this.child.stderr.resume();
    this.child.stdin.on("error", () => this.close(new Error("Antigravity ACP input closed.")));
    this.child.on("error", error => this.close(new ProviderUnavailableError(`Could not launch Antigravity CLI: ${error.message}`)));
    this.child.on("close", () => this.close(new Error("Antigravity ACP process exited.")));
    void this.readLines();
  }

  get closed(): boolean { return !!this.failure; }

  request(method: string, params: Fields, timeoutMs = 30_000): Promise<Fields> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timeout = timeoutMs ? setTimeout(() => this.close(new Error(`Antigravity ACP timed out during ${method}.`)), timeoutMs) : undefined;
      this.pending.set(id, { resolve, reject, timeout });
      try { this.send({ id, method, params }); }
      catch (error) { this.close(error as Error); }
    });
  }

  notify(method: string, params: Fields): void { this.send({ method, params }); }
  respond(id: RpcId, result: Fields): void { this.send({ id, result }); }

  close(error = new Error("Antigravity ACP connection closed.")): void {
    if (this.failure) return;
    this.failure = error;
    this.child.stdin.destroy();
    this.child.kill();
    const kill = setTimeout(() => this.child.kill("SIGKILL"), 2000);
    kill.unref();
    this.child.once("close", () => clearTimeout(kill));
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
    this.handlers.closed();
  }

  private send(message: Fields): void {
    if (this.failure) throw this.failure;
    this.child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
  }

  private async readLines(): Promise<void> {
    try {
      for await (const line of createInterface({ input: this.child.stdout, crlfDelay: Infinity })) {
        if (this.failure) return;
        if (!line.trim()) continue;
        this.receive(fields(JSON.parse(line)));
      }
    } catch { this.close(new Error("Antigravity returned invalid ACP data or the adapter could not apply it.")); }
  }

  private receive(message: Fields): void {
    if (message.jsonrpc !== "2.0") throw new Error("Invalid JSON-RPC envelope.");
    const { method, id } = message;
    if (typeof method === "string") {
      if (typeof id === "string" || typeof id === "number") {
        if (method === "session/request_permission") this.handlers.permission(id, fields(message.params));
        else this.send({ id, error: { code: -32601, message: "Client method unavailable." } });
      } else if (method === "session/update") this.handlers.update(fields(message.params));
      return;
    }
    if (typeof id !== "number") return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timeout);
    if (!message.error) {
      pending.resolve(fields(message.result));
      return;
    }
    const error = fields(message.error);
    const detail = (string(error.message) ?? "ACP request failed.").slice(0, 1000);
    pending.reject(error.code === -32000 && /auth/i.test(detail)
      ? new ProviderUnavailableError("Antigravity authentication required. Sign in with agy acp --login on the Shepherd host.")
      : new Error(detail));
  }
}
