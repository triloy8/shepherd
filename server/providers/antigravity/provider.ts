import type * as P from "../../../shared/protocol/requests.js";
import type { Provider } from "../../ports/provider_session.js";
import type { ProviderTools } from "../../ports/provider_tools.js";
import { itemPage, turnPage } from "../shared/history_pages.js";
import { antigravityCapabilities } from "./capabilities.js";
import { antigravityConfig, type AntigravityConfig } from "./config.js";
import { AntigravityHistory, visibleThread } from "./history.js";
import { AntigravityModelCatalog } from "./models.js";
import { AntigravitySession } from "./session.js";

export class AntigravityProvider implements Provider {
  readonly capabilities = antigravityCapabilities;
  private readonly history: AntigravityHistory;
  private readonly models: AntigravityModelCatalog;
  private readonly sessions = new Set<AntigravitySession>();
  private readonly running = new Map<string, AntigravitySession>();

  constructor(
    directory: string,
    private readonly config: AntigravityConfig = antigravityConfig(),
    private readonly onPlan?: (plan: string | null) => void,
  ) {
    this.history = new AntigravityHistory(directory);
    this.models = new AntigravityModelCatalog(this.config);
  }

  ownsStoredThread(id: string): boolean { return this.history.owns(id); }

  openSession(tools: ProviderTools): AntigravitySession {
    const session = new AntigravitySession(this.history, this.config, tools, this.running, () => this.sessions.delete(session), this.onPlan);
    this.sessions.add(session);
    return session;
  }

  async listStoredThreads(request: P.ListStoredThreadsRequest) { return this.history.list(request); }

  async readThread(id: string, includeTurns: boolean): Promise<P.ReadThreadResponse> {
    return { thread: { ...visibleThread(this.history.read(id)), ...(includeTurns ? { turns: this.turns(id) } : {}) } };
  }

  async listThreadTurns(id: string, request: P.ListThreadTurnsRequest) { return turnPage(this.turns(id), request); }
  async listThreadItems(id: string, request: P.ListThreadItemsRequest) { return itemPage(this.turns(id), request); }
  async listModels(request: P.ListModelsRequest) { return this.models.list(request); }

  async setThreadName(id: string, name: string): Promise<void> {
    this.history.rename(id, name);
    this.running.get(id)?.applyName(name);
  }

  async archiveThread(id: string): Promise<void> {
    this.history.setArchived(id, true);
    this.running.get(id)?.applyArchived(true);
  }

  async unarchiveThread(id: string): Promise<void> {
    this.history.setArchived(id, false);
    this.running.get(id)?.applyArchived(false);
  }

  async stop(): Promise<void> {
    this.models.stop();
    await Promise.allSettled([...this.sessions].map(session => session.stop()));
  }

  private turns(id: string) { return this.history.turns(id, this.running.get(id)?.activeHistory); }
}
