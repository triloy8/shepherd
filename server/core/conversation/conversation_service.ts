import type { ProviderServices } from "../../ports/provider_services.js";
import type { AgentProvider, EffortSelection } from "../../../shared/protocol/requests.js";
import type { ApprovalDecisionRequest, ApprovalRecord } from "../../../shared/protocol/approvals.js";
import type { BridgeEvent } from "../../../shared/protocol/events.js";
import type {



  CreateThreadRequest,
  CreateThreadResponse,
  ForkThreadRequest,
  ForkThreadResponse,
  GetThreadStateResponse,
  ListLoadedThreadsRequest,
  ListLoadedThreadsResponse,
  ListModelsRequest,
  ListThreadTurnsRequest,
  ListThreadTurnsResponse,
  ListThreadItemsRequest,
  ListThreadItemsResponse,
  ListModelsResponse,
  ListStoredThreadsRequest,
  ListStoredThreadsResponse,
  ReadThreadRequest,
  ReadThreadResponse,
  ReadThreadTokenUsageResponse,
  ResumeThreadRequest,
  ResumeThreadResponse,
  RevertThreadRequest,
  RevertThreadResponse,
  SetThreadNameRequest,
  SkillsConfigWriteRequest,
  SkillsConfigWriteResponse,
  SkillsListRequest,
  SkillsListResponse,
  SteerTurnRequest,
  SteerTurnResponse,
  SubmitTurnRequest,
  SubmitTurnResponse,
  ThreadModelState,
  ThreadEffortState,
} from "../../../shared/protocol/requests.js";
import type { UserInput } from "../../../shared/protocol/user_input.js";
import {
  ConversationRoutingService,
  type ConversationSurface,
  type ConversationRoutingServiceOptions,
  type ResolveRouteInput,
  type ResolveRouteResult,
} from "./conversation_routing_service.js";
import {
  DynamicToolRegistry,
  type DynamicToolRegistration,
} from "./dynamic_tool_registry.js";
import { SessionManager } from "./session_manager.js";
import { UnsupportedProviderOperationError } from "../../ports/provider_session.js";
import type { RuntimeActivity, ThreadDefaults } from "./session_manager.js";

type EventCursorOptions = string | { afterId?: string; replay?: boolean } | undefined;

type SurfaceSubscription = {
  listener: (event: BridgeEvent) => void;
  cursorOrOptions?: EventCursorOptions;
  unsubscribe: (() => void) | null;
  threadId: string | null;
};

function toSurfaceKey(adapter: string, surfaceId: string): string {
  return `${adapter}:${surfaceId}`;
}

export type ConversationServiceOptions = {
  routing?: ConversationRoutingServiceOptions;
  providers?: ProviderServices;
  threadDefaults?: ThreadDefaults;
};

export class ConversationService {
  private readonly dynamicTools = new DynamicToolRegistry();
  private readonly manager: SessionManager;
  private readonly routing: ConversationRoutingService;
  private readonly providerServices: ProviderServices | undefined;
  private readonly subscriptionsBySurface = new Map<string, SurfaceSubscription>();

  constructor(options: ConversationServiceOptions = {}) {
    this.providerServices = options.providers;
    this.manager = new SessionManager(this.dynamicTools, options.providers?.provider, options.providers?.hasStoredThreads, options.providers?.directory, options.providers?.providers, options.providers?.defaultProvider, options.threadDefaults);
    this.routing = new ConversationRoutingService(this.manager, options.routing);
  }

  getSurfaceThread(adapter: string, surfaceId: string): string | null {
    return this.routing.getDefaultThread(adapter, surfaceId);
  }

  getThreadSurface(threadId: string): ConversationSurface | null {
    const surface = this.routing.getSurfaceForThread(threadId);
    if (!surface) return null;
    const subscription = this.subscriptionsBySurface.get(
      toSurfaceKey(surface.adapter, surface.surfaceId),
    );
    if (!subscription?.unsubscribe || subscription.threadId !== threadId) return null;
    return surface;
  }

  registerDynamicTool(registration: DynamicToolRegistration): () => void {
    return this.dynamicTools.register(registration);
  }

  getLoadedThreadName(threadId: string) { return this.manager.getLoadedThreadName(threadId); }
  getThreadProvider(threadId: string) { return this.manager.getThreadProvider(threadId); }

  getRuntimeActivity(): RuntimeActivity {
    return this.manager.getRuntimeActivity();
  }

  pauseNewTurns(): void { this.manager.pauseNewTurns(); }
  resumeNewTurns(): void { this.manager.resumeNewTurns(); }

  async bindSurfaceToThread(adapter: string, surfaceId: string, threadId: string): Promise<string> {
    const previous = this.routing.getDefaultThread(adapter, surfaceId);
    const resolvedThreadId = await this.routing.setDefaultThread(adapter, surfaceId, threadId);
    this.rebindSurfaceSubscription(adapter, surfaceId, resolvedThreadId);
    if (previous !== resolvedThreadId) this.releaseIfUnbound(previous);
    return resolvedThreadId;
  }

  /** A thread no surface uses releases its session once idle; a surface binding it again first
   * keeps the session. */
  private releaseIfUnbound(threadId: string | null): void {
    if (!threadId) return;
    const unbound = () => this.routing.getSurfaceForThread(threadId) === null;
    if (unbound()) this.manager.releaseWhenIdle(threadId, unbound);
  }

  clearSurfaceBinding(adapter: string, surfaceId: string): void {
    const previous = this.routing.getDefaultThread(adapter, surfaceId);
    this.routing.clearDefaultThread(adapter, surfaceId);
    this.releaseIfUnbound(previous);
    const key = toSurfaceKey(adapter, surfaceId);
    const subscription = this.subscriptionsBySurface.get(key);
    if (!subscription) return;
    if (subscription.unsubscribe) {
      subscription.unsubscribe();
      subscription.unsubscribe = null;
    }
    subscription.threadId = null;
  }

  releaseSurface(adapter: string, surfaceId: string): void {
    const previous = this.routing.getDefaultThread(adapter, surfaceId);
    this.unsubscribeSurfaceEvents(adapter, surfaceId);
    this.routing.releaseSurface(adapter, surfaceId);
    this.releaseIfUnbound(previous);
  }

  subscribeSurfaceEvents(
    adapter: string,
    surfaceId: string,
    listener: (event: BridgeEvent) => void,
    cursorOrOptions?: EventCursorOptions,
  ): () => void {
    const key = toSurfaceKey(adapter, surfaceId);
    const existing = this.subscriptionsBySurface.get(key);
    if (existing?.unsubscribe) {
      existing.unsubscribe();
    }

    const threadId = this.routing.getDefaultThread(adapter, surfaceId);
    const unsubscribe = threadId
      ? this.manager.subscribeToThreadEvents(threadId, listener, cursorOrOptions)
      : null;

    this.subscriptionsBySurface.set(key, {
      listener,
      cursorOrOptions,
      unsubscribe,
      threadId,
    });

    return () => {
      const current = this.subscriptionsBySurface.get(key);
      if (!current || current.listener !== listener) return;
      if (current.unsubscribe) {
        current.unsubscribe();
      }
      this.subscriptionsBySurface.delete(key);
    };
  }

  unsubscribeSurfaceEvents(adapter: string, surfaceId: string): void {
    const key = toSurfaceKey(adapter, surfaceId);
    const subscription = this.subscriptionsBySurface.get(key);
    if (!subscription) return;
    if (subscription.unsubscribe) {
      subscription.unsubscribe();
    }
    this.subscriptionsBySurface.delete(key);
  }

  async resolveSurfaceThread(input: ResolveRouteInput): Promise<ResolveRouteResult> {
    const result = await this.routing.resolveRoute(input);
    this.rebindSurfaceSubscription(input.adapter, input.surfaceId, result.threadId);
    return result;
  }

  async createSurfaceThread(
    adapter: string,
    surfaceId: string,
    request: CreateThreadRequest,
  ): Promise<CreateThreadResponse> {
    const created = await this.manager.createThread(request);
    await this.bindSurfaceToThread(adapter, surfaceId, created.threadId);
    return created;
  }

  async submitSurfaceInput(
    input: ResolveRouteInput & { input: UserInput[] },
  ): Promise<{ threadId: string; turn: SubmitTurnResponse; route: ResolveRouteResult }> {
    const route = await this.resolveSurfaceThread(input);
    const turn = await this.manager.submitTurn(route.threadId, {
      input: input.input,
    });
    return { threadId: route.threadId, turn, route };
  }

  createThread(request: CreateThreadRequest): Promise<CreateThreadResponse> {
    return this.manager.createThread(request);
  }

  resumeThread(threadId: string, request: ResumeThreadRequest): Promise<ResumeThreadResponse> {
    return this.manager.resumeThread(threadId, request);
  }

  updateThreadInstructions(threadId: string, instructions: string): Promise<void> {
    return this.manager.updateThreadInstructions(threadId, instructions);
  }

  forkThread(threadId: string, request: ForkThreadRequest): Promise<ForkThreadResponse> {
    return this.manager.forkThread(threadId, request);
  }

  listStoredThreads(request: ListStoredThreadsRequest, visible?: (id: string) => boolean): Promise<ListStoredThreadsResponse> {
    return this.manager.listStoredThreads(request, visible);
  }

  listLoadedThreads(request: ListLoadedThreadsRequest): Promise<ListLoadedThreadsResponse> {
    return this.manager.listLoadedThreads(request);
  }

  getThreadState(threadId: string): GetThreadStateResponse {
    return this.manager.getThreadState(threadId);
  }

  readThread(threadId: string, request: ReadThreadRequest): Promise<ReadThreadResponse> {
    return this.manager.readThread(threadId, request);
  }

  setThreadName(threadId: string, request: SetThreadNameRequest): Promise<{ ok: true }> {
    return this.manager.setThreadName(threadId, request);
  }

  archiveThread(threadId: string): Promise<{ ok: true }> {
    return this.manager.archiveThread(threadId);
  }

  unarchiveThread(threadId: string): Promise<{ ok: true }> {
    return this.manager.unarchiveThread(threadId);
  }

  compactThread(threadId: string): Promise<{ ok: true }> {
    return this.manager.compactThread(threadId);
  }

  revertThread(threadId: string, request: RevertThreadRequest): Promise<RevertThreadResponse> {
    return this.manager.revertThread(threadId, request);
  }

  listProviders() { return structuredClone(this.providerServices?.descriptors ?? []); }
  async readAccount(provider: string, refresh = false) {
    const reader = this.providerServices?.accounts.get(provider);
    if (!reader) throw new UnsupportedProviderOperationError(provider, "account reporting");
    return reader.read(refresh);
  }
  async resetAccount(provider: string, input: import("../../../shared/protocol/account_limits.js").AccountResetRequest) {
    const account = this.providerServices?.accounts.get(provider);
    // Registration guarantees that accountReset is declared exactly when reset is implemented.
    if (!account?.reset) throw new Error("Provider resets are unavailable.");
    return account.reset(input);
  }

  listModels(request: ListModelsRequest): Promise<ListModelsResponse> {
    return this.manager.listModels(request);
  }

  getThreadEffort(threadId: string, model?: string): Promise<ThreadEffortState> {
    return this.manager.getThreadEffort(threadId, model);
  }

  setThreadEffort(threadId: string, effort: EffortSelection): Promise<ThreadEffortState> {
    return this.manager.setThreadEffort(threadId, effort);
  }

  listThreadTurns(threadId: string, request: ListThreadTurnsRequest): Promise<ListThreadTurnsResponse> {
    return this.manager.listThreadTurns(threadId, request);
  }

  listThreadItems(threadId: string, request: ListThreadItemsRequest): Promise<ListThreadItemsResponse> {
    return this.manager.listThreadItems(threadId, request);
  }

  getThreadModel(threadId: string): ThreadModelState {
    return this.manager.getThreadModel(threadId);
  }

  setThreadModel(threadId: string, model: string): ThreadModelState {
    return this.manager.setThreadModel(threadId, model);
  }

  listSkills(threadId: string, request: SkillsListRequest): Promise<SkillsListResponse> {
    return this.manager.listSkills(threadId, request);
  }

  writeSkillConfig(threadId: string, request: SkillsConfigWriteRequest): Promise<SkillsConfigWriteResponse> {
    return this.manager.writeSkillConfig(threadId, request);
  }

  readThreadTokenUsage(threadId: string): Promise<ReadThreadTokenUsageResponse> {
    return this.manager.readThreadTokenUsage(threadId);
  }

  getThreadCwd(threadId: string): Promise<string> {
    return this.manager.getThreadCwd(threadId);
  }

  resolveThreadCwd(threadId: string): Promise<string> {
    return this.manager.resolveThreadCwd(threadId);
  }

  setThreadCwd(threadId: string, cwd: string): void {
    this.manager.setThreadCwd(threadId, cwd);
  }

  subscribeToThreadEvents(
    threadId: string,
    listener: (event: BridgeEvent) => void,
    cursorOrOptions?: EventCursorOptions,
  ): () => void {
    return this.manager.subscribeToThreadEvents(threadId, listener, cursorOrOptions);
  }

  submitTurn(threadId: string, request: SubmitTurnRequest): Promise<SubmitTurnResponse> {
    return this.manager.submitTurn(threadId, request);
  }

  interruptTurn(threadId: string, turnId?: string): Promise<void> {
    return this.manager.interruptTurn(threadId, turnId);
  }

  steerTurn(threadId: string, request: SteerTurnRequest): Promise<SteerTurnResponse> {
    return this.manager.steerTurn(threadId, request);
  }

  listApprovals(threadId: string, turnId?: string): ApprovalRecord[] {
    return this.manager.listApprovals(threadId, turnId);
  }

  applyApprovalDecision(threadId: string, approvalId: string, decision: ApprovalDecisionRequest): Promise<void> {
    return this.manager.applyApprovalDecision(threadId, approvalId, decision);
  }

  stopAll(): Promise<void> {
    for (const subscription of this.subscriptionsBySurface.values()) {
      if (subscription.unsubscribe) {
        subscription.unsubscribe();
      }
    }
    this.subscriptionsBySurface.clear();
    const pending: Promise<unknown>[] = [];
    try { pending.push(this.manager.stopAll()); }
    catch (error) { pending.push(Promise.reject(error)); }
    try {
      const shutdown = this.providerServices?.shutdown?.();
      if (shutdown) pending.push(shutdown);
    } catch (error) { pending.push(Promise.reject(error)); }
    return Promise.allSettled(pending).then(results => {
      const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
      if (failed) throw failed.reason;
    });
  }

  private rebindSurfaceSubscription(adapter: string, surfaceId: string, threadId: string): void {
    const key = toSurfaceKey(adapter, surfaceId);
    const subscription = this.subscriptionsBySurface.get(key);
    if (!subscription || subscription.threadId === threadId) {
      return;
    }

    if (subscription.unsubscribe) {
      subscription.unsubscribe();
    }

    subscription.unsubscribe = this.manager.subscribeToThreadEvents(
      threadId,
      subscription.listener,
      subscription.cursorOrOptions,
    );
    subscription.threadId = threadId;
  }
}
