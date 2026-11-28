import type { McpServer } from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import type { Capability } from "../capabilities/types.ts";
import { toRunContext } from "./context.ts";
import { inputSchemaFor } from "./schemas.ts";

/** Tools mode: every selected capability is its own MCP tool. */
export function registerCapabilityTools(
  server: McpServer,
  api: BoatApi,
  capabilities: readonly Capability[]
): void {
  for (const capability of capabilities) {
    server.registerTool(
      capability.name,
      {
        title: capability.title,
        description: capability.description,
        inputSchema: inputSchemaFor(capability.inputSchema),
        annotations: capability.annotations,
        ...(capability.uiResource
          ? { _meta: { ui: { resourceUri: capability.uiResource } } }
          : {}),
      },
      (input: Record<string, unknown>, ctx) =>
        capability.run(toRunContext(api, ctx), input)
    );
  }
}
