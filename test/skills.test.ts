import { describe, expect, it } from "vitest";

import { allCapabilities } from "../src/capabilities/index.ts";
import { localCapabilities } from "../src/capabilities/local.ts";
import { instructionsFor } from "../src/instructions.ts";
import { MODES } from "../src/modes/mode.ts";
import { loadBoatSkills } from "../src/skills.ts";

const library = await loadBoatSkills([
  ...allCapabilities(),
  ...localCapabilities("/tmp"),
]);
const boat = library.code;
const TOOLS = new Set([
  ...[...allCapabilities(), ...localCapabilities("/tmp")].map(
    (capability) => capability.name
  ),
  "read_boat_skill",
  "search_boat_tools",
  "run_boat_code",
  "call_boat_tool",
]);

/** Tool-like names in skills: calls such as `run_command(` and names in backticks. */
const TOOL_NAME = /(?:`|tools\.)(?<name>[a-z]+(?:_[a-z]+)+)(?=[`(])/gu;
const ARGUMENTS = new Set([
  "window_id",
  "element_index",
  "snapshot_id",
  "from_zoom",
  "provider_not_configured",
]);

function skillNames(mode: "tools" | "code"): string[] {
  return library[mode].skills.map((skill) => skill.name);
}

describe(loadBoatSkills, () => {
  it("serves every packaged skill under skill://boat/", () => {
    expect(boat.catalog.entries.map((entry) => entry.uri)).toStrictEqual(
      boat.skills.map((skill) => `skill://boat/${skill.name}/SKILL.md`)
    );
    expect(boat.skills.length).toBeGreaterThanOrEqual(5);
  });

  it("serves the scripts skill only in code mode", () => {
    expect([skillNames("code"), skillNames("tools")]).toStrictEqual([
      expect.arrayContaining(["scripts"]),
      expect.not.arrayContaining(["scripts"]),
    ]);
  });

  it("names only tools that exist", () => {
    const named = boat.skills.flatMap((skill) =>
      [...skill.text.matchAll(TOOL_NAME)].map(
        (match) => match.groups?.name ?? ""
      )
    );
    expect(
      named.filter((name) => !TOOLS.has(name) && !ARGUMENTS.has(name))
    ).toStrictEqual([]);
  });
});

describe(instructionsFor, () => {
  it("fits in 2,000 characters and lists every skill in every mode", () => {
    for (const mode of MODES) {
      const { skills } = library[mode];
      const text = instructionsFor(mode, allCapabilities(), skills);
      expect(text.length).toBeLessThan(2000);
      for (const skill of skills) {
        expect(text).toContain(`- ${skill.name}:`);
      }
    }
  });
});
