#!/usr/bin/env node
import { createRequire } from "node:module";

import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

import { openBrowser } from "./auth/browser.ts";
import { discover, revoke } from "./auth/oauth.ts";
import type { Endpoints, OAuthClient } from "./auth/oauth.ts";
import { createSession, signInNow } from "./auth/session.ts";
import {
  accountKey,
  credentialsPath,
  deleteCredentials,
  loadCredentials,
} from "./auth/store.ts";
import { createBoatApi, withCreateLabels } from "./boat-api.ts";
import { allCapabilities } from "./capabilities/index.ts";
import { localCapabilities } from "./capabilities/local.ts";
import { withSandboxNames } from "./capabilities/names.ts";
import { loadHttpConfig, loadStdioConfig } from "./config.ts";
import { serveHttp } from "./http/serve.ts";
import { createServer } from "./server.ts";
import { loadBoatSkills } from "./skills.ts";

const { version } = createRequire(import.meta.url)("../package.json") as {
  version: string;
};
const USAGE = `Usage:
  boat-mcp          Serve over stdio. Signs in with boat on first use, or uses BOAT_API_KEY.
  boat-mcp login    Sign in with boat now, in the browser.
  boat-mcp logout   Sign out and forget the saved sign-in.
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
    case "login": {
      await login();
      return;
    }
    case "logout": {
      await logout();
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
  const api = withCreateLabels(
    createBoatApi({
      baseUrl: config.apiUrl,
      token:
        config.apiKey ??
        createSession({
          client: config.oauth,
          file: credentialsPath(),
          openBrowser,
        }),
      userAgent: `boat-mcp/${version}`,
    }),
    config.labels
  );
  const capabilities = config.localRoot
    ? [
        ...allCapabilities(),
        ...withSandboxNames(localCapabilities(config.localRoot)),
      ]
    : allCapabilities();
  await createServer({
    api,
    capabilities,
    mode: config.mode,
    selection: config.selection,
    version,
    skills: await loadBoatSkills(capabilities),
    knowsClientCapabilities: true,
  }).connect(new StdioServerTransport());
}

async function login(): Promise<void> {
  const config = loadStdioConfig(process.env);
  const signedIn = await signInNow({
    client: config.oauth,
    file: credentialsPath(),
    openBrowser,
  });
  console.error(
    `Signed in with boat${signedIn.scope ? ` (${signedIn.scope})` : ""}.`
  );
}

async function logout(): Promise<void> {
  const { oauth } = loadStdioConfig(process.env);
  const file = credentialsPath();
  const key = accountKey(oauth.issuer, oauth.clientId);
  const saved = await loadCredentials(file, key);
  if (!saved) {
    console.error("Not signed in.");
    return;
  }
  const endpoints = await discoverOrSkip(oauth);
  if (endpoints) {
    await Promise.all(
      [saved.refreshToken, saved.accessToken]
        .filter((token): token is string => Boolean(token))
        .map((token) => revoke(oauth, endpoints, token))
    );
  }
  await deleteCredentials(file, key);
  console.error("Signed out.");
}

/** Signing out works offline: without the server, only the revocation is skipped. */
async function discoverOrSkip(
  client: OAuthClient
): Promise<Endpoints | undefined> {
  try {
    return await discover(client);
  } catch {
    return undefined;
  }
}
