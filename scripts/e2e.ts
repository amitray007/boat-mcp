// Runs one sandbox lifecycle against the real boat API through the built server, then deletes the
// sandbox. Costs a few seconds of a small sandbox. Needs BOAT_API_KEY with sandbox.create,
// sandbox.delete-own, exec, file.read, file.write, and desktop.
// Usage: node --env-file=.env scripts/e2e.ts [path/to/cli.js]
import { startClient } from "./lib/stdio-client.ts";
import type { ToolResult } from "./lib/stdio-client.ts";

const key = process.env.BOAT_API_KEY;
if (!key) {
  throw new Error("Set BOAT_API_KEY.");
}
const client = await startClient(process.argv[2] ?? "dist/cli.js", {
  BOAT_API_KEY: key,
  BOAT_MCP_MODE: "tools",
});
let sandboxId: string | undefined;
try {
  const created = json(
    await step("create_sandbox", { type: "small", name: "boat-mcp-e2e" })
  );
  sandboxId = (created.sandbox as { id: string }).id;
  const ran = json(
    await step("run_command", {
      sandboxId,
      command: "echo boat-mcp-$((40 + 2))",
    })
  );
  expect(String(ran.stdout).includes("boat-mcp-42"), "run_command output");
  await step("write_file", {
    sandboxId,
    path: "e2e.txt",
    content: "hello from boat-mcp",
  });
  const read = json(await step("read_file", { sandboxId, path: "e2e.txt" }));
  expect(read.content === "hello from boat-mcp", "read_file content");
  await step("open_desktop", { sandboxId });
  console.log("e2e passed");
} finally {
  if (sandboxId) {
    await step("delete_sandbox", { sandboxId });
  }
  client.close();
}

async function step(
  name: string,
  args: Record<string, unknown>
): Promise<ToolResult> {
  const result = await client.callTool(name, args);
  const text = result.content[0]?.text ?? "";
  console.log(
    `${result.isError ? "FAIL" : "ok  "} ${name}: ${text.slice(0, 160)}`
  );
  if (result.isError) {
    throw new TypeError(`${name} failed`);
  }
  return result;
}

function json(result: ToolResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

function expect(condition: boolean, what: string): void {
  if (!condition) {
    throw new Error(`unexpected ${what}`);
  }
}
