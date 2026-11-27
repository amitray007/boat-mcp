import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";

import type { BoatApi } from "../boat-api.ts";
import { operations } from "../generated/operations.ts";
import type { Operation } from "../operation.ts";
import { CATALOG } from "./catalog.ts";
import type { Toolset } from "./catalog.ts";
import { toToolResult } from "./result.ts";

type JsonSchemaInput = Parameters<typeof z.fromJSONSchema>[0];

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
        inputSchema: toZod(operation),
        annotations: annotate(operation),
      },
      async (input: Record<string, unknown>) =>
        toToolResult(await api.call(operation, input))
    );
  }
}

function toZod(operation: Operation): z.ZodObject {
  return z.fromJSONSchema(
    operation.inputSchema as JsonSchemaInput
  ) as z.ZodObject;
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
