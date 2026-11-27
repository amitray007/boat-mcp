import { McpServer } from "@modelcontextprotocol/server";

import type { BoatApi } from "./boat-api.ts";
import { INSTRUCTIONS } from "./instructions.ts";
import { registerApiTools } from "./tools/api-tools.ts";
import type { ApiTool } from "./tools/api-tools.ts";

export interface ServerOptions {
  api: BoatApi;
  tools: readonly ApiTool[];
  version: string;
}

export function createServer({
  api,
  tools,
  version,
}: ServerOptions): McpServer {
  const server = new McpServer(
    { name: "boat-mcp", version },
    { instructions: INSTRUCTIONS }
  );
  registerApiTools(server, api, tools);
  return server;
}
