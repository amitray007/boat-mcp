import type { Capability } from "./capabilities/types.ts";
import type { Mode } from "./modes/mode.ts";
import { typeText } from "./modes/signature.ts";

const BASICS = `boat runs full Ubuntu VMs called sandboxes, billed per second while they run.

- create_sandbox starts one; run_command and the file tools work in it. Paths resolve under /home/user or /tmp. run_in_fresh_sandbox does create, run, and delete in one call.
- run_command waits up to 600 seconds. For longer work pass detached: true, then wait_for_command. delegate_task hands a task to a coding agent and returns its reply and changed files; for finer control use prompt_agent and wait_for_agent.
- Every sandbox has a Linux desktop with Chrome. read_web_page returns a page's text and links. The desktop_* tools (computer toolset) take screenshots, click, and type on the desktop; pass the same short session label on each desktop_* call in a task so element references carry over. show_desktop shows the desktop live.
- stop_sandbox keeps the disk; delete_sandbox removes it. Stop or delete sandboxes you no longer need. cleanup_sandboxes finds the ones this connector created.
- Large machines and multi-sandbox creates need confirm: true after the user agrees to the cost.
- A 403 means the connected account did not grant that permission.`;

const MODE_NOTES: Readonly<Record<Exclude<Mode, "tools">, string>> = {
  search:
    "The tools are behind search_boat_tools and call_boat_tool. Call a common tool below directly; search for anything else.",
  code: "The tools are behind search_boat_tools and run_boat_code. Write one script that calls the tools as `await tools.<name>(args)`. The common tools below need no search; use search_boat_tools for the rest and for full argument details.",
};

/** Tools most tasks need, listed in the instructions so a model can skip the first search. */
const COMMON = [
  "run_in_fresh_sandbox",
  "list_sandboxes",
  "create_sandbox",
  "delete_sandbox",
  "run_command",
  "wait_for_command",
  "read_file",
  "write_file",
  "list_files",
  "delegate_task",
  "prompt_agent",
  "wait_for_agent",
  "read_web_page",
  "desktop_get_desktop_state",
  "desktop_launch_app",
  "desktop_click",
  "desktop_type_text",
];

const SHORT_TYPE = { depth: 2, maxProperties: 6, describe: false, maxEnum: 4 };
const MAX_RETURNS = 200;
const DESKTOP_NOTE =
  "desktop_* tools return the desktop driver's JSON; screenshots come back as images, which a script sees as { image: n }.";

/** What MCP clients read on connect. Search and code modes also list the common tools' types. */
export function instructionsFor(
  mode: Mode,
  capabilities: readonly Capability[]
): string {
  if (mode === "tools") {
    return BASICS;
  }
  const byName = new Map(
    capabilities.map((capability) => [capability.name, capability])
  );
  const common = COMMON.flatMap((name) => {
    const capability = byName.get(name);
    return capability ? [`- ${signatureLine(capability)}`] : [];
  });
  return [
    BASICS,
    MODE_NOTES[mode],
    `Common tools:\n${common.join("\n")}`,
    DESKTOP_NOTE,
  ].join("\n\n");
}

function signatureLine(capability: Capability): string {
  const input = typeText(capability.inputSchema, SHORT_TYPE);
  // Desktop results all share one shape, described once in DESKTOP_NOTE.
  const returns =
    capability.toolset === "computer" ? "" : shorten(capability.returns ?? "");
  return returns
    ? `${capability.name}(${input}) => ${returns}`
    : `${capability.name}(${input})`;
}

/** Cuts a long type at a property boundary. */
function shorten(type: string): string {
  if (type.length <= MAX_RETURNS) {
    return type;
  }
  const cut = type.lastIndexOf("; ", MAX_RETURNS);
  return `${type.slice(0, cut > 0 ? cut : MAX_RETURNS)}; ... }`;
}
