import { fromJsonSchema } from "@modelcontextprotocol/server";
import type { JsonSchemaType, McpServer } from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import { operations } from "../generated/operations.ts";
import type { Operation } from "../operation.ts";
import { CATALOG } from "./catalog.ts";
import type { Toolset } from "./catalog.ts";
import { toToolResult } from "./result.ts";

export interface ApiTool {
  name: string;
  operation: Operation;
}

/** The tools of the given toolsets, one per boat API operation, in catalog order. */
export function selectApiTools(toolsets: readonly Toolset[]): ApiTool[] {
  const byId = new Map(
    operations.map((operation) => [operation.id, operation])
  );
  return Object.entries(CATALOG).flatMap(([id, entry]) => {
    const operation = byId.get(id);
    return operation && toolsets.includes(entry.toolset)
      ? [{ name: entry.name, operation }]
      : [];
  });
}

export function registerApiTools(
  server: McpServer,
  api: BoatApi,
  tools: readonly ApiTool[]
): void {
  for (const { name, operation } of tools) {
    server.registerTool(
      name,
      {
        title: operation.summary,
        description: describe(operation),
        inputSchema: fromJsonSchema<Record<string, unknown>>(
          operation.inputSchema as JsonSchemaType
        ),
        annotations: annotate(operation),
      },
      async (input: Record<string, unknown>) =>
        toToolResult(await api.call(operation, input))
    );
  }
}

function describe(operation: Operation): string {
  return operation.description
    ? `${operation.summary}. ${operation.description}`
    : operation.summary;
}

function annotate(operation: Operation) {
  return {
    readOnlyHint: operation.method === "GET",
    destructiveHint: operation.method === "DELETE",
    idempotentHint: ["GET", "PUT", "DELETE"].includes(operation.method),
    openWorldHint: true,
  };
}
