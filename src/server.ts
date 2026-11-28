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
import { registerSkills } from "./skills.ts";
import type { SkillLibrary } from "./skills.ts";
import { registerDesktopApp } from "./ui/desktop-app.ts";

export interface ServerOptions {
  api: BoatApi;
  capabilities: readonly Capability[];
  mode: Mode;
  selection: Selection;
  version: string;
  /** Guides served as skills and through read_boat_skill. */
  skills?: SkillLibrary;
  /**
   * Over stdio the server learns the client's capabilities at startup, so it can offer the
   * desktop view's app-only tool only to clients that render MCP Apps. A stateless HTTP server
   * builds a server per request and cannot, so it always offers the tool; MCP Apps hosts hide it.
   */
  knowsClientCapabilities?: boolean;
}

const UI_EXTENSION = "io.modelcontextprotocol/ui";

/** How a skill's tool calls map onto this mode's tools, put above each skill read_boat_skill returns. */
const CALL_NOTES: Readonly<Record<Mode, string>> = {
  tools: "",
  search:
    "Note: in this connection, run each tool below with call_boat_tool({ name, arguments }).",
  code: "Note: in this connection, call each tool below inside run_boat_code as `await tools.<name>(args)`, and do several steps in one script.",
};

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
  skills,
  knowsClientCapabilities = false,
}: ServerOptions): McpServer {
  const offered = selectCapabilities(
    capabilities,
    mode === "tools" ? selection : { ...selection, toolsets: selection.allowed }
  );
  const server = new McpServer(
    { name: "boat-mcp", version },
    {
      instructions: instructionsFor(mode, offered, skills?.[mode].skills ?? []),
    }
  );
  const register = {
    tools: registerCapabilityTools,
    search: registerSearchMode,
    code: registerCodeMode,
  }[mode];
  register(server, api, offered);
  if (skills) {
    registerSkills(server, skills[mode], CALL_NOTES[mode]);
  }
  if (offered.some((capability) => capability.uiResource)) {
    const viewTool = registerDesktopApp(server, api, !selection.readOnly);
    if (knowsClientCapabilities) {
      viewTool.disable();
      server.server.oninitialized = () => {
        if (server.server.getClientCapabilities()?.extensions?.[UI_EXTENSION]) {
          viewTool.enable();
        }
      };
    }
  }
  registerFileResources(server, api);
  return server;
}
