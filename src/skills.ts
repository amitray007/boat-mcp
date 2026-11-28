import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fromJsonSchema } from "@modelcontextprotocol/server";
import type { JsonSchemaType, McpServer } from "@modelcontextprotocol/server";
import {
  memorySkillFiles,
  SkillsExtension,
} from "@modelcontextprotocol/server/ext/skills";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";

import { errorResult } from "./capabilities/result.ts";
import { MODES } from "./modes/mode.ts";
import type { Mode } from "./modes/mode.ts";

const SKILLS_ROOT = fileURLToPath(new URL("../skills", import.meta.url));
const OPTIONS = { prefix: "boat", strict: true } as const;

export interface Skill {
  name: string;
  description: string;
  text: string;
}

/** The skills one mode serves: the SEP-2640 catalog, and each SKILL.md for read_boat_skill. */
export interface BoatSkills {
  catalog: SkillCatalog;
  skills: Skill[];
}

export type SkillLibrary = Readonly<Record<Mode, BoatSkills>>;

/**
 * Loads the skills that ship with the package, one set per mode: a skill whose frontmatter has
 * `metadata.modes` (such as `code`) is served only in those modes.
 */
export async function loadBoatSkills(
  root = SKILLS_ROOT
): Promise<SkillLibrary> {
  const all = await loadSkills(root, OPTIONS);
  const skills = await Promise.all(
    all.entries.map(async ({ frontmatter }) => {
      const name = String(frontmatter.name);
      return {
        skill: {
          name,
          description: String(frontmatter.description),
          text: await readFile(path.join(root, name, "SKILL.md"), "utf-8"),
        },
        modes: modesOf(frontmatter.metadata),
      };
    })
  );
  const sets = await Promise.all(
    MODES.map(async (mode) => {
      const served = skills
        .filter(({ modes }) => modes.includes(mode))
        .map(({ skill }) => skill);
      const files = Object.fromEntries(
        served.map((skill) => [`${skill.name}/SKILL.md`, skill.text])
      );
      const catalog = await SkillsExtension.load(
        memorySkillFiles(files),
        OPTIONS
      );
      return [mode, { catalog, skills: served }] as const;
    })
  );
  return Object.fromEntries(sets) as SkillLibrary;
}

function modesOf(metadata: unknown): readonly Mode[] {
  const listed = (metadata as { modes?: unknown } | undefined)?.modes;
  if (typeof listed !== "string") {
    return MODES;
  }
  const names = new Set(listed.split(/[\s,]+/u));
  return MODES.filter((mode) => names.has(mode));
}

const READ_INPUT = fromJsonSchema<{ name: string }>({
  type: "object",
  properties: {
    name: { type: "string", description: "Skill name, such as web-browsing." },
  },
  required: ["name"],
} as JsonSchemaType);

/** Serves the skills as resources and adds read_boat_skill, which works in every client. */
export function registerSkills(
  server: McpServer,
  { catalog, skills }: BoatSkills
): void {
  catalog.attach(server);
  const names = skills.map((skill) => skill.name);
  server.registerTool(
    "read_boat_skill",
    {
      title: "Read a boat skill",
      description: `Read a short guide for a kind of boat task before you start it: which tools to use, in what order, and what goes wrong. Skills: ${names.join(", ")}.`,
      inputSchema: READ_INPUT,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ name }) => {
      const skill = skills.find((candidate) => candidate.name === name);
      return skill
        ? { content: [{ type: "text", text: skill.text }] }
        : errorResult(`No skill named ${name}. Skills: ${names.join(", ")}.`);
    }
  );
}
