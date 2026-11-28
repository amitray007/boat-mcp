import { errorResult } from "./result.ts";
import type { Capability } from "./types.ts";

/** Label on every sandbox this server creates, so cleanup_sandboxes can find them. */
export const MANAGED_LABEL = { key: "managed-by", value: "boat-mcp" } as const;

/** Tools that create sandboxes: they get the managed label and the cost confirmation. */
const CREATORS = new Set([
  "create_sandbox",
  "fork_sandbox",
  "run_in_fresh_sandbox",
]);
const COSTLY_TYPES = new Set(["large", "xlarge"]);
const CONFIRM = {
  type: "boolean",
  description:
    "Set to true only after the user agreed to the cost. Required for large or xlarge machines and for creating more than one sandbox.",
};

/** Wraps the capabilities that create sandboxes with the managed label and a cost confirmation. */
export function withGuards(capabilities: Capability[]): Capability[] {
  return capabilities.map((capability) =>
    CREATORS.has(capability.name) ? guardCreator(capability) : capability
  );
}

function guardCreator(capability: Capability): Capability {
  return {
    ...capability,
    inputSchema: {
      ...capability.inputSchema,
      properties: { ...capability.inputSchema.properties, confirm: CONFIRM },
    },
    run: (context, input) => {
      const { confirm, ...rest } = input;
      const cost = costlyReason(rest);
      if (cost && confirm !== true) {
        return Promise.resolve(
          errorResult(
            `Not created: ${cost}. Tell the user what it costs, and call again with confirm: true if they agree.`
          )
        );
      }
      return capability.run(context, withManagedLabel(capability.name, rest));
    },
  };
}

function costlyReason(input: Record<string, unknown>): string | undefined {
  if (typeof input.type === "string" && COSTLY_TYPES.has(input.type)) {
    return `a ${input.type} machine bills at 2x or more the default rate`;
  }
  if (typeof input.count === "number" && input.count > 1) {
    return `this creates ${input.count} sandboxes at once`;
  }
  return undefined;
}

function withManagedLabel(
  name: string,
  input: Record<string, unknown>
): Record<string, unknown> {
  // run_in_fresh_sandbox labels its own sandbox.
  if (name === "run_in_fresh_sandbox") {
    return input;
  }
  const labels = (input.labels ?? {}) as Record<string, string>;
  return {
    ...input,
    labels: { [MANAGED_LABEL.key]: MANAGED_LABEL.value, ...labels },
  };
}
