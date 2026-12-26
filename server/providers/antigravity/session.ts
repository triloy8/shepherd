import { randomUUID } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ApprovalDecisionRequest } from "../../../shared/protocol/approvals.js";
import { bridgeEvent, type BridgeEventPayloads, type BridgeEventType } from "../../../shared/protocol/events.js";
import type { SkillMetadata, SkillsListing } from "../../../shared/protocol/requests.js";
import type { UserInput } from "../../../shared/protocol/user_input.js";
import { EventBus } from "../../ports/event_bus.js";
import { ProviderApprovalPendingError, ProviderUnavailableError, type ProviderSkillsRequest, type ProviderThreadRequest, type ThreadBootstrapInfo, type ThreadSession, type TurnSettings } from "../../ports/provider_session.js";
import type { ProviderTools } from "../../ports/provider_tools.js";
import { approvalChoices, type NativeApprovalChoice } from "../shared/approval_choices.js";
import { formatSkillsPrompt, loadSkillsCatalog } from "../shared/skills_catalog.js";
import { AcpProcess, fields, list, string, type Fields, type RpcId } from "./acp.js";
import { antigravityCapabilities, bypassProfile } from "./capabilities.js";
import { assertProfile, prepareProfile, profileName, type AntigravityConfig } from "./config.js";
import { AntigravityHistory, type StoredThread } from "./history.js";
import { openMcpBridge, type AcpMcpBridge } from "./mcp_bridge.js";
import { activity, addUsage, configOptions, promptContent, usageBreakdown, type Option } from "./presentation.js";
import { AcpTurn } from "./turn.js";

type Approval = { id: RpcId; replies: Map<string, unknown>; turnId: string };

const MCP_TOOL_HINT = 'Shepherd tools are exposed via the "shepherd" MCP server with wire names "shepherd__<tool>" (for example, call_mcp_tool with ServerName="shepherd" and ToolName="shepherd__swarm_delegate").';

export class AntigravitySession implements ThreadSession {
  readonly capabilities = antigravityCapabilities;
  readonly sessionId = randomUUID();
  readonly eventBus = new EventBus();
  private rpc?: AcpProcess;
  private initialization?: Promise<void>;
  private thread?: StoredThread;
  private active?: AcpTurn;
  private options: Option[] = [];
  private imageInput = false;
  private profile: string | null = null;
  private rpcProfile: string | null = null;
  private closed = false;
  private preparingTurn = false;
  private baselineEffort = new Map<string, string>();
  private approvals = new Map<string, Approval>();
  private completion?: Promise<void>;
  private resolveCompletion?: () => void;
  private mcp?: AcpMcpBridge;
  private contextUsed: number | null = null;
  private availableSkills: SkillMetadata[] = [];
  private stopPromise?: Promise<void>;

  constructor(
    private readonly history: AntigravityHistory,
    private readonly config: AntigravityConfig,
    private readonly tools: ProviderTools,
    private readonly running: Map<string, AntigravitySession>,
    private readonly onStop: () => void,
    private readonly onPlan?: (plan: string | null) => void,
  ) {}

  get threadName() { return this.thread?.name ?? null; }
  get activeHistory() { return this.active?.record; }

  applyName(name: string): void {
    if (!this.thread) return;
    this.thread.name = name;
    this.thread.nameSource = "shepherd";
    this.publish("thread.name.updated", { threadName: name });
  }

  applyArchived(archived: boolean): void {
    if (!this.thread) return;
    this.thread.archived = archived;
  }

  async initialize(): Promise<void> {
    if (this.closed) throw new Error("Antigravity session stopped.");
  }

  private connect(): Promise<void> {
    if (this.closed) return Promise.reject(new Error("Antigravity session stopped."));
    if (this.initialization) return this.initialization;
    prepareProfile(this.config.home);
    const profile = this.profile;
    const rpc = new AcpProcess(this.config.executable,
      ["acp", "--agent", profileName, "--include-default-customizations=false",
        ...(profile === bypassProfile.id ? ["--dangerously-skip-permissions"] : []),
        ...(this.tools.hasTools() ? ["--process-per-session"] : [])],
      this.config.env, {
        update: params => this.update(params),
        permission: (id, params) => this.permission(id, params),
        closed: () => {
          if (this.rpc !== rpc) return;
          this.rpc = undefined;
          this.initialization = undefined;
        },
      });
    this.rpc = rpc;
    this.rpcProfile = profile;
    this.initialization = rpc.request("initialize", {
      protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "shepherd", version: "1.0.0" },
    }).then(result => {
      const caps = fields(result.agentCapabilities);
      const agent = fields(result.agentInfo);
      const version = /^1\.(\d+)\.(\d+)$/.exec(string(agent.version) ?? "");
      const compatible = version && (Number(version[1]) > 5 || Number(version[1]) === 5 && Number(version[2]) >= 25);
      if (result.protocolVersion !== 1 || agent.name !== "Antigravity ACP Server" || !compatible ||
          fields(fields(fields(caps._meta).antigravity).systemPrompt).append !== true ||
          !Object.hasOwn(fields(caps.sessionCapabilities), "resume")) {
        throw new ProviderUnavailableError("Antigravity requires an official 1.x CLI at version 1.5.25 or later with ACP v1 resume and instruction support.");
      }
      this.imageInput = fields(caps.promptCapabilities).image === true;
    }).catch(error => {
      rpc.close();
      throw error;
    });
    return this.initialization;
  }

  async startThread(request: ProviderThreadRequest): Promise<ThreadBootstrapInfo> {
    this.availableSkills = [];
    this.applyProfile(request);
    await this.connect();
    try {
      const cwd = this.workspace(request.cwd);
      await this.initializeMcp();
      const rpc = this.connection();
      const result = await rpc.request("session/new", this.setup(cwd, request.instructions ?? ""));
      const id = string(result.sessionId);
      if (!id) throw new Error("Antigravity did not return a session identity.");
      const now = Date.now() / 1000;
      const thread: StoredThread = { id, cwd, model: null, effort: null, instructions: request.instructions ?? "", createdAt: now, updatedAt: now };
      this.observeTier(result);
      this.acceptOptions(result);
      await this.select(rpc, id, request.model, request.effort, {
        model: this.config.defaultModel,
        effort: this.config.defaultEffort,
        strictModel: this.config.explicitModel,
        strictEffort: this.config.explicitEffort,
      });
      this.bind(thread);
      this.publish("thread.started", {});
      return this.bootstrapInfo();
    } catch (error) {
      if (!this.thread) {
        this.mcp?.close();
        this.mcp = undefined;
        this.rpc?.close();
      }
      throw error;
    }
  }

  async resumeThread(id: string, request: ProviderThreadRequest): Promise<ThreadBootstrapInfo> {
    if (this.active || this.preparingTurn) throw new Error("Antigravity thread is active.");
    const thread = this.history.read(id);
    if (request.cwd && this.workspace(request.cwd) !== thread.cwd) {
      throw new Error("Antigravity cannot move an existing conversation to a different workspace.");
    }
    this.applyProfile(request);
    const previous = this.rpc;
    if (this.thread && previous) {
      await previous.request("session/close", { sessionId: this.thread.id }, 8_000);
      if (this.running.get(this.thread.id) === this) this.running.delete(this.thread.id);
    }
    if (previous && this.rpcProfile !== this.profile) previous.close();
    this.availableSkills = [];
    await this.reconnect(thread, request);
    this.publish("thread.settings.changed", this.settings());
    if (this.thread?.tokenUsage) this.publish("thread.tokenUsage.updated", { turnId: null, tokenUsage: this.thread.tokenUsage });
    return this.bootstrapInfo();
  }

  async forkThread(id: string, request: ProviderThreadRequest): Promise<ThreadBootstrapInfo> {
    if (this.active || this.preparingTurn) throw new Error("Antigravity thread is active.");
    const source = this.history.read(id);
    if (request.cwd && this.workspace(request.cwd) !== source.cwd) {
      throw new Error("Antigravity cannot fork a conversation into a different workspace.");
    }
    this.availableSkills = [];
    this.applyProfile(request);
    await this.connect();
    try {
      this.workspace(source.cwd);
      await this.initializeMcp();
      const rpc = this.connection();
      const instructions = request.instructions ?? source.instructions;
      const result = await rpc.request("session/fork", this.setup(source.cwd, instructions, source.id));
      const forkedId = string(result.sessionId);
      if (!forkedId) throw new Error("Antigravity did not return a forked session identity.");
      const now = Date.now() / 1000;
      const forked: StoredThread = {
        id: forkedId,
        cwd: source.cwd,
        name: source.name,
        nameSource: source.nameSource,
        preview: source.preview,
        model: null,
        effort: null,
        instructions,
        createdAt: now,
        updatedAt: now,
        baselineEfforts: source.baselineEfforts,
        tokenUsage: source.tokenUsage ? structuredClone(source.tokenUsage) : null,
      };
      this.baselineEffort = new Map(source.baselineEfforts);
      this.observeTier(result);
      this.acceptOptions(result);
      await this.select(rpc, forkedId, request.model, request.effort, { model: source.model, effort: source.effort });
      this.history.copyTurns(source.id, forkedId);
      this.bind(forked);
      this.publish("thread.started", {});
      if (forked.tokenUsage) this.publish("thread.tokenUsage.updated", { turnId: null, tokenUsage: forked.tokenUsage });
      return this.bootstrapInfo();
    } catch (error) {
      if (!this.thread) {
        this.mcp?.close();
        this.mcp = undefined;
        this.rpc?.close();
      }
      throw error;
    }
  }

  async startTurn(input: UserInput[], settings: TurnSettings): Promise<string> {
    if (this.active || this.preparingTurn) throw new Error("Antigravity thread is active.");
    this.preparingTurn = true;
    try {
      if (!this.rpc) await this.reconnect(this.currentThread(), {});
      const thread = this.currentThread();
      const rpc = this.connection();
      const prompt = promptContent(input, this.imageInput);
      await this.select(rpc, thread.id, settings.model, settings.effort);
      this.updateSettings();
      if (this.closed) throw new Error("Antigravity session stopped.");
      const turn = new AcpTurn((type, payload) => this.publish(type, payload), record => this.history.writeTurn(thread.id, record));
      const now = turn.record.startedAt!;
      thread.preview ??= input.find(part => part.type === "text")?.text.slice(0, 400);
      thread.updatedAt = now;
      this.history.write(thread);
      this.history.writeTurn(thread.id, turn.record);
      this.active = turn;
      this.contextUsed = null;
      this.publish("turn.started", { turnId: turn.id });
      turn.input(input, settings.source);
      this.completion = new Promise(resolve => { this.resolveCompletion = resolve; });
      this.sendPrompt(rpc, turn, prompt, false);
      return turn.id;
    } catch (error) {
      // Preserve settings if one native option was applied before another was rejected.
      if (this.thread && !this.closed) this.updateSettings();
      if (this.active && !this.completion) this.finish(this.active, "failed", (error as Error).message);
      throw error;
    } finally { this.preparingTurn = false; }
  }

  async steerTurn(input: UserInput[], turnId?: string): Promise<string> {
    const turn = this.requireTurn(turnId);
    if (this.approvals.size) throw new ProviderApprovalPendingError();
    const rpc = this.connection();
    const prompt = promptContent(input, this.imageInput);
    turn.input(input);
    this.sendPrompt(rpc, turn, prompt, true);
    return turn.id;
  }

  private sendPrompt(rpc: AcpProcess, turn: AcpTurn, prompt: Fields[], steering: boolean): void {
    turn.pendingPrompts++;
    // ACP replies to the initial and follow-up prompts separately. The shared turn owns both.
    const settle = () => {
      if (--turn.pendingPrompts > 0) { turn.checkpoint(); return; }
      this.finish(turn, turn.cancelRequested ? "interrupted" : turn.failure ? "failed" : "completed", turn.failure);
    };
    void rpc.request("session/prompt", { sessionId: this.currentThread().id, prompt }, 0).then(result => {
      this.recordPromptUsage(turn.id, fields(result.usage));
      if (result.stopReason === "cancelled") turn.cancelRequested = true;
      settle();
    }, error => {
      if (!steering || rpc.closed) turn.failure ??= error.message;
      else if (!turn.cancelRequested) this.publish("session.error", { message: error.message });
      settle();
    }).catch(error => {
      this.finish(turn, "failed", error instanceof Error ? error.message : "Antigravity prompt failed.");
    });
  }

  async interruptTurn(turnId?: string): Promise<void> {
    const turn = this.requireTurn(turnId);
    const rpc = this.connection();
    turn.cancelRequested = true;
    rpc.notify("session/cancel", { sessionId: this.currentThread().id });
    this.expireApprovals(rpc);
    const timer = setTimeout(() => rpc.close(new Error("Antigravity did not confirm cancellation.")), 8_000);
    try { await this.completion; }
    finally { clearTimeout(timer); }
  }

  async applyApprovalDecision(id: string, decision: ApprovalDecisionRequest): Promise<{ approvalId: string }> {
    const request = this.approvals.get(id);
    if (!request || this.active?.id !== request.turnId) throw new Error("Antigravity permission request expired.");
    const optionId = request.replies.get(decision.decision);
    if (typeof optionId !== "string") throw new Error("Unknown Antigravity permission choice.");
    this.connection().respond(request.id, { outcome: { outcome: "selected", optionId } });
    this.approvals.delete(id);
    return { approvalId: id };
  }

  async listSkills(_request: ProviderSkillsRequest): Promise<SkillsListing> {
    return { skills: structuredClone(this.availableSkills), errors: [] };
  }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    this.closed = true;
    this.onStop();
    this.mcp?.close();
    this.mcp = undefined;
    const threadId = this.thread?.id;
    if (threadId && this.running.get(threadId) === this) this.running.delete(threadId);
    const rpc = this.rpc;
    if (!rpc) { this.stopPromise = Promise.resolve(); return this.stopPromise; }
    if (this.active) this.active.cancelRequested = true;
    this.expireApprovals(rpc);
    if (!threadId) { rpc.close(); this.stopPromise = Promise.resolve(); return this.stopPromise; }
    this.stopPromise = rpc.request("session/close", { sessionId: threadId }, 3000)
      .catch(() => undefined).finally(() => rpc.close()).then(() => undefined);
    return this.stopPromise;
  }

  private connection(): AcpProcess {
    if (!this.rpc || this.rpc.closed) throw new Error("Antigravity ACP connection is unavailable.");
    return this.rpc;
  }

  private currentThread(): StoredThread {
    if (!this.thread) throw new Error("Antigravity thread is not open.");
    return this.thread;
  }

  private requireTurn(id?: string): AcpTurn {
    if (!this.active || this.active.cancelRequested || (id && id !== this.active.id)) throw new Error("Antigravity turn is no longer active.");
    return this.active;
  }

  private workspace(value = process.cwd()): string {
    const cwd = realpathSync(value);
    if (!statSync(cwd).isDirectory()) throw new Error("Antigravity workspace must be a directory.");
    assertProfile(this.config.home, cwd);
    return cwd;
  }

  private applyProfile(request: ProviderThreadRequest): void {
    if (request.profile && request.profile !== bypassProfile.id) throw new Error("Unsupported Antigravity execution profile.");
    if (request.profile !== undefined) this.profile = request.profile;
  }

  private setup(cwd: string, instructions: string, id?: string): Fields {
    const mcpServers = this.mcp ? [{ type: "http", name: "shepherd", url: this.mcp.url, headers: [] }] : [];
    const skillsPrompt = formatSkillsPrompt(loadSkillsCatalog({
      home: this.config.home,
      env: this.config.env,
      rulesDir: join(this.config.home, ".gemini", "config", "rules"),
    }));
    const append = [instructions, skillsPrompt, this.mcp ? MCP_TOOL_HINT : ""].filter(Boolean).join("\n");
    return { cwd, mcpServers, ...(id ? { sessionId: id } : {}),
      _meta: { antigravity: { systemPrompt: { append }, ...(this.mcp ? { eagerMcpServers: true } : {}) } } };
  }

  private async initializeMcp(): Promise<void> {
    if (this.mcp || !this.tools.hasTools()) return;
    const bridge = await openMcpBridge(this.tools, () => this.thread && this.active && !this.active.cancelRequested && !this.closed
      ? { threadId: this.thread.id, turnId: this.active.id }
      : null);
    if (this.closed) { bridge.close(); throw new Error("Antigravity session stopped."); }
    this.mcp = bridge;
  }

  private async reconnect(thread: StoredThread, request: ProviderThreadRequest): Promise<void> {
    this.workspace(thread.cwd);
    await this.connect();
    await this.initializeMcp();
    const rpc = this.connection();
    const instructions = request.instructions ?? thread.instructions;
    this.baselineEffort = new Map(thread.baselineEfforts);
    const result = await rpc.request("session/resume", this.setup(thread.cwd, instructions, thread.id));
    this.observeTier(result);
    this.acceptOptions(result);
    await this.select(rpc, thread.id, request.model, request.effort, { model: thread.model, effort: thread.effort });
    this.bind({ ...thread, instructions });
  }

  private settings() {
    const { cwd, model, effort } = this.currentThread();
    return { cwd, model: model ?? null, effort, profile: this.profile };
  }

  private bootstrapInfo(): ThreadBootstrapInfo { return { threadId: this.currentThread().id, ...this.settings() }; }

  private bind(thread: StoredThread): void {
    if (this.closed) throw new Error("Antigravity session stopped.");
    const existing = this.running.get(thread.id);
    if (existing && existing !== this) throw new Error("Antigravity conversation is already open.");
    this.thread = thread;
    thread.model = this.option("model")?.current ?? null;
    thread.effort = this.option("thought_level")?.current ?? null;
    thread.baselineEfforts = [...this.baselineEffort];
    this.history.write(thread);
    this.running.set(thread.id, this);
  }

  private option(category: string): Option | undefined { return this.options.find(option => option.category === category); }
  private hasOption(category: string, value: string): boolean { return this.option(category)?.values.some(row => row.value === value) ?? false; }

  private acceptOptions(data: Fields): void {
    if (!Array.isArray(data.configOptions)) return;
    this.options = configOptions(data);
    const model = this.option("model")?.current, effort = this.option("thought_level")?.current;
    if (model && effort && !this.baselineEffort.has(model)) this.baselineEffort.set(model, effort);
  }

  private async select(
    rpc: AcpProcess,
    id: string,
    model?: string,
    effort?: string | null,
    defaults?: { model?: string | null; effort?: string | null; strictModel?: boolean; strictEffort?: boolean },
  ): Promise<void> {
    const set = async (option: Option | undefined, value: string) => {
      if (!option?.values.some(row => row.value === value)) throw new Error(`Antigravity does not offer "${value}" for this session.`);
      if (option.current === value) return;
      this.acceptOptions(await rpc.request("session/set_config_option", { sessionId: id, configId: option.id, value }));
      if (this.option(option.category)?.current !== value) throw new Error(`Antigravity did not apply "${value}".`);
    };
    const selectedModel = model ?? (defaults?.model && (defaults.strictModel || this.hasOption("model", defaults.model)) ? defaults.model : undefined);
    if (selectedModel) await set(this.option("model"), selectedModel);
    const option = this.option("thought_level");
    const fallback = this.option("model")?.current;
    const value = effort === null
      ? option?.defaultValue ?? (fallback ? this.baselineEffort.get(fallback) : undefined)
      : effort ?? (defaults?.effort && (defaults.strictEffort || this.hasOption("thought_level", defaults.effort)) ? defaults.effort : undefined);
    if (value) await set(option, value);
  }

  private updateSettings(): void {
    if (!this.thread) return;
    const model = this.option("model")?.current ?? null, effort = this.option("thought_level")?.current ?? null;
    if (model === this.thread.model && effort === this.thread.effort) return;
    this.thread.model = model;
    this.thread.effort = effort;
    this.thread.baselineEfforts = [...this.baselineEffort];
    this.history.write(this.thread);
    this.publish("thread.settings.changed", this.settings());
  }

  private update(params: Fields): void {
    const update = fields(params.update);
    if (update.sessionUpdate === "available_commands_update" && (!this.thread || params.sessionId === this.thread.id)) {
      this.availableSkills = list(update.availableCommands).map(fields).flatMap(cmd => {
        const name = string(cmd.name)?.trim();
        if (!name) return [];
        return [{
          name,
          description: string(cmd.description)?.trim() ?? "",
          path: `antigravity:${name}`,
          scope: "antigravity",
          enabled: true,
        }];
      });
      return;
    }
    if (!this.thread || params.sessionId !== this.thread.id) return;
    if (update.sessionUpdate === "config_option_update") {
      this.acceptOptions(update);
      if (!this.preparingTurn) this.updateSettings();
    } else if (update.sessionUpdate === "usage_update") {
      this.recordContextUsage(update);
    } else if (update.sessionUpdate === "session_info_update") {
      // Older records lack provenance, so preserve existing names that may be manual.
      if (this.thread.name != null && this.thread.nameSource !== "antigravity") return;
      if (typeof update.title !== "string" || !update.title.trim()) return;
      this.thread.name = update.title;
      this.thread.nameSource = "antigravity";
      this.history.write(this.thread);
      this.publish("thread.name.updated", { threadName: this.thread.name ?? null });
    } else if (update.sessionUpdate !== "user_message_chunk") {
      this.active?.update(update);
    }
  }

  private permission(id: RpcId, params: Fields): void {
    const rpc = this.connection();
    const turn = this.active;
    if (!turn || turn.cancelRequested || params.sessionId !== this.thread?.id) {
      rpc.respond(id, { outcome: { outcome: "cancelled" } });
      return;
    }
    const native = list(params.options).map(fields).flatMap<NativeApprovalChoice>(option => {
      const value = string(option.optionId), label = string(option.name), kind = string(option.kind);
      if (!value || !label || !kind) return [];
      if (kind === "allow_once" || kind === "allow_always") return [{ value, label, intent: "allow" as const }];
      if (kind === "reject_once" || kind === "reject_always") return [{ value, label, intent: "deny" as const }];
      return [];
    });
    if (!native.length) { rpc.respond(id, { outcome: { outcome: "cancelled" } }); return; }
    const { choices, replies } = approvalChoices(native);
    const approvalId = randomUUID();
    this.approvals.set(approvalId, { id, replies, turnId: turn.id });
    this.publish("approval.requested", { approvalId, choices, kind: "permission", activity: activity(fields(params.toolCall)), reason: null });
  }

  private expireApprovals(rpc?: AcpProcess): void {
    for (const [approvalId, approval] of this.approvals) {
      if (rpc && !rpc.closed) rpc.respond(approval.id, { outcome: { outcome: "cancelled" } });
      this.publish("approval.expired", { approvalId, turnId: approval.turnId });
    }
    this.approvals.clear();
  }

  private finish(turn: AcpTurn, status: "completed" | "interrupted" | "failed", message: string | null = null): void {
    if (this.active !== turn) return;
    this.active = undefined;
    this.completion = undefined;
    this.resolveCompletion?.();
    this.resolveCompletion = undefined;
    this.expireApprovals(this.rpc);
    try { turn.finish(status, status === "failed" ? message : null); }
    catch {
      status = "failed";
      message = "Could not save Antigravity conversation history.";
    }
    if (status === "failed") this.publish("turn.failed", { turnId: turn.id, message: message ?? "Antigravity turn failed." });
    else this.publish("turn.completed", { turnId: turn.id, ...(status === "interrupted" ? { interrupted: true } : {}) });
  }

  private publish<K extends BridgeEventType>(type: K, payload: BridgeEventPayloads[K]): void {
    if (this.thread && !this.closed) this.eventBus.publish(bridgeEvent({
      id: randomUUID(), sessionId: this.sessionId, threadId: this.thread.id, ts: new Date().toISOString(), type, payload,
    }));
  }

  private observeTier(data: Fields): void {
    const name = string(fields(fields(fields(data._meta).antigravity).tier).name);
    if (name) this.onPlan?.(name);
  }

  private recordContextUsage(update: Fields): void {
    if (!this.thread) return;
    const used = typeof update.used === "number" && Number.isFinite(update.used) && update.used >= 0 ? update.used : null;
    const size = typeof update.size === "number" && Number.isFinite(update.size) && update.size > 0 ? update.size : null;
    if (used === null && size === null) return;
    if (used !== null && used > 0) this.contextUsed = used;
    const previous = this.thread.tokenUsage;
    const last = used !== null && used > 0
      ? {
          inputTokens: null,
          cacheReadInputTokens: null,
          cacheWriteInputTokens: null,
          outputTokens: null,
          reasoningOutputTokens: null,
          totalTokens: used,
        }
      : previous?.last ?? null;
    const tokenUsage = { last, total: previous?.total ?? null, contextWindow: size ?? previous?.contextWindow ?? null };
    this.thread.tokenUsage = tokenUsage;
    this.history.write(this.thread);
    this.publish("thread.tokenUsage.updated", { turnId: this.active?.id ?? null, tokenUsage });
  }

  private recordPromptUsage(turnId: string, data: Fields): void {
    if (!this.thread) return;
    const turnUsage = usageBreakdown(data);
    if (!turnUsage) return;
    const previous = this.thread.tokenUsage;
    // `session/prompt` sums all tool steps in the turn; keep `usage_update.used` as context fill.
    const last = this.contextUsed !== null && turnUsage.totalTokens !== null && turnUsage.totalTokens > this.contextUsed
      ? {
          inputTokens: null,
          cacheReadInputTokens: null,
          cacheWriteInputTokens: null,
          outputTokens: null,
          reasoningOutputTokens: null,
          totalTokens: this.contextUsed,
        }
      : turnUsage;
    const tokenUsage = {
      last,
      total: addUsage(previous?.total ?? null, turnUsage),
      contextWindow: previous?.contextWindow ?? null,
    };
    this.thread.tokenUsage = tokenUsage;
    this.history.write(this.thread);
    this.publish("thread.tokenUsage.updated", { turnId, tokenUsage });
  }
}
