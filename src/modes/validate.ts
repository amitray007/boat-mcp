import type { Capability } from "../capabilities/types.ts";
import { inputSchemaFor } from "./schemas.ts";

/** Checks input against a capability's schema. Returns the problems, or undefined when it is valid. */
async function inputProblems(
  capability: Capability,
  input: unknown
): Promise<string | undefined> {
  const schema = inputSchemaFor(capability.inputSchema);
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

/** Finds the named capability and checks the input. Returns it, or the problem to report. */
export async function resolveCall(
  byName: ReadonlyMap<string, Capability>,
  name: string,
  input: unknown
): Promise<{ capability: Capability } | { problem: string }> {
  const capability = byName.get(name);
  if (!capability) {
    return {
      problem: `No tool named ${name}. Use search_boat_tools to find one.`,
    };
  }
  const problems = await inputProblems(capability, input);
  return problems
    ? { problem: `Invalid arguments for ${name}: ${problems}` }
    : { capability };
}

function pathKey(segment: PropertyKey | { key: PropertyKey }): string {
  return String(typeof segment === "object" ? segment.key : segment);
}
