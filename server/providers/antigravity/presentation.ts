import { commandResult, type Activity } from "../../../shared/protocol/activity.js";
import type { ListModelsRequest, ListModelsResponse, TokenUsageBreakdown } from "../../../shared/protocol/requests.js";
import type { UserInput } from "../../../shared/protocol/user_input.js";
import { UnsupportedProviderOperationError } from "../../ports/provider_session.js";
import { paginate } from "../shared/history_pages.js";
import { fields, list, string, type Fields } from "./acp.js";

export function activity(tool: Fields): Activity {
  const title = string(tool.title) ?? "Antigravity tool";
  const input = fields(tool.rawInput);
  const output = fields(tool.rawOutput);
  const contents = list(tool.content).map(fields);
  const shepherdTool = /^Run mcp_shepherd_([\w-]+)$/.exec(title)?.[1];
  if (shepherdTool) {
    const [first, name] = shepherdTool.split("__", 2);
    return { kind: "tool", source: "application", server: name ? first : null, name: name ?? first, target: null };
  }
  const paths = [...new Set([...list(tool.locations).map(location => string(fields(location).path)),
    ...contents.map(content => content.type === "diff" ? string(content.path) : null), string(input.path)].filter((value): value is string => !!value))];
  switch (tool.kind) {
    case "execute": {
      const outputText = contents.map(c => string(fields(c.content).text)).filter(Boolean).join("\n");
      const code = typeof output.exitCode === "number" ? output.exitCode : null;
      const result = commandResult(outputText || string(tool.rawOutput) || string(output.output), code);
      return { kind: "command", command: string(input.command) ?? title, cwd: string(input.cwd), ...(result ? { result } : {}) };
    }
    case "edit": case "delete": case "move": return { kind: "file_change", paths };
    case "read": case "search": return { kind: "tool", source: "builtin", server: null,
      name: tool.kind === "read" ? "file read" : "search", target: paths.join(", ") || title };
    case "fetch": return { kind: "web", query: null, url: string(input.url) };
    default: return { kind: "other", title, detail: null };
  }
}

export function promptContent(input: UserInput[], images: boolean): Fields[] {
  return input.map(part => {
    if (part.type === "text") {
      if (/^\s*\/[a-z][\w-]*(?:\s|$)/i.test(part.text)) {
        throw new UnsupportedProviderOperationError("Antigravity", "native slash commands");
      }
      return { type: "text", text: part.text };
    }
    if (part.type === "image" && images) {
      const match = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(part.url);
      if (match) return { type: "image", mimeType: match[1], data: match[2] };
    }
    throw new UnsupportedProviderOperationError("Antigravity", "this input format. Use text or a supported inline image");
  });
}

export type Option = { id: string; category: string; current: string; values: Array<{ value: string; name: string; description: string }>; defaultValue: string | null };

export function configOptions(data: Fields): Option[] {
  return list(data.configOptions).map(fields).flatMap(option => {
    const id = string(option.id), category = string(option.category), current = string(option.currentValue);
    if (option.type !== "select" || !id || !category || !current) return [];
    const values = list(option.options).map(fields).flatMap(value => Array.isArray(value.options) ? list(value.options).map(fields) : [value]);
    return [{ id, category, current, defaultValue: string(option.defaultValue), values: values.flatMap(row => {
      const value = string(row.value);
      return value ? [{ value, name: string(row.name) ?? value, description: string(row.description) ?? "" }] : [];
    }) }];
  });
}

export function modelPage(options: Option[], images: boolean, request: ListModelsRequest, defaults?: { model?: string; effort?: string }): ListModelsResponse {
  const model = options.find(option => option.category === "model");
  const effort = options.find(option => option.category === "thought_level");
  const defaultModelId = defaults?.model && model?.values.some(row => row.value === defaults.model) ? defaults.model : model?.defaultValue ?? null;
  const defaultEffortId = defaults?.effort && effort?.values.some(row => row.value === defaults.effort) ? defaults.effort : effort?.defaultValue ?? null;
  const page = paginate((model?.values ?? []).map(row => ({
    id: row.value, displayName: row.name, description: row.description, hidden: false, isDefault: row.value === defaultModelId,
    inputModalities: images ? ["text", "image"] as const : ["text"] as const,
    supportedEfforts: row.value === model?.current && effort ? effort.values.map(value => ({ value: value.value, description: value.description || value.name })) : null,
    defaultEffort: row.value === model?.current ? defaultEffortId : null,
  })), request);
  return { data: page.data, nextCursor: page.nextCursor };
}

const tokenCount = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export function usageBreakdown(data: Fields): TokenUsageBreakdown | null {
  const breakdown: TokenUsageBreakdown = {
    inputTokens: tokenCount(data.inputTokens),
    cacheReadInputTokens: tokenCount(data.cachedReadTokens),
    cacheWriteInputTokens: tokenCount(data.cachedWriteTokens),
    outputTokens: tokenCount(data.outputTokens),
    reasoningOutputTokens: tokenCount(data.thoughtTokens),
    totalTokens: tokenCount(data.totalTokens),
  };
  return Object.values(breakdown).some(value => value !== null) ? breakdown : null;
}

const sumCounts = (left: number | null, right: number | null): number | null =>
  left === null ? right : right === null ? left : left + right;

export function addUsage(previous: TokenUsageBreakdown | null, next: TokenUsageBreakdown): TokenUsageBreakdown {
  if (!previous) return { ...next };
  return {
    inputTokens: sumCounts(previous.inputTokens, next.inputTokens),
    cacheReadInputTokens: sumCounts(previous.cacheReadInputTokens, next.cacheReadInputTokens),
    cacheWriteInputTokens: sumCounts(previous.cacheWriteInputTokens, next.cacheWriteInputTokens),
    outputTokens: sumCounts(previous.outputTokens, next.outputTokens),
    reasoningOutputTokens: sumCounts(previous.reasoningOutputTokens, next.reasoningOutputTokens),
    totalTokens: sumCounts(previous.totalTokens, next.totalTokens),
  };
}
