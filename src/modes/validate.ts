import { fromJsonSchema } from "@modelcontextprotocol/server";
import type { JsonSchemaType } from "@modelcontextprotocol/server";

import type { Capability } from "../capabilities/types.ts";

/** Checks input against a capability's schema. Returns the problems, or undefined when it is valid. */
export async function inputProblems(
  capability: Capability,
  input: unknown
): Promise<string | undefined> {
  const schema = fromJsonSchema<Record<string, unknown>>(
    capability.inputSchema as JsonSchemaType
  );
  const result = await schema["~standard"].validate(input);
  if (!result.issues) {
    return undefined;
  }
  return result.issues
    .map(
      (issue) =>
        `${(issue.path ?? []).map(pathKey).join(".") || "input"}: ${issue.message}`
    )
    .join("; ");
}

function pathKey(segment: PropertyKey | { key: PropertyKey }): string {
  return String(typeof segment === "object" ? segment.key : segment);
}
