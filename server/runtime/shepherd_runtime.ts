import { createProviderServices } from "./provider_services.js";
import type { ExecutionPolicy } from "../../shared/protocol/execution_policy.js";
import { ConversationService } from "../core/conversation/conversation_service.js";
import {
  RuntimeLifecycleOrchestrator,
  type RuntimeDeploymentPort,
} from "../core/lifecycle/runtime_lifecycle_orchestrator.js";

type ShutdownHook = () => void | Promise<void>;

export type ShepherdRuntimeOptions = {
  /** The host execution policy; null leaves each agent's own defaults. */
  policy: ExecutionPolicy | null;
  defaultProvider?: string;
  deployment: RuntimeDeploymentPort;
  runningCommit?: Promise<string | null>;
  restartDelayMs?: number;
  shutdownTimeoutMs?: number;
  exitProcess?: (code: number) => void;
};

export class ShepherdRuntime {
  readonly conversation: ConversationService;
  readonly lifecycle: RuntimeLifecycleOrchestrator;

  private readonly shutdownHooks = new Set<ShutdownHook>();
  private readonly restartDelayMs: number;
  private readonly shutdownTimeoutMs: number;
  private readonly exitProcess: (code: number) => void;
  private shutdownPromise: Promise<void> | null = null;
  private restartPrepared = false;
  private restartExitScheduled = false;

  constructor(options: ShepherdRuntimeOptions) {
    this.restartDelayMs = options.restartDelayMs ?? 250;
    this.shutdownTimeoutMs = options.shutdownTimeoutMs ?? 4_000;
    this.exitProcess = options.exitProcess ?? ((code) => process.exit(code));
    this.conversation = new ConversationService({
      providers: createProviderServices(options.defaultProvider),
      routing: {
        autoCreateIfMissing: true,
        exclusiveThreadBinding: true,
      },
      threadDefaults: { policy: options.policy },
    });
    this.lifecycle = new RuntimeLifecycleOrchestrator({
      readActivity: () => this.conversation.getRuntimeActivity(),
      admission: { pauseNewTurns: () => this.conversation.pauseNewTurns(), resumeNewTurns: () => this.conversation.resumeNewTurns() },
      deployment: options.deployment,
      runningCommit: options.runningCommit,
      lifecycle: {
        prepareRestart: () => this.prepareRestart(),
        cancelRestart: () => this.cancelRestart(),
        requestRestart: () => this.requestRestart(),
      },
    });
  }

  isQuiescing(): boolean {
    return this.restartPrepared || this.shutdownPromise !== null;
  }

  registerShutdownHook(hook: ShutdownHook): () => void {
    this.shutdownHooks.add(hook);
    return () => this.shutdownHooks.delete(hook);
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.restartPrepared = true;
    this.shutdownPromise = this.performShutdown();
    return this.shutdownPromise;
  }

  private prepareRestart(): boolean {
    if (this.restartPrepared) return false;
    this.restartPrepared = true;
    return true;
  }

  private cancelRestart(): void {
    if (this.restartExitScheduled || this.shutdownPromise) return;
    this.restartPrepared = false;
  }

  private requestRestart(): void {
    if (this.restartExitScheduled) return;
    this.restartPrepared = true;
    this.restartExitScheduled = true;
    const timer = setTimeout(() => {
      void this.shutdown().finally(() => this.exitProcess(0));
    }, this.restartDelayMs);
    timer.unref?.();
  }

  private async performShutdown(): Promise<void> {
    let firstError: unknown = null;
    for (const hook of this.shutdownHooks) {
      try {
        await hook();
      } catch (error) {
        firstError ??= error;
      }
    }
    this.shutdownHooks.clear();

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.conversation.stopAll(),
        new Promise<void>(resolve => { timer = setTimeout(resolve, this.shutdownTimeoutMs); timer.unref?.(); }),
      ]);
    } catch (error) {
      firstError ??= error;
    } finally {
      clearTimeout(timer);
    }

    if (firstError) throw firstError;
  }
}
