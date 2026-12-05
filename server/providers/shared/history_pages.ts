import { answerMessages } from "../../../shared/protocol/item_stream.js";
import type * as P from "../../../shared/protocol/requests.js";

export function paginate<T>(values: T[], request: { cursor?: string; limit?: number }) {
  const offset = request.cursor ? Number(request.cursor) : 0;
  const limit = request.limit ?? 20;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) throw new Error("Invalid history pagination.");
  return { data: values.slice(offset, offset + limit), nextCursor: offset + limit < values.length ? String(offset + limit) : null, backwardsCursor: null };
}

/** A turn's display summary: what the user sent and its answer. Only the conversation's own
 * messages can answer; a subagent's text and interim progress never do. */
function summaryItems(items: P.HistoryItem[]): P.HistoryItem[] {
  const replies = items.filter((item): item is Extract<P.HistoryItem, { type: "assistant_message" }> => item.type === "assistant_message" && !item.parentItemId);
  const answers = answerMessages(replies);
  return items.filter((item) => item.type === "user_message" || (item.type === "assistant_message" && answers.includes(item)));
}

export function turnPage(turns: P.HistoryTurn[], request: P.ListThreadTurnsRequest): P.ListThreadTurnsResponse {
  const ordered = request.sortDirection === "asc" ? turns : [...turns].reverse();
  return paginate(ordered.map((turn) => {
    const items = request.itemsView === "none" ? [] : turn.items;
    return { ...turn, itemsView: request.itemsView ?? "full", items: request.itemsView === "summary" ? summaryItems(items) : items };
  }), request);
}

export function itemPage(turns: P.HistoryTurn[], request: P.ListThreadItemsRequest): P.ListThreadItemsResponse {
  const items = turns.filter((t) => !request.turnId || t.id === request.turnId).flatMap((t) => t.items.map((item) => ({ turnId: t.id, item })));
  if (request.sortDirection === "desc") items.reverse();
  return paginate(items, request);
}
