import { randomUUID } from "node:crypto";
import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import type { ProviderTools } from "../../ports/provider_tools.js";
import type { DynamicToolSpec, JsonValue } from "../../../shared/protocol/dynamic_tools.js";

type TurnIdentity = { threadId: string; turnId: string };

/** Bind application MCP calls to the current turn of the session exposing the server. */
export function bindMcpTools(server: Server, tools: ProviderTools, currentTurn: () => TurnIdentity | null): void {
  server.registerCapabilities({ tools: {} });
  const specs = tools.specifications().flatMap<Extract<DynamicToolSpec, { type: "function" }> & { namespace: string | null; wireName: string }>(
    spec => spec.type === "namespace"
      ? spec.tools.map(tool => ({ ...tool, namespace: spec.name, wireName: `${spec.name}__${tool.name}` }))
      : [{ ...spec, namespace: null, wireName: spec.name }],
  );
  const byName = new Map(specs.map(spec => [spec.wireName, spec]));
  if (byName.size !== specs.length) throw new Error("Shepherd MCP tool names collide.");
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: specs.map(spec => ({
    name: spec.wireName, description: spec.description, inputSchema: spec.inputSchema as { type: "object" },
  })) }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    const spec = byName.get(request.params.name);
    const identity = currentTurn();
    if (!spec || !identity) throw new Error("Unknown or inactive Shepherd tool call.");
    const result = await tools.execute({ ...identity, callId: randomUUID(), namespace: spec.namespace, tool: spec.name,
      arguments: (request.params.arguments ?? {}) as JsonValue });
    if (currentTurn()?.turnId !== identity.turnId) return { isError: true, content: [{ type: "text", text: "The originating turn has ended." }] };
    return { isError: !result.success, content: result.contentItems.map(item => item.type === "text"
      ? { type: "text" as const, text: item.text }
      : { type: item.type, mimeType: item.mimeType, data: item.data }) };
  });
}
