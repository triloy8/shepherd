import { createInterface } from "node:readline";
import assert from "node:assert/strict";

if (process.argv[2] === "models") {
  assert.equal(process.env.DISCORD_BOT_TOKEN, undefined);
  process.stdout.write([
    "example-model-medium  Example (Medium)",
    "example-model-high    Example (High)",
    "gemini-4-neon-high    Gemini 4 Neon (High)",
    "gemini-4-neon-medium  Gemini 4 Neon (Medium)",
    "",
  ].join("\n"));
  process.exit(0);
}

const sessionId = "fixture-native-thread";
const options = [
  { id: "model", category: "model", type: "select", currentValue: "example-model", defaultValue: "example-model",
    options: [{ value: "example-model", name: "Example" }, { value: "gemini-4-neon", name: "Gemini 4 Neon" }] },
  { id: "thinking", category: "thought_level", type: "select", currentValue: "high", defaultValue: "high",
    options: [{ value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
];
const send = (body: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n");
const update = (payload: object) => send({ method: "session/update", params: { sessionId, update: payload } });
let active: number | undefined;
let sentPermission = 0;
let mcpUrl: string | undefined;
const calls = new Map<number, number>();

const skipPermissions = process.argv.includes("--dangerously-skip-permissions");
assert.deepEqual(process.argv.slice(2, 6), ["acp", "--agent", "shepherd", "--include-default-customizations=false"]);
assert.equal(process.env.DISCORD_BOT_TOKEN, undefined);

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params, result } = JSON.parse(line);
  const respond = (value: object = {}) => send({ id, result: value });
  switch (method) {
    case "initialize":
      respond({ protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.5.25" },
        agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } }, sessionCapabilities: { resume: {} }, promptCapabilities: { image: true } } });
      break;
    case "session/new":
    case "session/resume":
    case "session/fork":
      const append: string = params._meta.antigravity.systemPrompt.append;
      if (append.startsWith("require auth")) {
        send({ id, error: { code: -32000, message: "Authentication required" } });
        break;
      }
      const expectedBase = method === "session/new" ? "manager guidance" : method === "session/fork" ? "forked guidance" : "resumed guidance";
      if (params.mcpServers?.length) {
        assert.equal(process.argv.includes("--process-per-session"), true);
        mcpUrl = params.mcpServers[0].url;
        assert.equal(append.startsWith(`${expectedBase}\n`), true);
        assert.equal(append.includes("Available skills (read a skill's SKILL.md before using it):"), true);
        assert.equal(append.includes("- message-board: Shared board API (file: "), true);
        assert.equal(append.includes("Keep agent attribution out of commits."), true);
        assert.equal(append.includes('ServerName="shepherd"'), true);
        assert.equal(append.includes("shepherd__<tool>"), true);
      } else {
        assert.equal(append, expectedBase);
      }
      respond({
        sessionId: method === "session/fork" ? "fixture-forked-thread" : sessionId,
        configOptions: options,
        _meta: { antigravity: { tier: { name: "Google AI Pro", id: "g1-pro-tier" } } },
      });
      send({
        method: "session/update",
        params: {
          sessionId: method === "session/fork" ? "fixture-forked-thread" : sessionId,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: [
              { name: "github", description: "GitHub task execution." },
              { name: "research", description: "Run experiments." },
            ],
          },
        },
      });
      break;
    case "session/set_config_option":
      options.find(option => option.id === params.configId)!.currentValue = params.value;
      respond({ configOptions: options });
      break;
    case "session/prompt": {
      update({ sessionUpdate: "session_info_update", title: "Original ACP title" });
      update({ sessionUpdate: "session_info_update", title: null });
      update({ sessionUpdate: "session_info_update", title: " " });
      if (params.prompt[0]?.text === "exit process") process.exit(1);
      if (params.prompt[0]?.text === "call shepherd tool") {
        active = id;
        const response = await fetch(mcpUrl!, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "shepherd__ping", arguments: { value: "ok" } } }),
        });
        const body = await response.json() as { result?: { content?: Array<{ text?: string }> } };
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: body.result?.content?.[0]?.text ?? "missing" } });
        respond({ stopReason: "end_turn" });
        active = undefined;
        break;
      }
      if (params.prompt[0]?.type === "image") {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: `image:${params.prompt[0].mimeType}` } });
        respond({ stopReason: "end_turn" });
        break;
      }
      if (params.prompt[0]?.text === "background wakeup") {
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "progress update" } });
        update({ sessionUpdate: "tool_call", toolCallId: `wake-${id}`, title: "Run mcp_shepherd_shepherd__swarm_status", kind: "other", status: "completed" });
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "\n\nall checks passed" } });
        respond({ stopReason: "end_turn" });
        break;
      }
      if (params.prompt[0]?.text === "initial stream") {
        active = id;
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "initial answer" } });
        break;
      }
      if (params.prompt[0]?.text === "steer input") {
        send({ id: active, result: { stopReason: "end_turn" } });
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "steering received" } });
        respond({ stopReason: "end_turn" });
        active = undefined;
        break;
      }
      active = id;
      const toolCall = { toolCallId: `tool-${id}`, title: "printf probe", kind: "execute", status: "pending" };
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "progress" } });
      update({ sessionUpdate: "tool_call", ...toolCall });
      if (skipPermissions) {
        update({ sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: "completed" });
        update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "done" } });
        update({ sessionUpdate: "usage_update", used: 2148, size: 1048576 });
        respond({ stopReason: "end_turn", usage: { inputTokens: 4200, outputTokens: 300, cachedReadTokens: 100, cachedWriteTokens: 0, thoughtTokens: 50, totalTokens: 4500 } });
        active = undefined;
        break;
      }
      const permissionId = --sentPermission;
      calls.set(permissionId, id);
      send({ id: permissionId, method: "session/request_permission", params: { sessionId, toolCall,
        options: [{ optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Deny", kind: "reject_once" }] } });
      break;
    }
    case "session/cancel":
      send({ id: active, result: { stopReason: "cancelled" } });
      active = undefined;
      break;
    case "session/close": respond(); break;
    default: {
      if (!calls.has(id)) throw new Error(`Unexpected ACP method: ${method}`);
      const turn = calls.get(id);
      calls.delete(id);
      if (active !== turn) break;
      const allowed = result.outcome.outcome === "selected" && result.outcome.optionId === "yes";
      update({ sessionUpdate: "tool_call_update", toolCallId: `tool-${turn}`, status: allowed ? "completed" : "failed" });
      update({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: allowed ? "done" : "denied" } });
      update({ sessionUpdate: "usage_update", used: 1500, size: 1048576 });
      send({ id: active, result: { stopReason: "end_turn", usage: { inputTokens: 1450, outputTokens: 50, cachedReadTokens: 0, cachedWriteTokens: 0, thoughtTokens: 10, totalTokens: 1500 } } });
      active = undefined;
    }
  }
}
