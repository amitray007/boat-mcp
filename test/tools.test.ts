import { describe, expect, it } from "vitest";

import { operations } from "../src/generated/operations.ts";
import { selectApiTools } from "../src/tools/api-tools.ts";
import { CATALOG, EXCLUDED, TOOLSETS } from "../src/tools/catalog.ts";

describe("tool catalog", () => {
  it("names a tool for, or excludes, every public boat API operation", () => {
    const covered = new Set([
      ...Object.keys(CATALOG),
      ...Object.keys(EXCLUDED),
    ]);
    const missing = operations
      .map((operation) => operation.id)
      .filter((id) => !covered.has(id));
    expect(missing).toStrictEqual([]);
  });

  it("lists only operations that exist", () => {
    const ids = new Set(operations.map((operation) => operation.id));
    const stale = [...Object.keys(CATALOG), ...Object.keys(EXCLUDED)].filter(
      (id) => !ids.has(id)
    );
    expect(stale).toStrictEqual([]);
  });

  it("gives every tool a unique name", () => {
    const names = Object.values(CATALOG).map((entry) => entry.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("selects one tool per catalog entry when every toolset is on", () => {
    expect(selectApiTools(TOOLSETS)).toHaveLength(Object.keys(CATALOG).length);
  });
});
