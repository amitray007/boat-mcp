import { McpServer } from "@modelcontextprotocol/server";

import type { BoatApi } from "./boat-api.ts";
import { selectCapabilities } from "./capabilities/index.ts";
import type { Selection } from "./capabilities/index.ts";
import type { Capability } from "./capabilities/types.ts";
import { instructionsFor } from "./instructions.ts";
import { registerCodeMode } from "./modes/code.ts";
import type { Mode } from "./modes/mode.ts";
import { registerSearchMode } from "./modes/search.ts";
import { registerCapabilityTools } from "./modes/tools.ts";
import { registerFileResources } from "./resources.ts";
import { registerDesktopApp } from "./ui/desktop-app.ts";

export interface ServerOptions {
  api: BoatApi;
  capabilities: readonly Capability[];
  mode: Mode;
  selection: Selection;
  version: string;
}

/**
 * Builds a server for one token. Tools mode offers the selected toolsets as tools. Search and
 * code modes offer every allowed toolset behind two tools, which keeps the tool list short.
 */
export function createServer({
  api,
  capabilities,
  mode,
  selection,
  version,
}: ServerOptions): McpServer {
  const offered = selectCapabilities(
    capabilities,
    mode === "tools" ? selection : { ...selection, toolsets: selection.allowed }
  );
  const server = new McpServer(
    { name: "boat-mcp", version },
    { instructions: instructionsFor(mode, offered) }
  );
  const register = {
    tools: registerCapabilityTools,
    search: registerSearchMode,
    code: registerCodeMode,
  }[mode];
  register(server, api, offered);
  registerDesktopApp(server);
  registerFileResources(server, api);
  return server;
}
