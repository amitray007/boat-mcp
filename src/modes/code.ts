import { fromJsonSchema } from "@modelcontextprotocol/server";
import type {
  CallToolResult,
  ContentBlock,
  JsonSchemaType,
  McpServer,
} from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import type { Capability, RunContext } from "../capabilities/types.ts";
import { toRunContext } from "./context.ts";
import { runScript } from "./script-runner.ts";
import type { ScriptLimits } from "./script-runner.ts";
import { registerSearchTool } from "./search.ts";
import { resolveCall } from "./validate.ts";

const LIMITS: ScriptLimits = {
  timeoutMs: 280_000,
  cpuMs: 5000,
  memoryBytes: 64 * 1024 * 1024,
  maxCalls: 100,
  maxLogs: 200,
};
const MAX_IMAGES = 10;
const MAX_STATE_CHARS = 256 * 1024;

const EXECUTE_DESCRIPTION = `Run JavaScript that calls boat tools, to do several steps in one go. The skills (read_boat_skill) list the tools for each kind of task with their inputs; search_boat_tools finds any other tool.

The code is the body of an async function. Call a tool with \`await tools.<name>(args)\`; it returns the tool's JSON result and throws if the tool fails. Use console.log for notes, \`await sleep(ms)\` to wait (up to 60 seconds at a time), and \`return\` a final value. \`state\` is an object whose JSON contents carry over to the next run_boat_code call in this connection, such as a sandboxId or page refs. Images from tools come back as { image: n } and are attached to the result. Limits: ${LIMITS.timeoutMs / 1000} seconds, ${LIMITS.cpuMs / 1000} seconds of script CPU time, ${LIMITS.maxCalls} tool calls, ${MAX_IMAGES} images, no network or file access except through tools.

Example:
const { sandbox } = await tools.create_sandbox({ type: "small" });
const run = await tools.run_command({ sandboxId: sandbox.id, command: "uname -a" });
await tools.delete_sandbox({ sandboxId: sandbox.id });
return run.stdout;`;

// Built once: the SDK caches compiled schemas by object, and a hosted server registers this per request.
const EXECUTE_INPUT = fromJsonSchema<{ code: string }>({
  type: "object",
  properties: {
    code: {
      type: "string",
      description: "JavaScript, run as the body of an async function.",
    },
  },
  required: ["code"],
} as JsonSchemaType);

/** Code mode: search_boat_tools to learn the tools, run_boat_code to run a script that calls them. */
export function registerCodeMode(
  server: McpServer,
  api: BoatApi,
  capabilities: readonly Capability[]
): void {
  const byName = new Map(
    capabilities.map((capability) => [capability.name, capability])
  );
  // One per server: over stdio that is one connection; a hosted server builds one per request.
  const saved = { state: "{}" };
  registerSearchTool(
    server,
    capabilities,
    "Then call them from run_boat_code as tools.<name>(args)."
  );
  server.registerTool(
    "run_boat_code",
    {
      title: "Run a script against boat",
      description: EXECUTE_DESCRIPTION,
      inputSchema: EXECUTE_INPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
    },
    async ({ code }, ctx) => {
      const context = toRunContext(api, ctx);
      const images: ContentBlock[] = [];
      const outcome = await runScript(
        withState(code, saved.state),
        (name, args) => callFromScript(byName, name, args, context, images),
        LIMITS
      );
      const { value, state } = splitState(outcome.value);
      const logs = [...outcome.logs];
      if (state !== undefined) {
        if (state.length <= MAX_STATE_CHARS) {
          saved.state = state;
        } else {
          logs.push(
            `state was not kept: over ${MAX_STATE_CHARS / 1024} KB of JSON`
          );
        }
      }
      const summary = { logs, result: value, error: outcome.error };
      return {
        isError: outcome.error !== undefined,
        content: [...images, { type: "text", text: JSON.stringify(summary) }],
      };
    }
  );
}

const STATE_KEY = "__boatState";
const VALUE_KEY = "__boatValue";

/** Wraps a script so it starts with the saved `state` and hands back what it holds at the end. */
function withState(code: string, state: string): string {
  // The script starts on the wrapper's first line, so error line numbers match the script's.
  return `globalThis.state = ${state}; const ${VALUE_KEY} = await (async () => {${code}
})();
return { ${VALUE_KEY}, ${STATE_KEY}: JSON.stringify(globalThis.state ?? {}) };`;
}

function splitState(result: unknown): { value: unknown; state?: string } {
  if (typeof result === "object" && result !== null && STATE_KEY in result) {
    const record = result as Record<string, unknown>;
    return {
      value: record[VALUE_KEY],
      state:
        typeof record[STATE_KEY] === "string" ? record[STATE_KEY] : undefined,
    };
  }
  return { value: result };
}

async function callFromScript(
  byName: ReadonlyMap<string, Capability>,
  name: string,
  args: unknown,
  context: RunContext,
  images: ContentBlock[]
): Promise<unknown> {
  const found = await resolveCall(byName, name, args);
  if ("problem" in found) {
    throw new Error(found.problem);
  }
  return resultValue(
    await found.capability.run(context, args as Record<string, unknown>),
    images
  );
}

/** What a script sees for a tool result: parsed JSON, text, or { image: n } for each image. */
function resultValue(result: CallToolResult, images: ContentBlock[]): unknown {
  const texts = result.content
    .filter((block) => block.type === "text")
    .map((block) => block.text);
  if (result.isError) {
    throw new TypeError(texts.join("\n") || "The tool failed.");
  }
  const values: unknown[] = result.content.flatMap((block) => {
    if (block.type === "image") {
      if (images.length >= MAX_IMAGES) {
        return [
          { imageDropped: `only the first ${MAX_IMAGES} images are attached` },
        ];
      }
      images.push(block);
      return [{ image: images.length, mimeType: block.mimeType }];
    }
    return block.type === "text" ? [parseJson(block.text)] : [];
  });
  return values.length === 1 ? values[0] : values;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}
