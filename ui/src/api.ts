import { createContext, useContext } from "react";
import { sharedRead } from "./shared-read";
import { prefixFor } from "./device";
import type { SurfaceConversation } from "../../shared/protocol/conversation";
import type { ProviderDescriptor } from "../../shared/protocol/providers";
import type { ProviderAccountLimits } from "../../shared/protocol/account_limits";
import type { UserQuestionAnswers } from "../../shared/protocol/user_questions";
import type { WebHostAction, WebHostOperation, WebHostStatus, WebHostBatteryResponse } from "../../shared/protocol/host";
import type { WebSkillsResponse, WebSkillResponse, WebSettingsResponse, WebModelsResponse, WebContextResponse, WebResetRequest } from "../../shared/protocol/web";
import { type WebApprovalsResponse, type WebConversationsResponse, type WebConversationState, type WebCreateConversation, type WebEventData, type WebHistoryResponse, type WebMessageResponse, type WebThreadsResponse } from "../../shared/protocol/web";

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}
export function isFleetUnavailable(error: unknown) {
  return error instanceof ApiError && error.status === 503 && error.code === "fleet_unavailable";
}
export async function checked(response: Response): Promise<Response> {
  if (response.ok) return response;
  const data = await response.json().catch(() => null);
  throw new ApiError(response.status, data?.error?.code ?? "request_failed", data?.error?.message ?? `Request failed (${response.status}).`);
}
function requester(devicePrefix: string) {
  return async function request<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(60_000);
    const response = await fetch(`${devicePrefix}${path}`, {
      method, credentials: "omit", cache: "no-store",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    return (await checked(response)).json() as Promise<T>;
  };
}
const conversationPath = (id: string) => `/conversations/${encodeURIComponent(id)}`;
const page = (cursor?: string, limit = 30) => `?limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
/** Turns per history page. A turn can hold hundreds of items, so pages stay small; earlier turns
 * load as the reader asks for them. */
const HISTORY_PAGE_TURNS = 10;
export function apiFor(deviceId: string) {
  const devicePrefix = prefixFor(deviceId);
  const request = requester(devicePrefix);
  const settings = sharedRead((id, signal) => request<WebSettingsResponse>(`${conversationPath(id)}/settings`, "GET", undefined, signal));
  const context = sharedRead((id, signal) => request<WebContextResponse>(`${conversationPath(id)}/context`, "GET", undefined, signal));
  async function changeSettings(id: string, path: string, body: unknown) {
    const result = await request(`${conversationPath(id)}/${path}`, "POST", body);
    settings.invalidate(id);
    return result;
  }
  return {
    deviceId, devicePrefix, request,
    streamConversation: streamFor(devicePrefix),
    providers: (signal?: AbortSignal) => request<{ providers: ProviderDescriptor[] }>("/providers", "GET", undefined, signal),
    account: (provider: string, signal?: AbortSignal, refresh = false) => request<ProviderAccountLimits>(`/limits?provider=${encodeURIComponent(provider)}${refresh ? "&refresh=true" : ""}`, "GET", undefined, signal),
    resetAccount: (provider: string, input: WebResetRequest) => request<{ outcome: "reset" | "already_redeemed" | "nothing_to_reset" | "no_credit" }>("/limits/reset", "POST", { provider, ...input }, undefined),
    host: (signal?: AbortSignal) => request<WebHostStatus>("/host", "GET", undefined, signal),
    deviceStatus: (signal: AbortSignal) => request<WebHostStatus>("/host?metrics=1", "GET", undefined, signal),
    hostBattery: (signal?: AbortSignal) => request<WebHostBatteryResponse>("/host/battery", "GET", undefined, signal),
    hostAction: (input: WebHostAction) => request<WebHostOperation>("/host/actions", "POST", input),
    compact: (id: string) => request(`${conversationPath(id)}/compact`, "POST", {}),
    revert: (id: string, beforeTurnId: string) => request(`${conversationPath(id)}/revert`, "POST", { beforeTurnId }),
    skills: (id: string, signal?: AbortSignal) => request<WebSkillsResponse>(`${conversationPath(id)}/skills`, "GET", undefined, signal),
    reloadSkills: (id: string) => request<WebSkillsResponse>(`${conversationPath(id)}/skills-reload`, "POST", {}),
    setSkill: (id: string, path: string, enabled: boolean) => request<WebSkillResponse>(`${conversationPath(id)}/skills`, "POST", { path, enabled }),
    settings: settings.read,
    observeSettings: settings.observe,
    providerModels: (provider: string, cursor?: string, signal?: AbortSignal) => request<WebModelsResponse>(`/models${page(cursor)}&provider=${encodeURIComponent(provider)}`, "GET", undefined, signal),
    models: (id: string, cursor?: string, signal?: AbortSignal) => request<WebModelsResponse>(`${conversationPath(id)}/models${page(cursor)}`, "GET", undefined, signal),
    context: context.read,
    setModel: (id: string, model: string) => changeSettings(id, "model", { model }),
    setEffort: (id: string, effort: import("../../shared/protocol/requests").EffortSelection) => changeSettings(id, "effort", { effort }),
    conversations: (signal?: AbortSignal) => request<WebConversationsResponse>("/conversations", "GET", undefined, signal),
    threads: (cursor?: string, signal?: AbortSignal, archived = false, limit = 30) => request<WebThreadsResponse>(`/threads${page(cursor, limit)}&archived=${archived}`, "GET", undefined, signal),
    create: (input: WebCreateConversation) => request<SurfaceConversation>("/conversations", "POST", input),
    state: (id: string, signal?: AbortSignal) => request<WebConversationState>(conversationPath(id), "GET", undefined, signal),
    history: (id: string, cursor?: string, signal?: AbortSignal) => request<WebHistoryResponse>(`${conversationPath(id)}/turns${page(cursor, HISTORY_PAGE_TURNS)}`, "GET", undefined, signal),
    approvals: (id: string, signal?: AbortSignal) => request<WebApprovalsResponse>(`${conversationPath(id)}/approvals`, "GET", undefined, signal),
    send: (id: string, text: string, images: string[] = []) => request<WebMessageResponse>(`${conversationPath(id)}/messages`, "POST", { text, images }),
    interrupt: (id: string) => request(`${conversationPath(id)}/interrupt`, "POST", {}),
    decide: (id: string, approvalId: string, decision: string, answers?: UserQuestionAnswers, reason?: string) => request(`${conversationPath(id)}/approvals/${encodeURIComponent(approvalId)}`, "POST", { decision, answers, reason }),
    rename: (id: string, name: string) => request(`${conversationPath(id)}/rename`, "POST", { name }),
    archive: (id: string) => request(`${conversationPath(id)}/archive`, "POST", {}),
    fork: (id: string) => request<SurfaceConversation>(`${conversationPath(id)}/fork`, "POST", {}),
    restore: (threadId: string) => request(`/threads/${encodeURIComponent(threadId)}/unarchive`, "POST", {}),
    detach: (id: string) => request(conversationPath(id), "DELETE"),
  };
}
export const api = apiFor("");
export const ApiContext = createContext(api);
export const useApi = () => useContext(ApiContext);

export type StreamEvent<Events = WebEventData> = { [K in keyof Events]: { id: string; type: K; data: Events[K] } }[keyof Events];

/** SSE framing across arbitrary UTF-8/chunk/CRLF boundaries, without unbounded buffering. */
export async function readEvents<Events = WebEventData>(body: ReadableStream<Uint8Array>, receive: (event: StreamEvent<Events>) => void, progress: () => void = () => {}, signal?: AbortSignal, eventTypes: readonly string[] = ["bridge", "signal", "reset"]): Promise<void> {
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener("abort", cancel, { once: true });
  const decoder = new TextDecoder();
  let pending = "";
  let fields: string[] = [];
  let size = 0;
  function line(value: string) {
    if (value.endsWith("\r")) value = value.slice(0, -1);
    if (value === "") {
      const valueOf = (prefix: string) => fields.filter((field) => field.startsWith(prefix)).map((field) => field.slice(prefix.length).replace(/^ /, ""));
      const type = valueOf("event:").at(-1);
      const id = valueOf("id:").at(-1) ?? "";
      const data = valueOf("data:").join("\n");
      fields = []; size = 0;
      if (data && eventTypes.includes(type ?? "")) receive({ id, type, data: JSON.parse(data) } as StreamEvent<Events>);
    } else if (!value.startsWith(":")) {
      fields.push(value); size += value.length;
      if (size > 262_144) throw new Error("Event exceeds the client buffer limit.");
    }
  }
  try {
    while (!signal?.aborted) {
      const { done, value } = await reader.read();
      if (done || signal?.aborted) return;
      progress();
      if (signal?.aborted) return;
      pending += decoder.decode(value, { stream: true });
      let newline: number;
      while ((newline = pending.indexOf("\n")) >= 0) {
        // Switching conversations can abort while a chunk still contains events.
        if (signal?.aborted) return;
        line(pending.slice(0, newline)); pending = pending.slice(newline + 1);
      }
      if (pending.length > 262_144) throw new Error("Event exceeds the client buffer limit.");
    }
  } finally { signal?.removeEventListener("abort", cancel); await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function streamFor(devicePrefix: string) {
  return async function streamConversation(id: string, cursor: string | null, signal: AbortSignal, ready: () => void, receive: (event: StreamEvent) => void) {
    const idle = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const heartbeat = () => { clearTimeout(timer); timer = setTimeout(() => idle.abort(), 45_000); };
    heartbeat();
    const streamSignal = AbortSignal.any([signal, idle.signal]);
    try {
      const response = await checked(await fetch(`${devicePrefix}${conversationPath(id)}/events`, {
        signal: streamSignal, credentials: "omit", cache: "no-store", headers: cursor ? { "Last-Event-ID": cursor } : {},
      }));
      if (!response.body) throw new Error("Event stream is unavailable.");
      if (streamSignal.aborted) { await response.body.cancel().catch(() => {}); return; }
      ready();
      await readEvents(response.body, receive, heartbeat, streamSignal);
    } finally { clearTimeout(timer!); }
  };
}
export const streamConversation = api.streamConversation;

export function explainError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "thread_in_use") return "This conversation is attached elsewhere. Detach it there, then try again.";
    if (error.code === "origin_denied") return "This address is not allowed. Add the UI’s exact origin to SHEPHERD_WEB_ORIGINS and restart the host.";
    if (error.code === "conversation_busy") return "Another action is in progress. Wait a moment, then try again.";
    if (error.code === "conversation_not_found") return "The host restarted or this conversation was detached. Resume the stored conversation to continue.";
    return error.message;
  }
  return "Could not reach Shepherd. Check your connection and try again.";
}
