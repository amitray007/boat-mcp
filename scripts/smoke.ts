// Starts a built server over stdio with a placeholder key and checks that it lists the default tools.
// Makes no boat requests. Usage: node scripts/smoke.ts [path/to/cli.js]
import { startClient } from "./lib/stdio-client.ts";

const EXPECTED_DEFAULT_TOOLS = 70;
const client = await startClient(process.argv[2] ?? "dist/cli.js", {
  BOAT_API_KEY: "placeholder",
});
const timer = setTimeout(() => fail("timed out"), 10_000);
const tools = await client.listTools();
clearTimeout(timer);
client.close();
if (tools.length !== EXPECTED_DEFAULT_TOOLS) {
  fail(`expected ${EXPECTED_DEFAULT_TOOLS} tools, got ${tools.length}`);
}
console.log(`smoke test passed: ${tools.length} tools`);

function fail(message: string): never {
  console.error(`smoke test failed: ${message}`);
  client.close();
  process.exit(1);
}
