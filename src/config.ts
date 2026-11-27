import { DEFAULT_TOOLSETS, TOOLSETS } from "./tools/catalog.ts";
import type { Toolset } from "./tools/catalog.ts";

export const DEFAULT_API_URL = "https://boat.dev/api/v1";

/** Parses BOAT_MCP_TOOLSETS: a comma list of toolset names, or "all". Empty means the defaults. */
export function parseToolsets(value: string | undefined): readonly Toolset[] {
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
