import { expect, test } from "bun:test";
import type { WebBridgeEvent, WebHistoryTurn } from "../shared/protocol/web";
import { emptyChat, mergeHistory, reduceBridge } from "../ui/src/chat-state";
import { timelineGroups } from "../ui/src/timeline";

const history = (items: WebHistoryTurn["items"]): WebHistoryTurn => ({
  id: "turn", status: "in_progress", itemsView: "full", error: null, startedAt: null, completedAt: null, durationMs: null, items,
});
const delta = (id: string, itemId: string | null, delta: string): WebBridgeEvent => ({
  id, threadId: "thread", sessionId: "session", ts: "2026-01-01T00:00:00Z", type: "item.delta",
  payload: { turnId: "turn", itemId, channel: "message", delta, phase: itemId === "extra" ? "interim" : "final" },
});

test("partial history preserves unaffected rows and live extras, including anonymous reconciliation", () => {
  const snapshot = history([{ type: "user_message", id: "user", content: [{ type: "text", text: "Question" }] }]);
  const initial = mergeHistory(emptyChat(), [snapshot]);
  const live = reduceBridge(reduceBridge(initial, delta("1", "extra", "Other")), delta("2", null, "Hello"));
  const partial = mergeHistory(live, [structuredClone(snapshot)]);
  expect(partial).toBe(live);
  const ahead = history([...snapshot.items, { id: "answer", type: "assistant_message", text: "Hello world" }]);
  const synced = mergeHistory(partial, [ahead]);
  expect(synced.messages[0]).toBe(initial.messages[0]);
  expect(synced.messages[1]).toMatchObject({ id: "answer", text: "Hello world", streamText: "Hello" });
  expect(synced.messages[2]).toBe(live.messages[1]);
  expect(mergeHistory(synced, [structuredClone(ahead)])).toBe(synced);
  const replay = reduceBridge(synced, delta("3", "answer", " world"));
  expect(replay.messages[1]).toMatchObject({ text: "Hello world", streamText: "Hello world" });
  const behind = history([...snapshot.items, { id: "answer", type: "assistant_message", text: "Hello" }]);
  const merged = mergeHistory(replay, [behind]);
  expect(merged.messages[1]).not.toBe(replay.messages[1]);
  expect(merged.messages[1]).toMatchObject({ text: "Hello world", snapshotText: "Hello" });
});

test("history reuse accounts for parent, image metadata, nested options and command results", () => {
  const image = { id: "photo", type: "image", webImage: { url: "/photo", prompt: "original", kind: "viewed", path: "a" } } as const;
  const child = { id: "child", type: "assistant_message", text: "child", parentItemId: "first" } as const;
  const question: Extract<WebHistoryTurn["items"][number], { type: "assistant_message" }> = { id: "ask", type: "assistant_message", text: "choose", delivery: "async", questions: [{ title: "Which?", options: ["a"] }] };
  const command = { id: "step", type: "activity", status: "completed", activity: { kind: "command", command: "pwd", cwd: null, result: { output: "a", exitCode: 0 } } } as const;
  const snapshot = history([image, child, question, command]);
  const initial = mergeHistory(emptyChat(), [snapshot]);
  expect(mergeHistory(initial, [structuredClone(snapshot)])).toBe(initial);
  const next = mergeHistory(initial, [history([image, { ...child, parentItemId: "second" },
    { ...question, questions: [{ title: "Which?", options: ["b"] }] },
    { ...command, activity: { ...command.activity, result: { output: "b", exitCode: 0 } } }])]);
  expect(next.messages.map((row, i) => row === initial.messages[i])).toEqual([true, false, false, false]);
  expect(next.messages[1]?.parentId).toBe("second");
  expect(timelineGroups(next).flatMap(group => group.messages)).not.toContain(next.messages[1]);
  for (const change of [{ prompt: "new" }, { path: "b" }, { name: "new.png" }, { kind: "generated" as const }]) {
    const changed = mergeHistory(initial, [history([{ ...image, webImage: { ...image.webImage, ...change } }])]);
    expect(changed.messages[0]?.image).not.toBe(initial.messages[0]?.image);
    expect(changed.messages[0]?.image).toMatchObject(change);
  }
  const triggered = mergeHistory(initial, [{ ...snapshot, trigger: "background" }]);
  expect(triggered.messages).toBe(initial.messages);
  expect(triggered.turns.turn?.trigger).toBe("background");
});
