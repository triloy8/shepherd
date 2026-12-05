import { createSdkMcpServer, type Options } from "@anthropic-ai/claude-agent-sdk";
import type { ProviderTools } from "../../ports/provider_tools.js";
import { bindMcpTools } from "../shared/mcp_tools.js";

/** Native MCP translation depends on a tool port, never on a session implementation. */
export function shepherdMcpServers(tools: ProviderTools, currentTurn: () => { threadId: string; turnId: string } | null): NonNullable<Options["mcpServers"]> {
  if (!tools.hasTools()) return {};
  const server = createSdkMcpServer({ name: "shepherd", version: "1.0.0" });
  bindMcpTools(server.instance.server, tools, currentTurn);
  return { shepherd: server };
}
