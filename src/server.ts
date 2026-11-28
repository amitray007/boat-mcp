import { McpServer } from "@modelcontextprotocol/server";

import type { BoatApi } from "./boat-api.ts";
import { selectCapabilities } from "./capabilities/index.ts";
import type { Selection } from "./capabilities/index.ts";
import type { Capability } from "./capabilities/types.ts";
import { instructionsFor } from "./instructions.ts";
import { registerCodeMode } from "./modes/code.ts";
import { registerSearchMode } from "./modes/search.ts";
import { registerCapabilityTools } from "./modes/tools.ts";
import { registerFileResources } from "./resources.ts";
import { registerDesktopApp } from "./ui/desktop-app.ts";

export const MODES = ["tools", "search", "code"] as const;
export type Mode = (typeof MODES)[number];

export interface ServerOptions {
  api: BoatApi;
  capabilities: readonly Capability[];
  mode: Mode;
  selection: Selection;
  version: string;
}

/**
 * Builds a server for one token. Tools mode offers the selected toolsets as tools. Search and
 * code modes offer every toolset behind two tools, which keeps the tool list short.
 */
export function createServer({
  api,
  capabilities,
  mode,
  selection,
  version,
}: ServerOptions): McpServer {
  const server = new McpServer(
    { name: "boat-mcp", version },
    { instructions: instructionsFor(mode) }
  );
  if (mode === "tools") {
    registerCapabilityTools(
      server,
      api,
      selectCapabilities(capabilities, selection)
    );
  } else {
    const everything = selectCapabilities(capabilities, {
      ...selection,
      toolsets: allToolsets(capabilities),
    });
    (mode === "search" ? registerSearchMode : registerCodeMode)(
      server,
      api,
      everything
    );
  }
  registerDesktopApp(server);
  registerFileResources(server, api);
  return server;
}

function allToolsets(
  capabilities: readonly Capability[]
): Selection["toolsets"] {
  return [...new Set(capabilities.map((capability) => capability.toolset))];
}
