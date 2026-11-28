import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import type { Credentials } from "./oauth.ts";

type Env = Record<string, string | undefined>;

interface StoreFile {
  version: 1;
  /** Keyed by issuer and client id, so a custom issuer or app keeps its own sign-in. */
  accounts: Record<string, Credentials>;
}

/** Where sign-ins live: the platform's per-user config folder, readable only by this user. */
export function credentialsPath(
  env: Env = process.env,
  platform = process.platform
): string {
  if (env.BOAT_MCP_CONFIG_DIR) {
    return path.join(env.BOAT_MCP_CONFIG_DIR, "credentials.json");
  }
  return path.join(configBase(env, platform), "boat-mcp", "credentials.json");
}

function configBase(env: Env, platform: NodeJS.Platform): string {
  if (platform === "darwin") {
    return path.join(homedir(), "Library", "Application Support");
  }
  if (platform === "win32") {
    return env.APPDATA ?? path.join(homedir(), "AppData", "Roaming");
  }
  return env.XDG_CONFIG_HOME ?? path.join(homedir(), ".config");
}

export function accountKey(issuer: string, clientId: string): string {
  return `${issuer.replace(/\/+$/u, "")} ${clientId}`;
}

export async function loadCredentials(
  file: string,
  key: string
): Promise<Credentials | undefined> {
  const store = await readStore(file);
  return store.accounts[key];
}

export async function saveCredentials(
  file: string,
  key: string,
  credentials: Credentials
): Promise<void> {
  const store = await readStore(file);
  store.accounts[key] = credentials;
  await writeStore(file, store);
}

export async function deleteCredentials(
  file: string,
  key: string
): Promise<void> {
  const store = await readStore(file);
  const accounts = Object.fromEntries(
    Object.entries(store.accounts).filter(([name]) => name !== key)
  );
  await writeStore(file, { ...store, accounts });
}

async function readStore(file: string): Promise<StoreFile> {
  try {
    const parsed = JSON.parse(
      await readFile(file, "utf-8")
    ) as Partial<StoreFile>;
    return { version: 1, accounts: parsed.accounts ?? {} };
  } catch {
    return { version: 1, accounts: {} };
  }
}

/** Writes through a temporary file and a rename, so a reader never sees half a file. */
async function writeStore(file: string, store: StoreFile): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(store, null, 2)}\n`, {
    mode: 0o600,
  });
  await rename(temporary, file);
}
