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
import { inputProblems } from "./validate.ts";

const LIMITS: ScriptLimits = {
  timeoutMs: 280_000,
  cpuMs: 5000,
  memoryBytes: 64 * 1024 * 1024,
  maxCalls: 100,
  maxLogs: 200,
};
const MAX_IMAGES = 10;

const EXECUTE_DESCRIPTION = `Run JavaScript that calls boat tools, to do several steps in one go. Find tools and their input schemas with search_tools first.

The code is the body of an async function. Call a tool with \`await tools.<name>(args)\`; it returns the tool's JSON result and throws if the tool fails. Use console.log for notes and \`return\` a final value. Images from tools come back as { image: n } and are attached to the result. Limits: ${LIMITS.timeoutMs / 1000} seconds, ${LIMITS.cpuMs / 1000} seconds of script CPU time, ${LIMITS.maxCalls} tool calls, ${MAX_IMAGES} images, no network or file access except through tools.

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

/** Code mode: search_tools to learn the tools, execute_code to run a script that calls them. */
export function registerCodeMode(
  server: McpServer,
  api: BoatApi,
  capabilities: readonly Capability[]
): void {
  const byName = new Map(
    capabilities.map((capability) => [capability.name, capability])
  );
  registerSearchTool(
    server,
    capabilities,
    "Then call them from execute_code as tools.<name>(args)."
  );
  server.registerTool(
    "execute_code",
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
        code,
        (name, args) =>
          callFromScript(byName.get(name), name, args, context, images),
        LIMITS
      );
      const summary = {
        logs: outcome.logs,
        result: outcome.value,
        error: outcome.error,
      };
      return {
        isError: outcome.error !== undefined,
        content: [...images, { type: "text", text: JSON.stringify(summary) }],
      };
    }
  );
}

async function callFromScript(
  capability: Capability | undefined,
  name: string,
  args: unknown,
  context: RunContext,
  images: ContentBlock[]
): Promise<unknown> {
  if (!capability) {
    throw new Error(`No tool named ${name}. Use search_tools to find one.`);
  }
  const problems = await inputProblems(capability, args);
  if (problems) {
    throw new Error(`Invalid arguments for ${name}: ${problems}`);
  }
  return resultValue(
    await capability.run(context, args as Record<string, unknown>),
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
