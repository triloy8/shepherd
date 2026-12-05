import type { SDKSessionInfo } from "@anthropic-ai/claude-agent-sdk";
import { paginate } from "../shared/history_pages.js";
export { paginate, turnPage, itemPage } from "../shared/history_pages.js";
import type * as P from "../../../shared/protocol/requests.js";
import { archivedTag, type ClaudeNative } from "./native_sessions.js";
import { decodeTranscript, type TranscriptEntry } from "./transcript.js";

/* Stored Claude conversations, read through the SDK. A session running a thread overlays what
 * only this process knows (an in-progress turn, a session not yet created). */

export function threadRecord(info: SDKSessionInfo, turns: P.HistoryTurn[] | null, model: string | null = null): P.ThreadRecord {
  return {
    id: info.sessionId, model, name: info.customTitle ?? null, preview: info.firstPrompt ?? info.summary,
    createdAt: (info.createdAt ?? info.lastModified) / 1000, updatedAt: info.lastModified / 1000,
    ...(info.cwd ? { cwd: info.cwd } : {}), ...(turns ? { turns } : {}),
  };
}

export async function sessionInfo(sdk: ClaudeNative, id: string): Promise<SDKSessionInfo> {
  const info = await sdk.getSessionInfo(id);
  if (!info) throw new Error(`Unknown Claude session ${id}.`);
  return info;
}

/** A stored conversation's turns, with its subagents' work. `activeTurnId` names a turn this
 * process is still running. */
export async function storedTurns(sdk: ClaudeNative, id: string, activeTurnId: string | null = null): Promise<P.HistoryTurn[]> {
  const [entries, agents] = await Promise.all([sdk.getSessionMessages(id), sdk.listSubagents(id)]);
  const subagents = (await Promise.all(agents.map(agent => sdk.getSubagentMessages(id, agent)))).flat();
  return decodeTranscript(entries as TranscriptEntry[], activeTurnId, subagents as TranscriptEntry[]).turns;
}

export async function readStoredThread(sdk: ClaudeNative, id: string, includeTurns: boolean): Promise<P.ReadThreadResponse> {
  return { thread: threadRecord(await sessionInfo(sdk, id), includeTurns ? await storedTurns(sdk, id) : null) };
}

export async function listClaudeThreads(sdk: ClaudeNative, request: P.ListStoredThreadsRequest) {
  const archived = request.archived ?? false;
  const threads = (await sdk.listSessions()).filter((info) => (info.tag === archivedTag) === archived
    && (!request.searchTerm || `${info.customTitle ?? ""} ${info.firstPrompt ?? info.summary}`.toLowerCase().includes(request.searchTerm.toLowerCase()))
    && (!request.cwd || (Array.isArray(request.cwd) ? request.cwd.includes(info.cwd ?? "") : request.cwd === info.cwd)));
  const key = (info: SDKSessionInfo) => request.sortKey === "created_at" ? info.createdAt ?? info.lastModified : info.lastModified;
  threads.sort((a, b) => (request.sortDirection === "asc" ? 1 : -1) * (key(a) - key(b)));
  return paginate(threads.map((info) => threadRecord(info, null)), request);
}
