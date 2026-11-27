#!/usr/bin/env node
import { createRequire } from "node:module";

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

import { createBoatApi } from "./boat-api.ts";
import { DEFAULT_API_URL, parseToolsets } from "./config.ts";
import { createServer } from "./server.ts";
import { selectApiTools } from "./tools/api-tools.ts";

const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};
const token = process.env.BOAT_API_KEY;
if (!token) {
  console.error(
    "Set BOAT_API_KEY to a boat API key (boat api-key create, or the dashboard)."
  );
  process.exit(1);
}
const api = createBoatApi({
  baseUrl: process.env.BOAT_API_URL ?? DEFAULT_API_URL,
  token,
  userAgent: `boat-mcp/${version}`,
});
const tools = selectApiTools(parseToolsets(process.env.BOAT_MCP_TOOLSETS));
await createServer({ api, tools, version }).connect(new StdioServerTransport());
