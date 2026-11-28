// Starts a built server over stdio with a placeholder key in each mode and checks the tools it
// lists. Makes no boat requests. Usage: node scripts/smoke.ts [path/to/cli.js]
import { startClient } from "./lib/stdio-client.ts";

const APPS_CLIENT = {
  extensions: {
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
  },
};

const EXPECTED: Record<string, string[] | number> = {
  // Every toolset, push_folder (stdio started inside a project folder), and read_boat_skill.
  tools: 166,
  search: ["search_boat_tools", "call_boat_tool", "read_boat_skill"],
  code: ["search_boat_tools", "run_boat_code", "read_boat_skill"],
  // A client that renders MCP Apps also gets the desktop view's app-only tool.
  "code+apps": [
    "search_boat_tools",
    "run_boat_code",
    "read_boat_skill",
    "desktop_view_action",
  ],
};
const entry = process.argv[2] ?? "dist/cli.js";

const outcomes = await Promise.all(
  Object.entries(EXPECTED).map(([mode, expected]) => check(mode, expected))
);
const failures = [...outcomes, await checkState()].filter(Boolean);
if (failures.length > 0) {
  console.error(`smoke test failed:\n${failures.join("\n")}`);
  process.exit(1);
}
console.log("smoke test passed");

async function check(
  mode: string,
  expected: string[] | number
): Promise<string | undefined> {
  const [serverMode, apps] = mode.split("+");
  const client = await startClient(
    entry,
    { BOAT_API_KEY: "placeholder", BOAT_MCP_MODE: String(serverMode) },
    apps ? APPS_CLIENT : {}
  );
  const tools = await client.listTools();
  client.close();
  const names = tools.map((tool) => tool.name);
  const ok =
    typeof expected === "number"
      ? names.length === expected
      : names.length === expected.length &&
        expected.every((name) => names.includes(name));
  console.log(`${mode} mode: ${names.length} tools`);
  return ok ? undefined : `${mode} mode listed ${names.join(", ")}`;
}

/** Code mode keeps `state` between run_boat_code calls in one connection. */
async function checkState(): Promise<string | undefined> {
  const client = await startClient(entry, {
    BOAT_API_KEY: "placeholder",
    BOAT_MCP_MODE: "code",
  });
  await client.callTool("run_boat_code", { code: "state.count = 1;" });
  const second = await client.callTool("run_boat_code", {
    code: "state.count += 1; return state.count;",
  });
  client.close();
  const text = second.content.find((block) => block.type === "text")?.text;
  return text?.includes('"result":2')
    ? undefined
    : `code mode did not keep state: ${text}`;
}
