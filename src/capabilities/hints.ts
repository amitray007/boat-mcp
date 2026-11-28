import type { CallToolResult } from "@modelcontextprotocol/server";

import type { Capability } from "./types.ts";

// `cmd &` or `nohup cmd &` inside a plain run_command dies when the command returns, because
// boat ends the command's processes. Models reach for it to start servers, then share a dead URL.
const BACKGROUNDED = /(?:^|[^&])&\s*(?:$|[;\n]|sleep\b|curl\b)|\bnohup\b/u;

const BACKGROUND_HINT =
  "Note: processes started in the background with & or nohup stop when this command returns. To keep a server or job running, run it with detached: true instead.";

/** Adds a warning to run_command results when the command backgrounds a process that will die. */
export function withHints(capabilities: Capability[]): Capability[] {
  return capabilities.map((capability) =>
    capability.name === "run_command"
      ? {
          ...capability,
          run: async (context, input) => {
            const result = await capability.run(context, input);
            if (
              input.detached !== true &&
              BACKGROUNDED.test(String(input.command ?? ""))
            ) {
              addWarning(result, BACKGROUND_HINT);
            }
            return result;
          },
        }
      : capability
  );
}

/**
 * Puts the warning inside the JSON result, so a code-mode script still sees one object with
 * its usual fields.
 */
function addWarning(result: CallToolResult, warning: string): void {
  const block = result.content.find((item) => item.type === "text");
  if (block?.type !== "text") {
    return;
  }
  try {
    const value = JSON.parse(block.text) as Record<string, unknown>;
    block.text = JSON.stringify({ ...value, warning });
  } catch {
    block.text = `${block.text}\n${warning}`;
  }
}
