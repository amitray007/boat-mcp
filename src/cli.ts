#!/usr/bin/env node
import { createRequire } from "node:module";

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

import { createBoatApi } from "./boat-api.ts";
import { allCapabilities } from "./capabilities/index.ts";
import { localCapabilities } from "./capabilities/local.ts";
import { loadHttpConfig, loadStdioConfig } from "./config.ts";
import { serveHttp } from "./http/serve.ts";
import { createServer } from "./server.ts";

const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};
const USAGE = `Usage:
  boat-mcp          Serve over stdio. Needs BOAT_API_KEY.
  boat-mcp serve    Serve Streamable HTTP as an OAuth resource server. Needs BOAT_MCP_PUBLIC_URL.`;

try {
  await run(process.argv[2]);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}

async function run(command: string | undefined): Promise<void> {
  switch (command) {
    case undefined: {
      await serveStdio();
      return;
    }
    case "serve": {
      await serveHttp(loadHttpConfig(process.env), version);
      return;
    }
    default: {
      console.error(USAGE);
      process.exit(command === "--help" || command === "-h" ? 0 : 1);
    }
  }
}

async function serveStdio(): Promise<void> {
  const config = loadStdioConfig(process.env);
  const api = createBoatApi({
    baseUrl: config.apiUrl,
    token: config.apiKey,
    userAgent: `boat-mcp/${version}`,
  });
  await createServer({
    api,
    capabilities: config.localRoot
      ? [...allCapabilities(), ...localCapabilities(config.localRoot)]
      : allCapabilities(),
    mode: config.mode,
    selection: config.selection,
    version,
    knowsClientCapabilities: true,
  }).connect(new StdioServerTransport());
}
