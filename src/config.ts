import { DEFAULT_TOOLSETS, TOOLSETS } from "./tools/catalog.ts";
import type { Toolset } from "./tools/catalog.ts";

type Env = Record<string, string | undefined>;

export interface StdioConfig {
  apiUrl: string;
  apiKey: string;
  toolsets: readonly Toolset[];
}

export interface HttpConfig {
  apiUrl: string;
  toolsets: readonly Toolset[];
  resourceUrl: URL;
  issuer: string;
  /** OAuth scopes the server asks clients to request. */
  scopes: string[];
  host: string;
  port: number;
  tokenCacheMs: number;
}

const DEFAULTS = {
  apiUrl: "https://boat.dev/api/v1",
  issuer: "https://boat.dev",
  // Everyday sandbox work; deletes are limited to sandboxes the client created.
  scopes: [
    "account.read",
    "sandbox.read",
    "sandbox.create",
    "sandbox.update",
    "sandbox.stop",
    "sandbox.resume",
    "sandbox.fork",
    "sandbox.delete-own",
    "agent.prompt",
    "exec",
    "file.read",
    "file.write",
    "desktop",
    "host",
    "snapshot.read",
    "snapshot.write",
  ],
  host: "0.0.0.0",
  port: 3000,
  tokenCacheSeconds: 60,
};

export function loadStdioConfig(env: Env): StdioConfig {
  return {
    apiUrl: env.BOAT_API_URL ?? DEFAULTS.apiUrl,
    apiKey: required(
      env,
      "BOAT_API_KEY",
      "a boat API key (boat api-key create, or the dashboard)"
    ),
    toolsets: parseToolsets(env.BOAT_MCP_TOOLSETS),
  };
}

export function loadHttpConfig(env: Env): HttpConfig {
  return {
    apiUrl: env.BOAT_API_URL ?? DEFAULTS.apiUrl,
    toolsets: parseToolsets(env.BOAT_MCP_TOOLSETS),
    resourceUrl: new URL(
      required(
        env,
        "BOAT_MCP_PUBLIC_URL",
        "the public URL of the MCP endpoint, such as https://mcp.example.com/mcp"
      )
    ),
    issuer: env.BOAT_OAUTH_ISSUER ?? DEFAULTS.issuer,
    scopes:
      env.BOAT_MCP_SCOPES?.split(/[\s,]+/u).filter(Boolean) ?? DEFAULTS.scopes,
    host: env.HOST ?? DEFAULTS.host,
    port: positiveInteger(env, "PORT", DEFAULTS.port),
    tokenCacheMs:
      positiveInteger(
        env,
        "BOAT_MCP_TOKEN_CACHE_SECONDS",
        DEFAULTS.tokenCacheSeconds
      ) * 1000,
  };
}

/** BOAT_MCP_TOOLSETS: a comma list of toolset names, or "all". Empty means the defaults. */
function parseToolsets(value: string | undefined): readonly Toolset[] {
  const names = (value ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length === 0) {
    return DEFAULT_TOOLSETS;
  }
  if (names.includes("all")) {
    return TOOLSETS;
  }
  const unknown = names.filter(
    (name) => !(TOOLSETS as readonly string[]).includes(name)
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown toolset ${unknown.join(", ")} in BOAT_MCP_TOOLSETS. Choose from: all, ${TOOLSETS.join(", ")}.`
    );
  }
  return names as Toolset[];
}

function required(env: Env, name: string, what: string): string {
  const value = env[name];
  if (!value) {
    throw new Error(`Set ${name} to ${what}.`);
  }
  return value;
}

function positiveInteger(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}".`);
  }
  return value;
}
