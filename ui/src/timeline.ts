import type { ChatMessage, ChatState } from "./chat-state";
import { answerMessages } from "../../shared/protocol/item_stream";

export type TimelineGroup = { id: string; messages: ChatMessage[]; finalIds: string[]; settled: boolean; label: string };

// Group contiguous assistant messages only: a user follow-up must never move
// inside a disclosure or out of its chronological position.
export function timelineGroups(chat: ChatState): TimelineGroup[] {
  const groups: TimelineGroup[] = [];
  // A subagent's rows render inside their delegation step, not as the turn's own progress.
  const own = chat.messages.filter(message => !message.parentId);
  const texts = new Map<string, ChatMessage[]>();
  const lastIds = new Map<string, string>();
  for (const message of own) {
    lastIds.set(message.turnId, message.id);
    if (message.role !== "assistant" || message.activity || message.image) continue;
    const rows = texts.get(message.turnId);
    if (rows) rows.push(message);
    else texts.set(message.turnId, [message]);
  }
  // Messages marked final answer their turn. Without phase metadata the last text is the answer,
  // which is known once the turn has settled; until then, provisionally, text after its last step.
  const explicitFinals = new Map<string, Set<string>>();
  const implicitFinals = new Map<string, Set<string>>();
  for (const [turnId, messages] of texts) {
    const answers = answerMessages(messages);
    if (answers.length) (answers[0]!.phase === "final" ? explicitFinals : implicitFinals).set(turnId, new Set(answers.map(message => message.id)));
  }
  for (const message of own) {
    const previous = groups.at(-1);
    const finalTexts = explicitFinals.get(message.turnId) ?? implicitFinals.get(message.turnId);
    const previousLast = previous?.messages.at(-1);
    const followsFinal = !!previousLast && (previousLast.delivery === "async" || !!finalTexts?.has(previousLast.id));
    const output = (message.image && message.image.kind !== "viewed") || message.delivery === "async" || !!finalTexts?.has(message.id);
    if (message.role === "assistant" && previous?.messages[0]?.role === "assistant" &&
      message.turnId && previous.messages[0].turnId === message.turnId && (!followsFinal || output)) previous.messages.push(message);
    else groups.push({ id: message.id, messages: [message], settled: false, finalIds: [], label: "Progress" });
  }
  for (const group of groups) {
    const first = group.messages[0]!;
    if (first.role !== "assistant") continue;
    const turn = chat.turns[first.turnId];
    const active = chat.activeTurnId === first.turnId;
    // Message completion is not turn completion. Wait for canonical history
    // before folding, including on reconnect and when a turn was interrupted.
    group.settled = !active && turn?.status === "completed";
    // While the turn runs, text after its last step reads as the answer; a later step folds it back.
    const trailing = active && !!implicitFinals.get(first.turnId)?.has(lastIds.get(first.turnId)!);
    const finalTextIds = explicitFinals.get(first.turnId) ?? (group.settled || trailing ? implicitFinals.get(first.turnId) : undefined);
    for (const message of group.messages) {
      if ((message.image && message.image.kind !== "viewed") || message.delivery === "async" || finalTextIds?.has(message.id)) group.finalIds.push(message.id);
    }
    group.label = active ? "Working…" : turn?.status === "interrupted" ? "Interrupted work" : turn?.status === "failed" ? "Failed work" : group.settled ?
      (turn.durationMs != null ? `Worked for ${Math.max(1, Math.round(turn.durationMs / 1000))}s` : "Work completed") : "Progress";
  }
  return groups;
}
