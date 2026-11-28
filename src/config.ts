import { homedir } from "node:os";

import { TOOLSETS } from "./capabilities/catalog.ts";
import type { Toolset } from "./capabilities/catalog.ts";
import type { Selection } from "./capabilities/index.ts";
import { MODES } from "./modes/mode.ts";
import type { Mode } from "./modes/mode.ts";

type Env = Record<string, string | undefined>;

/** How the server presents its capabilities. Shared by both transports. */
export interface Presentation {
  mode: Mode;
  selection: Selection;
}

export interface StdioConfig extends Presentation {
  apiUrl: string;
  /** A boat API key. Without one, the server uses "Sign in with boat". */
  apiKey: string | undefined;
  /** The public OAuth app the stdio server signs in through. */
  oauth: { issuer: string; clientId: string; scopes: string[] };
  /** Folder push_folder may copy from, or undefined to leave push_folder off. */
  localRoot: string | undefined;
  /** Labels added to every sandbox the server creates, from BOAT_MCP_LABELS (`key=value,...`). */
  labels: Record<string, string>;
}

export interface HttpConfig extends Presentation {
  apiUrl: string;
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
  // boat-mcp's public OAuth app: no secret, loopback redirects only (RFC 8252).
  clientId: "boatapp_1aZuv2aLspXd99JXdx1mBVQZ",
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
    ...loadPresentation(env),
    apiUrl: env.BOAT_API_URL ?? DEFAULTS.apiUrl,
    apiKey: env.BOAT_API_KEY || undefined,
    oauth: {
      issuer: env.BOAT_OAUTH_ISSUER ?? DEFAULTS.issuer,
      clientId: env.BOAT_MCP_CLIENT_ID ?? DEFAULTS.clientId,
      scopes: scopesFrom(env),
    },
    localRoot: localRoot(env),
    labels: labelsFrom(env.BOAT_MCP_LABELS),
  };
}

function labelsFrom(value: string | undefined): Record<string, string> {
  const pairs = (value ?? "")
    .split(",")
    .map((pair) => pair.split("=").map((part) => part.trim()))
    .filter(([key, label]) => key && label);
  return Object.fromEntries(pairs);
}

/**
 * BOAT_MCP_LOCAL_ROOT, or the folder the client started the server in. A client that starts it
 * in / or the home folder (some desktop apps do) gets no push_folder unless the variable is set,
 * so a prompt cannot reach the whole disk.
 */
function localRoot(env: Env): string | undefined {
  if (env.BOAT_MCP_LOCAL_ROOT) {
    return env.BOAT_MCP_LOCAL_ROOT;
  }
  const cwd = process.cwd();
  return cwd === "/" || cwd === homedir() ? undefined : cwd;
}

export function loadHttpConfig(env: Env): HttpConfig {
  return {
    ...loadPresentation(env),
    apiUrl: env.BOAT_API_URL ?? DEFAULTS.apiUrl,
    resourceUrl: new URL(
      required(
        env,
        "BOAT_MCP_PUBLIC_URL",
        "the public URL of the MCP endpoint, such as https://mcp.example.com/mcp"
      )
    ),
    issuer: env.BOAT_OAUTH_ISSUER ?? DEFAULTS.issuer,
    scopes: scopesFrom(env),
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

/**
 * A connection's presentation: the server's defaults, overridden by `mode` and `toolsets` query
 * parameters on the MCP URL. A connection can narrow the toolsets but not go past what the
 * operator allows, and it cannot turn off read-only.
 */
export function presentationFor(
  url: URL,
  defaults: Presentation
): Presentation {
  const mode = url.searchParams.get("mode");
  const requested = url.searchParams.get("toolsets");
  const toolsets = requested
    ? parseToolsets(requested)
    : defaults.selection.toolsets;
  const refused = toolsets.filter(
    (toolset) => !defaults.selection.allowed.includes(toolset)
  );
  if (refused.length > 0) {
    throw new Error(
      `This server does not offer the toolset ${refused.join(", ")}.`
    );
  }
  return {
    mode: mode ? parseMode(mode) : defaults.mode,
    selection: { ...defaults.selection, toolsets },
  };
}

/** BOAT_MCP_TOOLSETS both picks the tools-mode toolsets and limits every mode to them. */
function loadPresentation(env: Env): Presentation {
  const configured = env.BOAT_MCP_TOOLSETS
    ? parseToolsets(env.BOAT_MCP_TOOLSETS)
    : undefined;
  return {
    mode: parseMode(env.BOAT_MCP_MODE ?? "code"),
    selection: {
      toolsets: configured ?? TOOLSETS,
      allowed: configured ?? TOOLSETS,
      readOnly: env.BOAT_MCP_READ_ONLY === "true",
    },
  };
}

function parseMode(value: string): Mode {
  if (!(MODES as readonly string[]).includes(value)) {
    throw new Error(
      `Unknown mode "${value}". Choose from: ${MODES.join(", ")}.`
    );
  }
  return value as Mode;
}

/** A comma list of toolset names, or "all". Empty means all. */
function parseToolsets(value: string): readonly Toolset[] {
  const names = value
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (names.length === 0) {
    return TOOLSETS;
  }
  if (names.includes("all")) {
    return TOOLSETS;
  }
  const unknown = names.filter(
    (name) => !(TOOLSETS as readonly string[]).includes(name)
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown toolset ${unknown.join(", ")}. Choose from: all, ${TOOLSETS.join(", ")}.`
    );
  }
  return names as Toolset[];
}

function scopesFrom(env: Env): string[] {
  return (
    env.BOAT_MCP_SCOPES?.split(/[\s,]+/u).filter(Boolean) ?? DEFAULTS.scopes
  );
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
