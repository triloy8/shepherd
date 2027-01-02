import { expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DynamicToolRegistry } from "../server/core/conversation/dynamic_tool_registry.js";
import { swarmManagerRegistrations } from "../server/core/surface/swarm_manager_tools.js";
import { openMcpBridge } from "../server/providers/antigravity/mcp_bridge.js";
import { shepherdMcpServers } from "../server/providers/claude/mcp_bridge.js";
import { codexToolResponse, codexToolSpecs } from "../server/providers/codex/tools.js";

const turn = { threadId: "self", turnId: "active" };
const message = { body: "Review", requestId: "operation" };
const calls = {
  agent_schedule: { dueAt: "2027-01-03T17:00:00Z", requestId: "once" },
  agent_schedules: {},
  agent_cancel_schedule: { id: "alarm" },
  agent_context: {},
  agent_link: { action: "accept" },
  agent_message: { to: { deviceId: "local", threadId: "other" }, ...message },
  agent_request: { to: { deviceId: "local", threadId: "other" }, ...message },
  agent_ack: { messageId: "request" },
  agent_reply: { replyTo: "request", ...message },
  swarm_submit: message,
  swarm_escalate: message,
  agent_wait: { until: "reply" },
};

function registry() {
  const tools = new DynamicToolRegistry();
  for (const registration of swarmManagerRegistrations(async ({ callId, ...params }) => params)) {
    tools.register(registration);
  }
  return tools;
}

test("Codex exposes strict Shepherd communication schemas and preserves the originating call", async () => {
  const tools = registry();
  const [namespace] = codexToolSpecs(tools.specifications());
  if (namespace.type !== "namespace" || namespace.name !== "shepherd") throw new Error("Missing Shepherd namespace");
  expect(namespace.tools.some(tool => tool.name === "swarm_delegate")).toBe(true);
  for (const [tool, args] of Object.entries(calls)) {
    const properties: Record<string, unknown> = Object.fromEntries(Object.keys(args).map(key => [key, { type: "string" }]));
    if ("to" in args || "replyTo" in args) properties.delivery = { type: "string", enum: ["silent", "queued", "wake", "urgent"] };
    if ("to" in args) {
      properties.to = { type: "object", required: ["deviceId", "threadId"], additionalProperties: false };
      properties.acknowledgment = { type: "string", enum: ["required"] };
    }
    if (tool === "agent_link") {
      properties.action = { type: "string", enum: ["offer", "accept", "revoke"] };
      properties.to = { type: "object", required: ["deviceId", "threadId"] };
      properties.peerProject = { type: "string" };
      properties.requestId = { type: "string" };
      properties.linkId = { type: "string" };
    }
    if (tool === "agent_schedule") {
      properties.note = { type: "string" };
      properties.minRemainingPercent = { type: "integer", minimum: 1, maximum: 100 };
    }
    if (tool === "agent_wait") {
      properties.until = { type: "string", enum: ["reply", "acknowledgment", "children"] };
      properties.messageId = { type: "string" };
    }
    const schema = namespace.tools.find(spec => spec.name === tool)?.inputSchema;
    expect(schema).toMatchObject({ type: "object", properties, required: Object.keys(args), additionalProperties: false });
    expect(Object.keys((schema as { properties: object }).properties)).toEqual(Object.keys(properties));
    const params = { ...turn, namespace: "shepherd", tool, arguments: args };
    expect(codexToolResponse(await tools.execute({ ...params, callId: "call" }))).toEqual({
      success: true, contentItems: [{ type: "inputText", text: JSON.stringify(params) }],
    });
  }
});

for (const provider of ["Claude", "Antigravity"]) {
  test(`${provider} MCP discovers and dispatches Shepherd communication tools with active turn identity`, async () => {
    const tools = registry();
    const client = new Client({ name: "test", version: "1" });
    let close: () => void | Promise<void>;
    if (provider === "Claude") {
      const server = shepherdMcpServers(tools, () => turn).shepherd!;
      if (server.type !== "sdk") throw new Error("Expected SDK MCP server");
      const [transport, peer] = InMemoryTransport.createLinkedPair();
      await server.instance.connect(peer);
      close = () => server.instance.close();
      await client.connect(transport);
    } else {
      const bridge = await openMcpBridge(tools, () => turn);
      close = () => bridge.close();
      await client.connect(new StreamableHTTPClientTransport(new URL(bridge.url)));
    }
    try {
      const names = (await client.listTools()).tools.map(spec => spec.name);
      for (const [tool, args] of Object.entries(calls)) {
        const name = `shepherd__${tool}`;
        expect(names).toContain(name);
        const result = await client.callTool({ name, arguments: args });
        expect(result).toEqual({ isError: false, content: [
          { type: "text", text: JSON.stringify({ ...turn, namespace: "shepherd", tool, arguments: args }) },
        ] });
      }
    } finally {
      await client.close();
      await close();
    }
  });
}
