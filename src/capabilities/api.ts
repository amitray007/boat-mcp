import { operations } from "../generated/operations.ts";
import type { Operation } from "../operation.ts";
import { CATALOG } from "./catalog.ts";
import { toToolResult } from "./result.ts";
import type { Capability } from "./types.ts";

/** One capability per catalogued boat API operation, in catalog order. */
export function apiCapabilities(): Capability[] {
  const byId = new Map(operations.map((op) => [op.id, op]));
  return Object.entries(CATALOG).flatMap(([id, entry]) => {
    const op = byId.get(id);
    if (!op) {
      return [];
    }
    return [
      {
        name: entry.name,
        title: op.summary,
        description: describe(op),
        toolset: entry.toolset,
        inputSchema: op.inputSchema,
        ...(op.returns ? { returns: op.returns } : {}),
        annotations: annotate(op),
        run: async ({ api }, input) => toToolResult(await api.call(op, input)),
      },
    ];
  });
}

/** The operation behind an API capability, for workflows that call the API directly. */
export function operation(id: string): Operation {
  const found = operations.find((candidate) => candidate.id === id);
  if (!found) {
    throw new Error(
      `boat API operation ${id} is missing from the generated catalog`
    );
  }
  return found;
}

function describe(op: Operation): string {
  return op.description ? `${op.summary}. ${op.description}` : op.summary;
}

function annotate(op: Operation) {
  return {
    readOnlyHint: op.method === "GET",
    destructiveHint: op.method === "DELETE",
    idempotentHint: ["GET", "PUT", "DELETE"].includes(op.method),
    openWorldHint: true,
  };
}
