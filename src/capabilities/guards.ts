import type { BoatApi } from "../boat-api.ts";
import { operation } from "./api.ts";
import { errorResult } from "./result.ts";
import type { Capability } from "./types.ts";

/** Label on every sandbox this server creates, so cleanup_sandboxes can find them. */
export const MANAGED_LABEL = { key: "managed-by", value: "boat-mcp" } as const;

/** Tools that create sandboxes: they get the managed label and the cost confirmation. */
const CREATORS = new Set([
  "create_sandbox",
  "fork_sandbox",
  "run_in_fresh_sandbox",
  "delegate_task",
]);
const COSTLY_TYPES = new Set(["large", "xlarge"]);
const CONFIRM = {
  type: "boolean",
  description:
    "Set to true only after the user agreed to the cost. Required for large or xlarge machines, for creating more than one sandbox, and for share codes whose machine size is unknown.",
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
    run: async (context, input) => {
      const { confirm, ...rest } = input;
      if (confirm !== true) {
        const cost = await costlyReason(context.api, capability.name, rest);
        if (cost) {
          return errorResult(
            `Not created: ${cost}. Tell the user what it costs, and call again with confirm: true if they agree.`
          );
        }
      }
      return capability.run(context, withManagedLabel(capability.name, rest));
    },
  };
}

/** Why a create needs confirmation, or undefined. A fork or deploy inherits its source's size. */
async function costlyReason(
  api: BoatApi,
  name: string,
  input: Record<string, unknown>
): Promise<string | undefined> {
  if (typeof input.count === "number" && input.count > 1) {
    return `this creates ${input.count} sandboxes at once`;
  }
  const type =
    typeof input.type === "string"
      ? input.type
      : await inheritedType(api, name, input);
  if (type === "unknown") {
    return "it deploys a share code, and its machine size is unknown";
  }
  return type && COSTLY_TYPES.has(type)
    ? `a ${type} machine bills at 2x or more the default rate`
    : undefined;
}

async function inheritedType(
  api: BoatApi,
  name: string,
  input: Record<string, unknown>
): Promise<string | undefined> {
  if (name === "fork_sandbox") {
    return typeOf(
      await api.call(operation("get"), { sandboxId: input.sandboxId }),
      "sandbox"
    );
  }
  if (typeof input.from !== "string") {
    return undefined;
  }
  if (input.from.startsWith("bsh_")) {
    return "unknown";
  }
  return typeOf(
    await api.call(operation("getSavedSnapshot"), { name: input.from }),
    "snapshot"
  );
}

function typeOf(
  result: Awaited<ReturnType<BoatApi["call"]>>,
  key: string
): string | undefined {
  if (!result.ok || result.body.kind !== "json") {
    return undefined;
  }
  // The top-level `type` is boat's response discriminator; the machine size is on the object.
  const type = (
    result.body.value as Record<string, { type?: unknown } | undefined>
  )[key]?.type;
  return typeof type === "string" ? type : undefined;
}

function withManagedLabel(
  name: string,
  input: Record<string, unknown>
): Record<string, unknown> {
  // These label the sandbox they create themselves.
  if (name === "run_in_fresh_sandbox" || name === "delegate_task") {
    return input;
  }
  const labels = (input.labels ?? {}) as Record<string, string>;
  return {
    ...input,
    labels: { ...labels, [MANAGED_LABEL.key]: MANAGED_LABEL.value },
  };
}
