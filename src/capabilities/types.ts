import type {
  CallToolResult,
  ToolAnnotations,
} from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import type { JsonObjectSchema } from "../operation.ts";
import type { Toolset } from "./catalog.ts";

/**
 * One thing the server can do for a client: a boat API operation, a desktop action, or a
 * workflow built from several calls. Every serving mode (tools, search, code) reads the same
 * capabilities, so a capability is written once and works everywhere.
 */
export interface Capability {
  name: string;
  title: string;
  description: string;
  toolset: Toolset;
  inputSchema: JsonObjectSchema;
  annotations: ToolAnnotations;
  /** Short TypeScript-style type of the parsed result, shown by search_boat_tools. */
  returns?: string;
  /** ui:// resource that renders this capability's result in hosts that support MCP Apps. */
  uiResource?: string;
  run: (
    context: RunContext,
    input: Record<string, unknown>
  ) => Promise<CallToolResult>;
}

export interface RunContext {
  api: BoatApi;
  /** Reports progress on a long call. A no-op when the client asked for no progress. */
  progress: (message: string, done?: number, total?: number) => Promise<void>;
  signal: AbortSignal;
}
