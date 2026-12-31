import { startWebhookSignalServer, type WebhookSignalServer } from "../adapters/webhook/server.js";
import type { SignalRuntimeConfig } from "../config/signal_environment.js";
import { ConversationSignalExecutor } from "../core/signals/conversation_signal_executor.js";
import { SignalDispatcher, type SignalDispatcherOptions } from "../core/signals/signal_dispatcher.js";
import { SignalRegistry } from "../core/signals/signal_registry.js";
import { SignalRouteRegistry } from "../core/signals/signal_route_registry.js";
import { SignalRouteService } from "../core/signals/signal_route_service.js";
import { ThreadWatchService } from "../core/signals/thread_watch_service.js";
import { findThreadTurn } from "../core/conversation/thread_history.js";
import { answerMessages } from "../../shared/protocol/item_stream.js";
import type { HistoryItem } from "../../shared/protocol/requests.js";
import { createResearchStateChangedDefinition } from "../signals/research_state_changed.js";
import type { ShepherdRuntime } from "./shepherd_runtime.js";

export type SignalRuntimeOptions = {
  config: SignalRuntimeConfig;
  registry?: SignalRegistry;
  beforeExecute?: SignalDispatcherOptions["beforeExecute"];
  startServer?: typeof startWebhookSignalServer;
};

/** Process-owned signal infrastructure; surfaces supply only delivery hooks. */
export class SignalRuntime {
  private server: WebhookSignalServer | null = null;
  private readonly registry: SignalRegistry;
  private readonly routes: SignalRouteRegistry;
  private readonly dispatcher: SignalDispatcher;
  private readonly unregisterTool: () => void;
  private readonly watches: ThreadWatchService;
  private readonly unregisterWatchTools: Array<() => void>;
  private stopPromise: Promise<void> | null = null;

  constructor(private readonly shepherd: ShepherdRuntime, private readonly options: SignalRuntimeOptions) {
    this.registry = options.registry ?? new SignalRegistry();
    if (!options.registry) this.registry.register(createResearchStateChangedDefinition());
    this.routes = new SignalRouteRegistry({
      onEvent: (event) => console.info(`signal route ${event.type}: ${event.routePrefix} (${event.kind}@${event.version})`),
    });
    const routeService = new SignalRouteService({
      routes: this.routes,
      signals: this.registry,
      conversation: shepherd.conversation,
      getWebhookBaseUrl: () => this.server?.url ?? null,
    });
    this.dispatcher = new SignalDispatcher(new ConversationSignalExecutor(shepherd.conversation), {
      capacity: options.config.queueCapacity,
      beforeExecute: options.beforeExecute,
    });
    this.unregisterTool = options.config.enabled
      ? shepherd.conversation.registerDynamicTool(routeService.registration())
      : () => {};
    // Watches need no listener: Shepherd observes the watched turns itself.
    this.watches = new ThreadWatchService({
      conversation: {
        getThreadState: (threadId) => shepherd.conversation.getThreadState(threadId),
        getThreadCwd: (threadId) => shepherd.conversation.getThreadCwd(threadId),
        getThreadSurface: (threadId) => shepherd.conversation.getThreadSurface(threadId),
        subscribeToThreadEvents: (threadId, listener, opts) => shepherd.conversation.subscribeToThreadEvents(threadId, listener, opts),
        readTurnSummary: typeof shepherd.conversation.listThreadTurns === "function" ? async (threadId, turnId) => {
          const turn = await findThreadTurn(shepherd.conversation.listThreadTurns.bind(shepherd.conversation), threadId, turnId, "summary");
          const replies = (turn?.items ?? []).filter((item): item is Extract<HistoryItem, { type: "assistant_message" }> => item.type === "assistant_message" && !item.parentItemId);
          const answers = turn?.status === "completed" ? answerMessages(replies) : replies.filter(item => item.phase === "final");
          const text = answers.map(answer => answer.text).join("\n\n").trim();
          return text || null;
        } : undefined,
      },
      dispatcher: this.dispatcher,
    });
    this.unregisterWatchTools = options.config.threadWatchEnabled ? this.watches.registrations().map((tool) => shepherd.conversation.registerDynamicTool(tool)) : [];
  }

  setSwarmWaitHooks(hooks: import("../ports/swarm_runtime.js").SwarmWaitHooks | undefined) {
    this.watches.swarmWaits = hooks;
  }

  watchSwarm(params: import("../../shared/protocol/dynamic_tools.js").DynamicToolCallParams, group: string, threads: Array<{ threadId: string; label: string }>) {
    if (this.stopPromise) throw new Error("Signal runtime is stopping.");
    return this.watches.watchThreads({ ...params, arguments: { group, threads, mode: "settled" } });
  }

  unwatchSwarm(params: import("../../shared/protocol/dynamic_tools.js").DynamicToolCallParams, group: string, threadIds: string[]) {
    if (this.stopPromise) throw new Error("Signal runtime is stopping.");
    return this.watches.unwatchThreads({ ...params, arguments: { group, threadIds } });
  }

  get url(): string | null {
    return this.server?.url ?? null;
  }

  start(): void {
    if (this.stopPromise || this.shepherd.isQuiescing()) throw new Error("Signal runtime is stopping.");
    if (!this.options.config.enabled || this.server) return;
    const { hostname, port, maxBodyBytes } = this.options.config;
    this.server = (this.options.startServer ?? startWebhookSignalServer)({
      registry: this.registry,
      routes: this.routes,
      dispatcher: this.dispatcher,
      hostname, port, maxBodyBytes,
      isAvailable: () => !this.stopPromise && !this.shepherd.isQuiescing(),
    });
  }

  stop(): Promise<void> {
    if (this.stopPromise) return this.stopPromise;
    // Defer cleanup so the guard is installed even when a shutdown operation throws.
    this.stopPromise = Promise.resolve().then(async () => {
      this.unregisterTool();
      for (const unregister of this.unregisterWatchTools) unregister();
      this.watches.dispose();
      this.routes.dispose();
      this.dispatcher.dispose();
      const server = this.server;
      this.server = null;
      await server?.stop();
    });
    return this.stopPromise;
  }
}
