import { activityReader } from "./browser_activity.js";
import type { DetachedConversation } from "../../../shared/protocol/web.js";
import type { SwarmGroup } from "../../../shared/protocol/swarm.js";
import type { SurfaceConversation } from "../../../shared/protocol/conversation.js";
import type { BridgeEvent } from "../../../shared/protocol/events.js";
import { Buffer } from "node:buffer";
import { UnsupportedModelInputError } from "../../../shared/protocol/model_capabilities.js";
import { ProviderApprovalPendingError, ProviderUnavailableError, UnsupportedProviderOperationError } from "../../ports/provider_session.js";
import type { AgentProvider, EffortSelection } from "../../../shared/protocol/requests.js";
import { presentHistoryItem } from "./browser_history.js";
import { readImageInputs, WEB_MESSAGE_MAX_BODY_BYTES } from "./browser_image_input.js";
import { WebHostControls } from "./browser_host_controls.js";
import { readHostMetrics } from "./browser_host_metrics.js";
import { readHostBattery } from "./browser_host_battery.js";
import { webControl } from "./browser_controls.js";
import { WebImages } from "./browser_images.js";
import { randomUUID } from "node:crypto";
import { WEB_API_PREFIX, type WebError } from "../../../shared/protocol/web.js";
import { toTextUserInput } from "../../../shared/protocol/user_input.js";
import { ApplicationActionError } from "../../core/surface_api.js";
import type { UserQuestionAnswers } from "../../../shared/protocol/user_questions.js";
import { ApprovalDecisionError } from "../../core/surface_api.js";
import { ThreadBindingConflictError } from "../../core/surface_api.js";
import { executeTurnRouting } from "../../core/surface_api.js";
import type { SurfaceAdapterContext } from "../../core/surface_api.js";
import type { SurfaceApplicationContext } from "../../core/surface_api.js";
import type { RegisteredSignal } from "../../core/surface_api.js";
import { BodyTooLargeError, readBoundedJson } from "../shared/body.js";
import type { WebConfig } from "./browser_config.js";
import { WebRequestError } from "./browser_errors.js";
import { WebEventFeed } from "./browser_event_feed.js";

export const WEB_MAX_BODY_BYTES = 64 * 1024;
const MAX_CONVERSATIONS = 32;
const MAX_REQUESTS = 32;
type Entry = { id: string; threadId: string | null; project: string; busy: boolean; historyRevision: number; feed: WebEventFeed; images: WebImages };

function requiredString(object: Record<string, unknown>, key: string, max = 4096): string {
  const value = object[key];
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new WebRequestError(400, "invalid_request", `${key} must be a non-empty string of at most ${max} characters.`);
  }
  return value;
}
function effortSelection(object: Record<string, unknown>): EffortSelection {
  const value = object.effort;
  if (value === null) return null;
  if (typeof value === "string") return requiredString(object, "effort", 256);
  if (value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length === 1 && "mode" in value && value.mode === "default") {
    return { mode: "default" };
  }
  throw new WebRequestError(400, "invalid_request", "Choose an effort value, model default, or null to clear effort.");
}
function formatBytes(bytes: number): string {
  return bytes < 1024 * 1024 ? `${Math.floor(bytes / 1024)} KiB` : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
function optionalString(object: Record<string, unknown>, key: string, max = 4096): string | undefined {
  return object[key] === undefined ? undefined : requiredString(object, key, max);
}
function pagination(url: URL, extra: string[] = []) {
  if ([...url.searchParams.keys()].some((key) => !["cursor", "limit", ...extra].includes(key))) {
    throw new WebRequestError(400, "invalid_query", `Only ${["cursor", "limit", ...extra].join(", ")} are supported.`);
  }
  const limit = Number(url.searchParams.get("limit") ?? 20);
  const cursor = url.searchParams.get("cursor") ?? undefined;
  if (!Number.isInteger(limit) || limit < 1 || limit > 100 || (cursor && cursor.length > 4096)) {
    throw new WebRequestError(400, "invalid_query", "limit must be 1–100; cursor must be at most 4096 characters.");
  }
  return { limit, ...(cursor ? { cursor } : {}) };
}
async function body(request: Request, fields: string[], maxBytes = WEB_MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    throw new WebRequestError(415, "unsupported_media_type", "Content-Type must be application/json.");
  }
  let value: unknown;
  try { value = await readBoundedJson(request, maxBytes); }
  catch (error) {
    if (error instanceof BodyTooLargeError) throw error;
    throw new WebRequestError(400, "invalid_json", "Request body must contain valid JSON.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some((key) => !fields.includes(key))) {
    throw new WebRequestError(400, "invalid_request", `Expected an object with only these fields: ${fields.join(", ")}.`);
  }
  return value as Record<string, unknown>;
}

/** HTTP navigation state only. All agent operations use shared application ports. */
export class WebSurfaceApi {
  private readonly host: WebHostControls;
  readonly application: SurfaceApplicationContext;
  private readonly entries = new Map<string, Entry>();
  private readonly failures = new Set<string>();
  private readonly detached = new Map<string, DetachedConversation>();
  private readonly previews = new Map<string, { threadId: string; images: WebImages }>();
  private readonly resuming = new Set<string>();
  private stopping = false;
  private requests = 0;
  private messageRequests = 0;

  constructor(private readonly context: SurfaceAdapterContext, private readonly config: WebConfig,
    private readonly options: {
      adapter?: string;
      instructions?: (threadId?: string) => string;
      visible?: (threadId: string) => boolean;
      teams?: () => SwarmGroup[];
      hiddenThreadIds?: (teams?: SwarmGroup[]) => ReadonlySet<string>;
      beforeArchive?: (threadId: string) => void;
      mutationAllowed?: (threadId: string) => boolean;
      maxConversations?: number;
      route?: (request: Request, api: WebSurfaceApi) => Promise<Response | null>;
      onEvent?: (threadId: string, event: BridgeEvent) => void;
    } = {},
  ) {
    this.application = context.createApplication((id, event) => {
      const entry = this.entries.get(id);
      if (!entry) return;
      this.options.onEvent?.(event.threadId, event);
      if (event.type === "turn.failed") this.failures.add(event.threadId);
      if (event.type === "turn.started" || event.type === "thread.reverted" || event.type === "turn.completed") this.failures.delete(event.threadId);
      if (event.type === "thread.reverted") {
        entry.historyRevision++;
        entry.feed.invalidateHistory();
        return;
      }
      // Live items are presented exactly as history presents them.
      if (event.type === "item.started" || event.type === "item.completed") {
        const { turnId, item } = event.payload;
        entry.feed.publish("bridge", { ...event, payload: { turnId, item: presentHistoryItem(item, turnId ?? "", entry.images) } });
      } else entry.feed.publish("bridge", event);
    });
    this.host = new WebHostControls(this.application.runtimeLifecycle);
  }

  async fetch(request: Request): Promise<Response> {
    const origin = request.headers.get("origin");
    const allowedOrigin = origin !== null && this.config.origins.includes(origin);
    const headers = new Headers({ "cache-control": "no-store", "x-content-type-options": "nosniff", "vary": "Origin" });
    if (allowedOrigin) headers.set("access-control-allow-origin", origin);
    const json = (status: number, value: unknown) => {
      return Response.json(value, { status, headers });
    };
    const fail = (status: number, code: string, message: string) => json(status, { error: { code, message } } satisfies WebError);
    if (origin !== null && !allowedOrigin) return fail(403, "origin_denied", "Origin is not allowed.");
    const url = new URL(request.url);
    if (request.method === "OPTIONS") {
      if (!allowedOrigin || !url.pathname.startsWith(`${WEB_API_PREFIX}/`)) return fail(403, "origin_denied", "Preflight is not allowed.");
      const method = request.headers.get("access-control-request-method");
      const requestedHeaders = (request.headers.get("access-control-request-headers") ?? "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
      if (!method || !["GET", "POST", "DELETE"].includes(method) || requestedHeaders.some((s) => !["content-type", "last-event-id"].includes(s))) {
        return fail(403, "preflight_denied", "Requested method or headers are not allowed.");
      }
      headers.set("access-control-allow-methods", "GET, POST, DELETE");
      headers.set("access-control-allow-headers", "Content-Type, Last-Event-ID");
      headers.set("access-control-max-age", "600");
      return new Response(null, { status: 204, headers });
    }
    if (this.stopping || this.context.isQuiescing()) return fail(503, "unavailable", "Shepherd is stopping.");
    if (this.requests >= MAX_REQUESTS) return fail(429, "request_limit", "Too many in-flight requests.");
    this.requests++;
    try {
      const extra = await this.options.route?.(request, this);
      if (extra) { for (const [key, value] of headers) extra.headers.set(key, value); return extra; }
      if (url.pathname === `${WEB_API_PREFIX}/providers` && request.method === "GET") return json(200, { providers: this.application.conversation.listProviders() });
      if (request.method === "GET" && url.pathname === `${WEB_API_PREFIX}/health`) return json(200, { ok: true });
      if (url.pathname === `${WEB_API_PREFIX}/host` && request.method === "GET") {
        if (url.searchParams.get("metrics") !== "1") return json(200, await this.host.status());
        const [status, metrics] = await Promise.all([this.host.status(), readHostMetrics()]);
        return json(200, { ...status, metrics });
      }
      if (url.pathname === `${WEB_API_PREFIX}/host/battery` && request.method === "GET") return json(200, { battery: await readHostBattery() });
      if (url.pathname === `${WEB_API_PREFIX}/host/actions` && request.method === "POST") {
        const data = await body(request, ["requestId", "action", "branch", "checkout", "commit"]);
        const requestId = requiredString(data, "requestId", 100);
        if (data.action === "rollback") {
          const checkout = requiredString(data, "checkout", 64);
          const commit = requiredString(data, "commit", 64);
          if (!/^[A-Za-z0-9_-]+$/.test(requestId) || data.branch !== undefined ||
              ![checkout, commit].every(id => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id)) || checkout === commit) {
            throw new WebRequestError(400, "invalid_request", "Expected a valid rollback request.");
          }
          return json(202, this.host.start({ requestId, action: "rollback", checkout, commit }));
        }
        if (data.checkout !== undefined || data.commit !== undefined || !/^[A-Za-z0-9_-]+$/.test(requestId) || (data.action !== "restart" && data.action !== "deploy")) throw new WebRequestError(400, "invalid_request", "Expected a valid requestId and restart or deploy action.");
        const branch = optionalString(data, "branch", 256);
        if (branch && (data.action !== "deploy" || branch.startsWith("-") || /[\s\x00-\x1f]/.test(branch))) throw new WebRequestError(400, "invalid_request", "Invalid deployment branch.");
        return json(202, this.host.start({ requestId, action: data.action, ...(branch ? { branch } : {}) }));
      }
      if (request.method === "GET" && url.pathname === `${WEB_API_PREFIX}/models`) {
        const provider = url.searchParams.get("provider");
        if (url.searchParams.getAll("provider").length > 1 || (provider !== null && !this.application.conversation.listProviders().some(entry => entry.id === provider))) throw new WebRequestError(400, "invalid_query", "Choose a registered provider.");
        const hidden = url.searchParams.get("includeHidden");
        if (url.searchParams.getAll("includeHidden").length > 1 || (hidden !== null && hidden !== "true" && hidden !== "false")) throw new WebRequestError(400, "invalid_query", "includeHidden must be true or false.");
        return json(200, await this.application.conversation.listModels({ ...pagination(url, ["provider", "includeHidden"]), ...(provider ? { provider } : {}), ...(hidden !== null ? { includeHidden: hidden === "true" } : {}) }));
      }
      if (request.method === "POST" && url.pathname === `${WEB_API_PREFIX}/limits/reset`) {
        const data = await body(request, ["provider", "idempotencyKey", "creditId"]);
        const provider = requiredString(data, "provider", 64);
        if (!this.application.conversation.listProviders().some(entry => entry.id === provider && entry.capabilities.accountReset)) return fail(422, "unsupported_capability", "Account reset is unavailable.");
        return json(200, await this.application.conversation.resetAccount(provider, { idempotencyKey: requiredString(data, "idempotencyKey", 100), ...(data.creditId !== undefined ? { creditId: requiredString(data, "creditId", 256) } : {}) }));
      }
      if (request.method === "GET" && url.pathname === `${WEB_API_PREFIX}/limits`) {
        const provider = url.searchParams.get("provider") ?? this.application.conversation.listProviders().find(entry => entry.isDefault)?.id;
        const refresh = url.searchParams.get("refresh");
        if ([...url.searchParams.keys()].some(key => !["provider", "refresh"].includes(key)) || ["provider", "refresh"].some(key => url.searchParams.getAll(key).length > 1) || (refresh !== null && !["true", "false"].includes(refresh)) || !this.application.conversation.listProviders().some(entry => entry.id === provider)) throw new WebRequestError(400, "invalid_query", "Choose a registered provider and valid refresh option.");
        return json(200, await this.application.conversation.readAccount(provider!, refresh === "true"));
      }
      if (request.method === "GET" && url.pathname === `${WEB_API_PREFIX}/threads`) {
        const archived = url.searchParams.get("archived");
        if (archived !== null && archived !== "true" && archived !== "false") throw new WebRequestError(400, "invalid_query", "archived must be true or false.");
        const visible = this.listVisibility();
        const page = await this.application.conversation.listStoredThreads({ ...pagination(url, ["archived"]), archived: archived === "true", sortKey: "updated_at", sortDirection: "desc" }, visible);
        const threads = page.threads.filter(t => visible(t.threadId));
        if (archived !== "true") return json(200, { ...page, threads });
        // These capabilities grant GET access to listed history only, never a live surface.
        const cached = new Map(Array.from(this.previews, ([id, entry]) => [entry.threadId, { id, entry }]));
        const previews = threads.map(({ threadId }) => {
          const previous = cached.get(threadId);
          if (previous && this.previews.has(previous.id)) {
            this.previews.delete(previous.id);
            this.previews.set(previous.id, previous.entry);
            return { threadId, id: previous.id };
          }
          const id = "archive-" + randomUUID();
          if (this.previews.size >= 2048) this.previews.delete(this.previews.keys().next().value!);
          this.previews.set(id, { threadId, images: new WebImages(id) });
          return { threadId, id };
        });
        return json(200, { ...page, threads, previews });
      }
      if (url.pathname === `${WEB_API_PREFIX}/conversations`) {
        if (request.method === "GET") {
          if (!this.entries.size && !this.detached.size) return json(200, { conversations: [] });
          const teams = this.options.teams?.();
          const visible = this.listVisibility(teams);
          const activity = activityReader(teams ?? [], id => {
            const pending = this.context.approvals.listApprovals(id).filter(item => item.status === "pending");
            const questions = pending.filter(item => item.kind === "question").length;
            let state;
            try { state = this.context.ingress.getThreadState(id); } catch { /* No live session for a stored member. */ }
            return { running: !!state?.activeTurnId, background: !!state?.backgroundTaskCount,
              failed: this.failures.has(id), questions, reviews: pending.length - questions };
          });
          const seen = new Set<string>();
          const conversations = [...this.entries.values()].filter(e => e.threadId && visible(e.threadId)).map(entry => {
            seen.add(entry.threadId!);
            return { ...this.summary(entry), ...activity(entry.threadId!) };
          });
          const detached: DetachedConversation[] = [];
          for (const entry of [...this.detached.values(), ...(teams ?? []).filter(g => g.lifecycle === "active").map(g =>
            ({ threadId: g.managerThreadId, project: g.project, name: g.name }))]) {
            if (seen.has(entry.threadId) || !visible(entry.threadId)) continue;
            seen.add(entry.threadId);
            const summary = activity(entry.threadId);
            if (summary.activity || summary.workers !== undefined) detached.push({ ...entry, ...summary });
          }
          return json(200, { conversations, ...(detached.length && { detached }) });
        }
        if (request.method === "POST") {
          const data = await body(request, ["project", "threadId", "provider"]);
          if (data.provider !== undefined && (typeof data.provider !== "string" || !this.application.conversation.listProviders().some(entry => entry.id === data.provider))) throw new WebRequestError(400, "invalid_request", "Choose an available provider.");
          if (data.threadId && data.provider !== undefined) throw new WebRequestError(400, "invalid_request", "An existing thread determines its provider.");
          return json(201, await this.create(optionalString(data, "project", 4096), optionalString(data, "threadId", 256), undefined, undefined, data.provider as AgentProvider | undefined));
        }
      }
      const restore = /^\/api\/threads\/([^/]+)\/unarchive$/.exec(url.pathname);
      if (restore && request.method === "POST") {
        await body(request, []);
        // URL.pathname retains the encoded colon in provider-scoped IDs.
        let threadId: string;
        try { threadId = decodeURIComponent(restore[1]!); }
        catch { throw new WebRequestError(400, "invalid_request", "Malformed thread identifier."); }
        if (threadId.length > 256 || !/^[A-Za-z0-9_-]+(?::[A-Za-z0-9_-]+)?$/.test(threadId))
          throw new WebRequestError(400, "invalid_request", "Invalid thread identifier.");
        if (this.options.mutationAllowed?.(threadId) === false)
          throw new WebRequestError(403, "worker_read_only", "Worker conversations are read-only. Ask their manager to act.");
        const attached = [...this.entries.values()].find((entry) => entry.threadId === threadId);
        const operation = () => webControl(this.application, { type: "thread.unarchive", threadId });
        if (attached) await this.mutate(attached, operation); else await operation();
        for (const [id, entry] of this.previews) if (entry.threadId === threadId) this.previews.delete(id);
        return json(200, { ok: true });
      }
      const match = /^\/api\/conversations\/([^/]+)(?:\/(messages|interrupt|turns|approvals|events|images|settings|models|model|effort|context|skills|skills-reload|rename|archive|fork|compact|revert)(?:\/([^/]+))?)?$/.exec(url.pathname);
      if (!match) return fail(404, "not_found", "Route not found.");
      const preview = this.previews.get(match[1]!);
      if (preview && request.method === "GET" && this.listVisibility()(preview.threadId)) {
        if (match[2] === "images" && match[3]) return await preview.images.response(match[3], headers, request.headers);
        if (match[2] === "turns" && !match[3]) {
          const history = await this.application.conversation.listThreadTurns(preview.threadId, { ...pagination(url), itemsView: "full", sortDirection: "desc" });
          if (this.previews.get(match[1]!) !== preview || !this.listVisibility()(preview.threadId)) throw new WebRequestError(404, "conversation_not_found", "Conversation is no longer available.");
          return json(200, { ...history, revision: 0, data: history.data.map(turn => ({ ...turn,
            items: turn.items.map(item => presentHistoryItem(item, turn.id, preview.images)) })) });
        }
      }
      const entry = this.entries.get(match[1]!);
      if (!entry?.threadId) return fail(404, "conversation_not_found", "Conversation not found. Resume its stored thread after a host restart.");
      const threadId = entry.threadId;
      const action = match[2];
      if (match[3] && action !== "approvals" && action !== "images") return fail(404, "not_found", "Route not found.");
      if (!action && request.method === "GET") return json(200, { ...this.summary(entry), hostInstanceId: this.host.instanceId, state: this.context.ingress.getThreadState(threadId) });
      if (!action && request.method === "DELETE") {
        await this.mutate(entry, async () => {
          const { id: _id, ...summary } = this.summary(entry);
          this.remove(entry);
          if (this.detached.size >= 256) this.detached.delete(this.detached.keys().next().value!);
          this.detached.set(threadId, summary);
        });
        return json(200, { ok: true });
      }
      if ((action === "rename" || action === "archive" || action === "fork") && request.method === "POST") {
        const data = await body(request, action === "rename" ? ["name"] : []);
        const name = action === "rename" ? requiredString(data, "name", 200).trim() : "";
        return await this.mutate(entry, async () => {
          if (action !== "rename" && (this.context.ingress.getThreadState(threadId).activeTurnId || this.context.approvals.listApprovals(threadId).some((approval) => approval.status === "pending"))) {
            throw new WebRequestError(409, "conversation_active", "Stop the current turn and resolve pending approvals before archiving or forking.");
          }
          if (action === "fork") return json(201, await this.create(entry.project, undefined, threadId, entry.id));
          if (action === "archive") this.options.beforeArchive?.(threadId);
          await webControl(this.application, action === "rename"
            ? { type: "thread.rename", surfaceId: entry.id, name }
            : { type: "thread.archive", surfaceId: entry.id });
          if (action === "archive") this.remove(entry);
          return json(200, { ok: true });
        });
      }
      if ((action === "compact" || action === "revert") && request.method === "POST") {
        const data = await body(request, action === "revert" ? ["beforeTurnId"] : []);
        const beforeTurnId = action === "revert" ? requiredString(data, "beforeTurnId", 256) : null;
        return await this.mutate(entry, async () => {
          if (this.context.ingress.getThreadState(threadId).activeTurnId || this.context.approvals.listApprovals(threadId).some((approval) => approval.status === "pending")) {
            throw new WebRequestError(409, "conversation_active", "Stop the active turn and resolve approvals before compacting or reverting.");
          }
          const revision = entry.historyRevision;
          try {
            await webControl(this.application, action === "compact"
              ? { type: "thread.compact", surfaceId: entry.id }
              : { type: "thread.revert", surfaceId: entry.id, beforeTurnId: beforeTurnId! });
          } finally {
            // A failed transport can still have applied the revert upstream.
            if (action === "revert" && entry.historyRevision === revision) {
              entry.historyRevision++;
              entry.feed.invalidateHistory();
            }
          }
          return json(200, { ok: true });
        });
      }
      if (action === "skills" && request.method === "GET") {
        return json(200, await this.application.conversation.listSkills(threadId, {}));
      }
      if (action === "skills-reload" && request.method === "POST") {
        await body(request, []);
        return await this.mutate(entry, async () => json(200, await this.application.conversation.listSkills(threadId, { refresh: true })));
      }
      if (action === "skills" && request.method === "POST") {
        const data = await body(request, ["path", "enabled"]);
        const path = requiredString(data, "path", 4096);
        if (typeof data.enabled !== "boolean") throw new WebRequestError(400, "invalid_request", "enabled must be a boolean.");
        const enabled = data.enabled;
        return await this.mutate(entry, async () => {
          const result = await webControl(this.application, { type: "skill.set-enabled", surfaceId: entry.id, path, enabled });
          if (result.type !== "skill.set-enabled" || !result.ok) throw new Error("Unexpected skill response.");
          return json(200, { enabled: result.appliedEnabled });
        });
      }
      if (action === "settings" && request.method === "GET") {
        const model = this.application.conversation.getThreadModel(threadId);
        const result = await webControl(this.application, { type: "effort.get", surfaceId: entry.id });
        if (result.type !== "effort.get" || !result.ok) throw new Error("Unexpected effort response.");
        const current = model.currentModel && model.currentModel !== result.state.model
          ? await this.application.conversation.getThreadEffort(threadId, model.currentModel) : result.state;
        const capabilities = (state: typeof result.state) => ({
          inputModalities: state.inputModalities, supportedEfforts: state.supportedEfforts, defaultEffort: state.defaultEffort,
        });
        return json(200, { model, effort: result.state, modelCapabilities: { current: capabilities(current), next: capabilities(result.state) } });
      }
      if (action === "models" && request.method === "GET") {
        const result = await webControl(this.application, { type: "models.list", surfaceId: entry.id, ...pagination(url) });
        if (result.type !== "models.list") throw new Error("Unexpected models response.");
        return json(200, result.models);
      }
      if (action === "context" && request.method === "GET") {
        const result = await webControl(this.application, { type: "context.read", surfaceId: entry.id });
        if (result.type !== "context.read" || !result.ok) throw new Error("Unexpected context response.");
        return json(200, { threadId: result.threadId, tokenUsage: result.tokenUsage });
      }
      if ((action === "model" || action === "effort") && request.method === "POST") {
        const data = await body(request, [action]);
        const operation = action === "model"
          ? { type: "model.set" as const, surfaceId: entry.id, requestedModel: requiredString(data, "model", 256) }
          : { type: "effort.set" as const, surfaceId: entry.id, effort: effortSelection(data) };
        await this.mutate(entry, () => webControl(this.application, operation));
        return json(200, { ok: true });
      }
      if (action === "images" && match[3] && request.method === "GET") return await entry.images.response(match[3], headers, request.headers);
      if (action === "events" && request.method === "GET") {
        const stream = entry.feed.open(request.headers.get("last-event-id"), request.signal);
        headers.set("content-type", "text/event-stream");
        headers.set("x-accel-buffering", "no");
        return new Response(stream, { headers });
      }
      if (action === "turns" && request.method === "GET") {
        const historyRevision = entry.historyRevision;
        const history = await this.application.conversation.listThreadTurns(threadId, { ...pagination(url), itemsView: "full", sortDirection: "desc" });
        if (historyRevision !== entry.historyRevision) throw new WebRequestError(409, "history_changed", "History changed. Reload conversation history.");
        return json(200, { ...history, revision: historyRevision, data: history.data.map((turn) => ({ ...turn, items: turn.items.map((item) => presentHistoryItem(item, turn.id, entry.images)) })) });
      }
      if (action === "approvals" && !match[3] && request.method === "GET") return json(200, { approvals: this.context.approvals.listApprovals(threadId) });
      if (action === "messages" && request.method === "POST") {
        return await this.mutate(entry, async () => {
          if (this.messageRequests >= 2) throw new WebRequestError(429, "request_limit", "Too many messages are being uploaded. Try again shortly.");
          this.messageRequests++;
          try {
            const data = await body(request, ["text", "images"], WEB_MESSAGE_MAX_BODY_BYTES);
            if (typeof data.text !== "string" || data.text.length > 32768) throw new WebRequestError(400, "invalid_request", "text must be a string of at most 32768 characters.");
            const text = data.text;
            const images = readImageInputs(data.images);
            if (!text.trim() && !images.length) throw new WebRequestError(400, "invalid_request", "Add a message or an image.");
            const input = [...(text.trim() ? [toTextUserInput(text)] : []), ...images.map((url) => ({ type: "image" as const, url }))];
            return json(200, await executeTurnRouting({ conversation: this.context.ingress }, {
              surface: { adapter: this.options.adapter ?? "web", surfaceId: entry.id, content: text, input, isCommand: false, isDirectAddressed: true },
              handled: false, threadId, input,
            }));
          } finally { this.messageRequests--; }
        });
      }
      if (action === "interrupt" && request.method === "POST") {
        const data = await body(request, ["turnId"]);
        const turnId = optionalString(data, "turnId", 256);
        await this.mutate(entry, () => this.application.conversation.interruptTurn(threadId, turnId));
        return json(200, { ok: true });
      }
      if (action === "approvals" && match[3] && request.method === "POST") {
        const data = await body(request, ["decision", "reason", "answers"]);
        const decision = requiredString(data, "decision", 128);
        const reason = optionalString(data, "reason");
        let approvalId: string;
        try { approvalId = decodeURIComponent(match[3]); } catch { throw new WebRequestError(400, "invalid_request", "Malformed approval identifier."); }
        if (approvalId.length > 256) throw new WebRequestError(400, "invalid_request", "Approval identifier is too long.");
        await this.mutate(entry, () => this.context.approvals.applyApprovalDecision(threadId, approvalId, { decision, ...(reason ? { reason } : {}), ...(data.answers !== undefined ? { answers: data.answers as UserQuestionAnswers } : {}) }));
        return json(200, { ok: true });
      }
      return fail(405, "method_not_allowed", "Method is not supported for this route.");
    } catch (error) {
      if (error instanceof UnsupportedModelInputError) return fail(422, "unsupported_model_input", error.message);
      if (error instanceof UnsupportedProviderOperationError) return fail(422, "unsupported_provider_operation", error.message);
      if (error instanceof ProviderApprovalPendingError) return fail(409, "approval_pending", error.message);
      if (error instanceof ProviderUnavailableError) return fail(503, "provider_unavailable", error.message);
      if (error instanceof WebRequestError) return fail(error.status, error.code, error.message);
      if (error instanceof BodyTooLargeError) return fail(413, "body_too_large", `Request body exceeds ${formatBytes(error.maxBytes)}.`);
      if (error instanceof ThreadBindingConflictError) return fail(409, "thread_in_use", error.message);
      if (error instanceof ApprovalDecisionError) return fail(error.code === "approval_not_found" ? 404 : error.code === "invalid_decision" ? 400 : 409, error.code, error.message);
      if (error instanceof ApplicationActionError && error.failure.code === "restart_pending") return fail(503, "restart_pending", "Shepherd is restarting once running work finishes. Send this again after it is back.");
      if (error instanceof ApplicationActionError && error.failure.code === "workspace_unavailable") return fail(409, "workspace_unavailable", "The conversation’s saved workspace is missing or unavailable. Restore its original directory before resuming.");
      if (error instanceof ApplicationActionError) return fail(409, error.failure.code, "An application prerequisite is not satisfied.");
      console.error("Web API operation failed:", error);
      return fail(502, "operation_failed", "The backend operation failed. Check host logs.");
    } finally { this.requests--; }
  }

  presentSignal(signal: RegisteredSignal): void {
    this.entries.get(signal.target.delivery.surfaceId)?.feed.publish("signal", signal.envelope);
  }

  dispose(): void {
    this.stopping = true;
    const failures: unknown[] = [];
    for (const entry of this.entries.values()) {
      try { this.remove(entry); } catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, "Web conversation cleanup failed.");
  }

  private listVisibility(teams?: SwarmGroup[]) {
    // Defer the snapshot until the first row and never reuse it for mutations.
    let hidden: ReadonlySet<string> | undefined;
    return (threadId: string) => {
      hidden ??= this.options.hiddenThreadIds?.(teams);
      return !hidden?.has(threadId) && this.options.visible?.(threadId) !== false;
    };
  }
  listConversations(): SurfaceConversation[] { return [...this.entries.values()].filter(entry => entry.threadId).map(entry => this.summary(entry)); }

  detachConversation(id: string): void {
    const entry = this.entries.get(id);
    if (entry) this.remove(entry);
  }

  /** Apply a role's instructions to an already-open surface handle. */
  async updateInstructions(id: string, instructions: string): Promise<void> {
    const entry = this.entries.get(id);
    if (!entry?.threadId) throw new WebRequestError(404, "conversation_not_found", "Conversation not found.");
    try { await this.mutate(entry, () => this.application.updateSurfaceInstructions(id, instructions), true); }
    catch (error) {
      if (error instanceof Error && error.message === "thread_active") throw new WebRequestError(409, "conversation_active", "Stop the conversation and resolve pending approvals before attaching it as a worker.");
      throw error;
    }
  }

  private summary(entry: Entry): SurfaceConversation {
    const threadId = entry.threadId!;
    const provider = this.application.conversation.getThreadProvider?.(threadId);
    const name = this.application.conversation.getLoadedThreadName?.(threadId);
    return { id: entry.id, threadId, project: entry.project, ...(provider && { provider }), ...(name && { name }) };
  }
  private available(): void {
    if (this.stopping || this.context.isQuiescing()) throw new WebRequestError(503, "unavailable", "Shepherd is stopping.");
  }
  private remove(entry: Entry): void {
    entry.feed.close();
    this.entries.delete(entry.id);
    this.application.disposeSurface(entry.id);
  }
  async create(project: string | undefined, threadId?: string, sourceThreadId?: string, sourceSurfaceId?: string, provider?: AgentProvider, instructions?: string, internal = false): Promise<SurfaceConversation> {
    this.available();
    instructions ??= this.options.instructions?.(threadId);
    if (!internal && threadId && this.options.mutationAllowed?.(threadId) === false) {
      throw new WebRequestError(403, "worker_read_only", "Worker conversations are read-only. Ask their manager to act.");
    }
    if (threadId) {
      const existing = this.listConversations().find(c => c.threadId === threadId);
      if (existing) return existing;
    }
    if (!threadId && !project) throw new WebRequestError(400, "invalid_request", "A project is required for a new conversation.");
    if (threadId && (threadId.trim() !== threadId || /[\u0000-\u001f\u007f]/.test(threadId))) {
      throw new WebRequestError(400, "invalid_request", "threadId must be an opaque identifier without control characters or surrounding whitespace.");
    }
    if (this.entries.size >= (this.options.maxConversations ?? MAX_CONVERSATIONS)) throw new WebRequestError(429, "conversation_limit", "Detach an existing conversation before opening another.");
    if (threadId && this.resuming.has(threadId)) throw new WebRequestError(409, "thread_in_use", "Thread resume is already in progress.");
    const id = randomUUID();
    const entry: Entry = { id, images: new WebImages(id), threadId: null, project: project ?? "", busy: false, historyRevision: 0, feed: new WebEventFeed() };
    this.entries.set(entry.id, entry);
    if (threadId) this.resuming.add(threadId);
    try {
      // Resume derives the workspace from the thread; legacy project input cannot override it.
      if (sourceSurfaceId) {
        const inherited = this.application.inheritSurfaceProject?.(entry.id, sourceSurfaceId);
        if (!inherited) throw new Error("Fork project binding is unavailable.");
        entry.project = inherited;
      } else if (!threadId) {
        const selected = await this.application.setSurfaceProject(entry.id, project!);
        entry.project = selected.repoSlug;
      }
      this.available();
      if (sourceThreadId) {
        const fork = await webControl(this.application, { type: "thread.fork", surfaceId: entry.id, sourceThreadId });
        if (fork.type !== "thread.fork" || !fork.ok) throw new Error("Unexpected fork response.");
        entry.threadId = fork.threadId;
      } else entry.threadId = threadId
        ? await this.application.switchSurfaceThread(entry.id, threadId, instructions)
        : await this.application.createSurfaceThread(entry.id, provider, instructions);
      this.available();
      if (threadId) entry.project = this.application.getSurfaceProject(entry.id) ?? "";
      this.detached.delete(entry.threadId);
      return this.summary(entry);
    } catch (error) { this.remove(entry); throw error; }
    finally { if (threadId) this.resuming.delete(threadId); }
  }
  isMutating(threadId: string) {
    return [...this.entries.values()].some(entry => entry.threadId === threadId && entry.busy);
  }
  private async mutate<T>(entry: Entry, operation: () => Promise<T>, internal = false): Promise<T> {
    this.available();
    if (this.entries.get(entry.id) !== entry) throw new WebRequestError(404, "conversation_not_found", "Conversation was detached.");
    if (entry.busy) throw new WebRequestError(409, "conversation_busy", "Another operation is in progress; retry after it completes.");
    entry.busy = true;
    try {
      if (!internal && entry.threadId && this.options.mutationAllowed?.(entry.threadId) === false) {
        throw new WebRequestError(403, "worker_read_only", "Worker conversations are read-only. Ask their manager to act.");
      }
      return await operation();
    }
    finally { entry.busy = false; }
  }
}
