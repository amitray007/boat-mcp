import { describe, expect, it } from "vitest";

import { CATALOG, EXCLUDED } from "../src/capabilities/catalog.ts";
import { allCapabilities } from "../src/capabilities/index.ts";
import { operations } from "../src/generated/operations.ts";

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

  it("gives every capability a unique name", () => {
    const names = allCapabilities().map((capability) => capability.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("includes every API tool, the workflows, the browser, and the desktop tools", () => {
    const toolsets = allCapabilities().map((capability) => capability.toolset);
    expect(toolsets.filter((toolset) => toolset === "workflows")).toHaveLength(
      7
    );
    expect(
      toolsets.filter((toolset) => toolset === "computer").length
    ).toBeGreaterThan(25);
    expect(toolsets.filter((toolset) => toolset === "browser")).toHaveLength(
      10
    );
    expect(
      toolsets.filter(
        (toolset) => !["workflows", "computer", "browser"].includes(toolset)
      )
    ).toHaveLength(Object.keys(CATALOG).length);
  });
});
