import type { Capability } from "./capabilities/types.ts";
import type { Mode } from "./modes/mode.ts";
import type { Skill } from "./skills.ts";

const BASICS = `boat runs Ubuntu VMs called sandboxes, each with a desktop and Chrome, billed per second while they run. Sandbox ids look like bx_ab12cd34; tools also take a sandbox's exact name.`;

const SKILLS_NOTE =
  "Before a task, read the skill that fits it with read_boat_skill({ name }). Skills are short and save many calls:";

const RULES = `- Large machines and creating several sandboxes need confirm: true, sent only after the user agrees to the cost.
- Stop or delete sandboxes you no longer need; cleanup_sandboxes finds the ones this connector created.
- A 403 means the user's account did not grant that permission.`;

const MODE_NOTES: Readonly<Record<Mode, string>> = {
  tools: "",
  search:
    "The tools are behind search_boat_tools and call_boat_tool. The skills name the tools and their main arguments; search for anything else.",
  code: "The tools are behind search_boat_tools and run_boat_code. Write one script that calls them as `await tools.<name>(args)`; the scripts skill has patterns for loops, waits, and long jobs. The skills name the tools and their main arguments; search for anything else.",
};

const COMMON_LABEL: Readonly<Record<Mode, string>> = {
  tools: "Common tools:",
  search: "Common tools, run through call_boat_tool:",
  code: "Common tools, called inside run_boat_code:",
};

/** Tools most tasks start with, named so a model knows they exist before it reads a skill. */
const COMMON = [
  "run_in_fresh_sandbox",
  "create_sandbox",
  "run_command",
  "wait_for_command",
  "read_file",
  "write_file",
  "push_folder",
  "read_web_page",
  "browser_open",
  "show_desktop",
  "delegate_task",
];

/**
 * What MCP clients read on connect. Some clients cut instructions at about 2,000 characters, so
 * this stays short; the skills carry the detail.
 */
export function instructionsFor(
  mode: Mode,
  capabilities: readonly Capability[],
  skills: readonly Skill[]
): string {
  const offered = new Set(capabilities.map((capability) => capability.name));
  const common = COMMON.filter((name) => offered.has(name));
  return [
    BASICS,
    skills.length > 0 ? skillIndex(skills) : "",
    MODE_NOTES[mode],
    common.length > 0 ? `${COMMON_LABEL[mode]} ${common.join(", ")}.` : "",
    RULES,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function skillIndex(skills: readonly Skill[]): string {
  const lines = skills.map(
    (skill) => `- ${skill.name}: ${firstSentence(skill.description)}`
  );
  return `${SKILLS_NOTE}\n${lines.join("\n")}`;
}

function firstSentence(text: string): string {
  return text.split(/(?<=\.)\s/u)[0] ?? text;
}
