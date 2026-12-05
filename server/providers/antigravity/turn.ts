import { randomUUID } from "node:crypto";
import type { BridgeEventPayloads, BridgeEventType } from "../../../shared/protocol/events.js";
import type { HistoryItem, HistoryTurn } from "../../../shared/protocol/requests.js";
import type { UserInput } from "../../../shared/protocol/user_input.js";
import type { MessageSource } from "../../../shared/protocol/message_source.js";
import { fields, list, string, type Fields } from "./acp.js";
import { activity } from "./presentation.js";

type Publish = <K extends BridgeEventType>(type: K, payload: BridgeEventPayloads[K]) => void;

export class AcpTurn {
  readonly record: HistoryTurn = {
    id: randomUUID(), items: [], itemsView: "full", status: "in_progress",
    startedAt: Date.now() / 1000, completedAt: null, durationMs: null, error: null,
  };
  private text?: Extract<HistoryItem, { type: "assistant_message" | "reasoning" }>;
  private readonly tools = new Map<string, { id: string; data: Fields; done: boolean }>();
  cancelRequested = false;
  pendingPrompts = 0;
  failure: string | null = null;

  constructor(private readonly publish: Publish, private readonly save: (turn: HistoryTurn) => void) {}

  get id(): string { return this.record.id; }

  checkpoint(): void { this.flush(); }

  input(input: UserInput[], source?: MessageSource): void {
    this.flush();
    this.complete({ id: randomUUID(), type: "user_message", content: structuredClone(input), ...(source ? { source } : {}) });
  }

  update(update: Fields): void {
    switch (update.sessionUpdate) {
      case "agent_message_chunk": this.appendText("assistant_message", string(fields(update.content).text)); break;
      case "agent_thought_chunk": this.appendText("reasoning", string(fields(update.content).text)); break;
      case "tool_call": case "tool_call_update": this.toolUpdate(update); break;
      case "plan": {
        this.flush();
        const entries = list(update.entries).map(entry => string(fields(entry).content)).filter(Boolean);
        if (entries.length) this.complete({ id: randomUUID(), type: "plan", text: entries.join("\n") });
        break;
      }
    }
  }

  finish(status: "completed" | "failed" | "interrupted", message: string | null): void {
    this.flush();
    for (const [toolCallId, tool] of this.tools) {
      if (!tool.done) this.toolUpdate({ toolCallId, status: "failed" });
    }
    const now = Date.now() / 1000;
    this.record.status = status;
    this.record.completedAt = now;
    this.record.durationMs = Math.max(0, Math.round((now - this.record.startedAt!) * 1000));
    this.record.error = message ? { message } : null;
    this.save(this.record);
  }

  private appendText(type: "assistant_message" | "reasoning", delta: string | null): void {
    if (!delta) return;
    const startingNew = this.text?.type !== type;
    if (type === "assistant_message" && (startingNew || !this.text || (this.text.type === "assistant_message" && !this.text.text))) {
      delta = delta.replace(/^\n+/, "");
      if (!delta) return;
    }
    if (startingNew) {
      this.flush();
      this.text = type === "assistant_message"
        ? { id: randomUUID(), type, text: "" }
        : { id: randomUUID(), type, form: "full", parts: [""] };
    }
    const item = this.text!;
    if (item.type === "assistant_message") item.text += delta;
    else item.parts[0] += delta;
    this.upsert(structuredClone(item));
    this.publish("item.delta", { turnId: this.id, itemId: item.id, delta, phase: null,
      ...(item.type === "assistant_message" ? { channel: "message" } : { channel: "reasoning", form: item.form }) });
  }

  private flush(): void {
    const item = this.text;
    if (!item) return;
    this.text = undefined;
    // Antigravity puts thinking in agent_thought_chunk; every assistant message is user-facing.
    this.complete(item.type === "assistant_message" ? { ...item, phase: "final" } : item);
  }

  private toolUpdate(update: Fields): void {
    const key = string(update.toolCallId);
    if (!key) return;
    let tool = this.tools.get(key);
    const first = !tool;
    if (!tool) {
      this.flush();
      tool = { id: randomUUID(), data: {}, done: false };
      this.tools.set(key, tool);
    }
    if (tool.done) return;
    tool.data = { ...tool.data, ...Object.fromEntries(Object.entries(update).filter(([, value]) => value != null)) };
    const nativeStatus = tool.data.status;
    const status = nativeStatus === "completed" ? "completed" : nativeStatus === "failed" || nativeStatus === "cancelled" ? "failed" : "started";
    const item: HistoryItem = { id: tool.id, type: "activity", status, activity: activity(tool.data) };
    if (status !== "started") {
      tool.done = true;
      this.complete(item);
    } else {
      this.upsert(item);
      if (first) {
        this.save(this.record);
        this.publish("item.started", { turnId: this.id, item });
      }
    }
  }

  private upsert(item: HistoryItem): void {
    const index = this.record.items.findIndex(existing => existing.id === item.id);
    if (index < 0) this.record.items.push(item);
    else this.record.items[index] = item;
  }

  private complete(item: HistoryItem): void {
    this.upsert(item);
    this.save(this.record);
    this.publish("item.completed", { turnId: this.id, item });
  }
}
