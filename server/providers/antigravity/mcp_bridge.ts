import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { ProviderTools } from "../../ports/provider_tools.js";
import { bindMcpTools } from "../shared/mcp_tools.js";

export interface AcpMcpBridge {
  url: string;
  close(): void;
}

/** One loopback endpoint per ACP session. The unguessable path scopes requests to that session;
 * the MCP handlers additionally require an active Shepherd turn for calls. */
export async function openMcpBridge(tools: ProviderTools, currentTurn: () => { threadId: string; turnId: string } | null): Promise<AcpMcpBridge> {
  const path = `/mcp/${randomBytes(32).toString("base64url")}`;
  let host: string;
  const server = createServer((request, response) => {
    if (request.url !== path || request.headers.host !== host || request.headers.origin) {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    const mcp = new Server({ name: "shepherd", version: "1.0.0" });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    response.once("close", () => { void mcp.close().catch(() => undefined); });
    void Promise.resolve().then(async () => {
      bindMcpTools(mcp, tools, currentTurn);
      await mcp.connect(transport);
      await transport.handleRequest(request, response);
    }).catch(() => { if (!response.headersSent) response.writeHead(500).end(); else response.end(); });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
  return { url: `http://${host!}${path}`, close() { server.close(); server.closeAllConnections(); } };
}
