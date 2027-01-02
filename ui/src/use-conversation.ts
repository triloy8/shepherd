import type { SurfaceConversation } from "../../shared/protocol/conversation";
import type { ProviderCapabilities } from "../../shared/protocol/provider_capabilities";
import type { WebSettingsResponse } from "../../shared/protocol/web";
import type { UserQuestionAnswers } from "../../shared/protocol/user_questions";
import { startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ApprovalRecord } from "../../shared/protocol/approvals";
import type { WebBridgeEvent } from "../../shared/protocol/web";
import { delay, snapshotRefresh } from "./snapshot-refresh";
import { useApi, ApiError, explainError, isFleetUnavailable } from "./api";
import { acceptUserMessage, emptyChat, mergeHistory, reduceBridge, type ChatState } from "./chat-state";

export type Connection = "connecting" | "online" | "reconnecting" | "detached";
export function useConversation(conversation: SurfaceConversation | null) {
  const api = useApi();
  const [chat, setChat] = useState<ChatState>(emptyChat);
  const chatRef = useRef(chat);
  useLayoutEffect(() => { chatRef.current = chat; }, [chat]);
  const [capabilities, setCapabilities] = useState<ProviderCapabilities | null>(null);
  const [modelCapabilities, setModelCapabilities] = useState<WebSettingsResponse["modelCapabilities"] | null>(null);
  const [approvals, setApprovals] = useState<ApprovalRecord[]>([]);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [metadataRevision, setMetadataRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [lostInstance, setLostInstance] = useState<string>();
  const [stateId, setStateId] = useState(conversation?.id);
  const refreshRef = useRef<() => Promise<boolean>>(async () => false);
  const replaceRef = useRef(refreshRef.current);
  const olderRequest = useRef<AbortController | null>(null);
  const identity = useRef(conversation?.id);
  const onlineRef = useRef(false);
  useLayoutEffect(() => {
    identity.current = conversation?.id;
    onlineRef.current = connection === "online" && stateId === conversation?.id;
    return () => { onlineRef.current = false; identity.current = undefined; };
  }, [conversation?.id, connection, stateId]);
  const actionRef = useRef(false);
  const actionEpoch = useRef(0);
  const historyEpoch = useRef(0);
  const historyRevision = useRef<number | null>(null);
  const historyExpanded = useRef(false);

  const hasSettings = capabilities?.modelCatalog || capabilities?.modelSelection || capabilities?.effortSelection;
  useEffect(() => {
    if (!conversation || stateId !== conversation.id || !hasSettings || connection !== "online") return;
    const abort = new AbortController();
    const unsubscribe = api.observeSettings(conversation.id, value => setModelCapabilities(value?.modelCapabilities ?? null));
    // Metadata is optional and must never gate history or stream recovery.
    void api.settings(conversation.id, abort.signal).catch(() => {});
    return () => { unsubscribe(); abort.abort(); };
  }, [api, conversation?.id, stateId, hasSettings, connection, chat.activeTurnId, metadataRevision]);

  useEffect(() => {
    setSyncError(null);
    actionEpoch.current++;
    setLostInstance(undefined);
    setStateId(conversation?.id);
    historyEpoch.current++; historyRevision.current = null;
    setChat(emptyChat()); setCapabilities(null); setModelCapabilities(null); setApprovals([]); setError(null); setHistoryCursor(null);
    setConnection("connecting"); setBusy(false); actionRef.current = false;
    setLoadingHistory(false); setOlderError(null); historyExpanded.current = false;
    if (!conversation) { refreshRef.current = async () => false; return; }
    const id = conversation.id;
    const abort = new AbortController();
    const current = () => !abort.signal.aborted && identity.current === id;
    let cursor: string | null = null;
    let transport: AbortController | undefined;
    const offline = () => { if (!current()) return; transport?.abort(); setConnection("reconnecting"); };
    const check = () => {
      if (!current() || !navigator.onLine) return;
      setMetadataRevision(value => value + 1);
      void refresh(false);
    };
    // The stream reconnects on its own and reads an authoritative snapshot when ready.
    const online = () => { if (current() && !transport?.signal.aborted) void refresh(false); };
    const visible = () => { if (document.visibilityState === "visible") check(); };
    window.addEventListener("offline", offline);
    window.addEventListener("online", online);
    document.addEventListener("visibilitychange", visible);
    let turnRevision = 0;
    let instance: string | undefined;
    const missing = (error: unknown) => {
      if (!current()) return false;
      if (error instanceof ApiError && error.code === "conversation_not_found") {
        setLostInstance(instance);
        setConnection("detached"); setError(explainError(error)); olderRequest.current?.abort(); abort.abort(); return true;
      }
      return false;
    };
    const { refresh, soon, replace } = snapshotRefresh(abort.signal, async signal => {
      const revision = turnRevision;
      const epoch = historyEpoch.current;
      const valid = () => current() && !signal.aborted;
      const stateRequest = api.state(id, signal).then(({ state, hostInstanceId }) => {
        if (!valid()) return;
        instance = hostInstanceId;
        setCapabilities(state.capabilities ?? null);
        if (revision === turnRevision) setChat(chat => valid() && revision === turnRevision && chat.activeTurnId !== state.activeTurnId
          ? { ...chat, activeTurnId: state.activeTurnId } : chat);
      });
      const historyRequest = api.history(id, undefined, signal).then(history => {
        if (!valid() || epoch !== historyEpoch.current) return;
        const replaced = historyRevision.current !== null && historyRevision.current !== history.revision;
        if (replaced) {
          olderRequest.current?.abort();
          historyEpoch.current++; historyExpanded.current = false; setLoadingHistory(false); setOlderError(null);
        }
        historyRevision.current = history.revision;
        const applyEpoch = historyEpoch.current;
        startTransition(() => setChat(chat => valid() && applyEpoch === historyEpoch.current
          ? mergeHistory(replaced ? { ...emptyChat(), activeTurnId: chat.activeTurnId } : chat, history.data) : chat));
        if (!historyExpanded.current) setHistoryCursor(history.nextCursor);
      });
      const approvalRequest = api.approvals(id, signal).then(pending => {
        if (valid()) setApprovals(pending.approvals.filter(approval => approval.status === "pending"));
      });
      const results = await Promise.allSettled([stateRequest, historyRequest, approvalRequest]);
      if (!valid()) return "failure";
      let conflict = false;
      let message: string | null = null;
      for (const result of results) if (result.status === "rejected") {
        const error = result.reason;
        if (missing(error)) return "failure";
        if (error instanceof ApiError && error.code === "history_changed") conflict = true;
        if (!isFleetUnavailable(error)) message ??= explainError(error);
      }
      setSyncError(message);
      if (conflict) return "conflict";
      return results[0].status === "fulfilled" && results[1].status === "fulfilled" ? "success" : "failure";
    });
    refreshRef.current = refresh;
    replaceRef.current = replace;
    let pendingDeltas: WebBridgeEvent[] = [];
    let deltaFrame: number | undefined;
    const flushDeltas = () => {
      if (deltaFrame !== undefined) cancelAnimationFrame(deltaFrame);
      deltaFrame = undefined;
      const events = pendingDeltas; pendingDeltas = [];
      const epoch = historyEpoch.current;
      if (events.length && current()) setChat((chat) => current() && epoch === historyEpoch.current ? events.reduce(reduceBridge, chat) : chat);
    };
    void (async () => {
      let failures = 0;
      while (current()) {
        if (!navigator.onLine) { setConnection("reconnecting"); await delay(1000, abort.signal); continue; }
        transport = new AbortController();
        try {
          await api.streamConversation(id, cursor, AbortSignal.any([abort.signal, transport.signal]), () => {
            if (!current()) return;
            // A request started before the connection dropped may still be stalled.
            failures = 0; setConnection("online"); void replace();
          }, (event) => {
            if (!current()) return;
            if (event.type === "bridge" && event.data.threadId !== conversation.threadId) return;
            if (event.id) cursor = event.id;
            if (event.type === "bridge") {
              if (["turn.started", "turn.completed", "turn.failed"].includes(event.data.type)) turnRevision++;
              if (event.data.type === "item.delta") {
                pendingDeltas.push(event.data);
                // Animation frames pause in background tabs. Bound the queue
                // there too, while preserving the original event order.
                if (pendingDeltas.length >= 64) flushDeltas();
                if (deltaFrame === undefined) deltaFrame = requestAnimationFrame(flushDeltas);
              } else {
                flushDeltas();
                setChat((chat) => current() ? reduceBridge(chat, event.data) : chat);
              }
              if (event.data.type.startsWith("approval.") || ["turn.started", "turn.completed", "turn.failed"].includes(event.data.type) || (event.data.type === "item.completed" && event.data.payload.item.type === "assistant_message")) soon();
            } else {
              flushDeltas();
              if (event.type === "reset" && event.data.reason === "history_changed") {
                olderRequest.current?.abort();
                historyEpoch.current++; historyRevision.current = null; historyExpanded.current = false;
                setChat(emptyChat()); setHistoryCursor(null); setLoadingHistory(false); setOlderError(null);
                void replace(); return;
              }
              soon();
            }
          });
        } catch (error) {
          if (!current() || missing(error)) break;
          if (error instanceof ApiError && error.code === "event_cursor_expired") cursor = null;
          else if (error instanceof ApiError && error.status === 403) { setError(explainError(error)); setConnection("detached"); olderRequest.current?.abort(); abort.abort(); break; }
        }
        if (current()) { setConnection("reconnecting"); await delay(Math.min(1000 * 2 ** failures++, 10_000), abort.signal); }
      }
    })();
    const poll = setInterval(() => { if (document.visibilityState === "visible") check(); }, 60_000);
    return () => { olderRequest.current?.abort(); abort.abort(); window.removeEventListener("offline", offline); window.removeEventListener("online", online); document.removeEventListener("visibilitychange", visible); clearInterval(poll); if (deltaFrame !== undefined) cancelAnimationFrame(deltaFrame); };
  }, [api, conversation?.id]);

  const action = useCallback(async (operation: (id: string) => Promise<unknown>, refresh = true): Promise<boolean> => {
    const id = conversation?.id;
    if (!id || identity.current !== id || actionRef.current || !onlineRef.current) return false;
    const epoch = actionEpoch.current;
    const current = () => identity.current === id && actionEpoch.current === epoch;
    actionRef.current = true; setBusy(true); setError(null);
    try {
      await operation(id);
      if (refresh && current()) await refreshRef.current();
      return !refresh || current();
    }
    catch (error) { if (current()) setError(explainError(error)); return false; }
    finally { if (current()) { actionRef.current = false; setBusy(false); } }
  }, [conversation?.id]);
  const send = useCallback(async (text: string, images: string[] = []) => {
    const id = conversation?.id;
    const epoch = actionEpoch.current;
    const current = () => identity.current === id && actionEpoch.current === epoch;
    const beforeSend = chatRef.current.messages;
    const successful = await action(async (id) => {
      const response = await api.send(id, text, images);
      if (!current()) return;
      setChat((state) => current() ? ({ ...acceptUserMessage(state, {
        id: `local:${crypto.randomUUID()}`, turnId: response.turnId ?? "", role: "user", text, attachments: images, complete: true,
      }, beforeSend), activeTurnId: response.turnId && !state.endedTurns.includes(response.turnId) ? response.turnId : state.activeTurnId }) : state);
    }, false);
    // Acceptance of the POST clears the submitted draft immediately. History
    // recovery can be slow or finish after the user selects another chat.
    if (successful && current()) void refreshRef.current();
    if (!successful && current()) setError((error) => `${error ?? "Message not sent."} Your draft is kept. Check the conversation before sending again.`);
    return successful;
  }, [api, conversation?.id, action]);
  async function loadOlder() {
    const id = conversation?.id;
    if (!id || identity.current !== id || !historyCursor || loadingHistory) return;
    const epoch = historyEpoch.current;
    const abort = new AbortController();
    olderRequest.current?.abort(); olderRequest.current = abort;
    setOlderError(null); setLoadingHistory(true); historyExpanded.current = true;
    try {
      const history = await api.history(id, historyCursor, abort.signal);
      if (abort.signal.aborted || identity.current !== id || epoch !== historyEpoch.current) return;
      if (historyRevision.current !== history.revision) { await refreshRef.current(); return; }
      startTransition(() => setChat((current) => identity.current === id && epoch === historyEpoch.current ? mergeHistory(current, history.data, true) : current)); setHistoryCursor(history.nextCursor);
    } catch (error) {
      if (abort.signal.aborted || identity.current !== id || epoch !== historyEpoch.current) return;
      if (error instanceof ApiError && error.code === "history_changed") await refreshRef.current();
      else setOlderError(explainError(error));
    }
    finally { if (!abort.signal.aborted && identity.current === id && epoch === historyEpoch.current) setLoadingHistory(false); }
  }
  // Selection renders before effect cleanup/reset; never show the previous
  // conversation's messages or enabled controls under the new chat's title.
  const selected = stateId === conversation?.id;
  return { lostInstance: selected ? lostInstance : undefined, capabilities: selected ? capabilities : null, modelCapabilities: selected && capabilities?.modelCatalog ? (chat.activeTurnId ? modelCapabilities?.current : modelCapabilities?.next) ?? null : null, chat: selected ? chat : emptyChat(), approvals: selected ? approvals : [], connection: selected ? connection : "connecting" as Connection,
    error: selected ? error ?? syncError ?? olderError : null, busy: selected && busy, historyCursor: selected ? historyCursor : null, loadingHistory: selected && loadingHistory, send, loadOlder,
    interrupt: () => action((id) => api.interrupt(id)),
    decide: (approvalId: string, decision: string, answers?: UserQuestionAnswers, reason?: string) => action((id) => api.decide(id, approvalId, decision, answers, reason)),
    revert: async (beforeTurnId: string) => {
      const id = conversation?.id;
      if (!capabilities?.revert) throw new ApiError(422, "unsupported_provider_operation", "Revert is unavailable for this agent.");
      if (!id || identity.current !== id || actionRef.current || !onlineRef.current || chat.activeTurnId || approvals.length) {
        throw new ApiError(409, "conversation_active", "Wait until the conversation is connected, idle, and has no pending approvals.");
      }
      const epoch = actionEpoch.current;
      const current = () => identity.current === id && epoch === actionEpoch.current;
      actionRef.current = true; setBusy(true); setError(null);
      try {
        await api.revert(id, beforeTurnId);
        if (!current()) return;
        // Also reset locally if the response arrives before the SSE notification.
        olderRequest.current?.abort();
        historyEpoch.current++; historyRevision.current = null; historyExpanded.current = false;
        setChat(emptyChat()); setHistoryCursor(null); setLoadingHistory(false); setOlderError(null);
        if (!await replaceRef.current()) throw new Error("History recovery failed.");
      } finally { if (current()) { actionRef.current = false; setBusy(false); } }
    },
    recoverHistory: async () => {
      if (!await refreshRef.current()) throw new Error("History recovery failed.");
    },
    refresh: async () => { setMetadataRevision(value => value + 1); await refreshRef.current(); },
  };
}
