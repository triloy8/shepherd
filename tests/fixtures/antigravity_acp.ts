import { createInterface } from "node:readline";
import assert from "node:assert/strict";

const sessionId = "fixture-native-thread";
const options = [
  { id: "model", category: "model", type: "select", currentValue: "example-model", options: [{ value: "example-model", name: "Example" }] },
  { id: "thinking", category: "thought_level", type: "select", currentValue: "medium", options: [{ value: "medium", name: "Medium" }, { value: "high", name: "High" }] },
];
const send = (body: object) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...body }) + "\n");
const update = (payload: object) => send({ method: "session/update", params: { sessionId, update: payload } });
let active: number | undefined;
let sentPermission = 0;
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
      assert.equal(params._meta.antigravity.systemPrompt.append, method === "session/new" ? "manager guidance" : "resumed guidance");
      respond({ sessionId, configOptions: options });
      break;
    case "session/set_config_option":
      options.find(option => option.id === params.configId)!.currentValue = params.value;
      respond({ configOptions: options });
      break;
    case "session/prompt": {
      if (params.prompt[0]?.text === "exit process") process.exit(1);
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
        respond({ stopReason: "end_turn" });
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
      send({ id: active, result: { stopReason: "end_turn" } });
      active = undefined;
    }
  }
}
