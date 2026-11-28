import type { BoatApi } from "../boat-api.ts";
import { operation } from "./api.ts";
import { errorResult } from "./result.ts";
import type { Capability } from "./types.ts";

// People name their sandboxes ("my box ci-runner") and models pass that name where an id goes.
// Every tool with a sandboxId also takes the sandbox's exact name, resolved with one lookup.

// Anything shaped like an id goes to boat as is, so a mistyped id still gets boat's own error.
const SANDBOX_ID = /^bx_/u;

const SANDBOX_ID_PROPERTY = {
  type: "string",
  description: "The sandbox's id, such as bx_ab12cd34, or its exact name.",
};

/** Lets every sandboxId argument be a sandbox name as well as an id. */
export function withSandboxNames(capabilities: Capability[]): Capability[] {
  return capabilities.map((capability) => {
    const { properties } = capability.inputSchema;
    if (!properties?.sandboxId) {
      return capability;
    }
    return {
      ...capability,
      inputSchema: {
        ...capability.inputSchema,
        properties: { ...properties, sandboxId: SANDBOX_ID_PROPERTY },
      },
      run: async (context, input) => {
        const { sandboxId } = input;
        if (typeof sandboxId !== "string" || SANDBOX_ID.test(sandboxId)) {
          return capability.run(context, input);
        }
        const resolved = await idForName(context.api, sandboxId);
        return "id" in resolved
          ? capability.run(context, { ...input, sandboxId: resolved.id })
          : errorResult(resolved.problem);
      },
    };
  });
}

async function idForName(
  api: BoatApi,
  name: string
): Promise<{ id: string } | { problem: string }> {
  const listed = await api.call(operation("sandboxes"), { name, limit: 5 });
  if (!listed.ok || listed.body.kind !== "json") {
    return {
      problem: `"${name}" is not a sandbox id, and boat could not look it up as a name. Sandbox ids look like bx_ab12cd34; list_sandboxes shows them.`,
    };
  }
  const { sandboxes = [] } = listed.body.value as {
    sandboxes?: { id: string; state?: string }[];
  };
  const [only] = sandboxes;
  if (sandboxes.length === 1 && only) {
    return { id: only.id };
  }
  if (sandboxes.length === 0) {
    return {
      problem: `No sandbox is named "${name}". Sandbox ids look like bx_ab12cd34; list_sandboxes shows your sandboxes with their names and ids.`,
    };
  }
  const choices = sandboxes
    .map((sandbox) => `${sandbox.id} (${sandbox.state ?? "unknown"})`)
    .join(", ");
  return {
    problem: `${sandboxes.length} sandboxes are named "${name}": ${choices}. Pass one id.`,
  };
}
