import type { Mode } from "./server.ts";

const BASICS = `boat runs full Ubuntu VMs called sandboxes, billed per second while they run.

- create_sandbox starts one; run_command and the file tools work in it. Paths resolve under /home/user or /tmp. run_in_fresh_sandbox does create, run, and delete in one call.
- run_command waits up to 600 seconds. For longer work pass detached: true, then wait_for_command. After prompt_agent, use wait_for_agent.
- Every sandbox has a Linux desktop with Chrome. The desktop_* tools (computer toolset) see and use it; show_desktop shows it live.
- stop_sandbox keeps the disk; delete_sandbox removes it. Stop or delete sandboxes you no longer need. cleanup_sandboxes finds the ones this connector created.
- Large machines and multi-sandbox creates need confirm: true after the user agrees to the cost.
- A 403 means the connected account did not grant that permission.`;

const MODE_NOTES: Readonly<Record<Mode, string>> = {
  tools: "",
  search:
    "\n\nThe tools are behind search_tools and call_tool. Search for what you need, then call it by name.",
  code: "\n\nThe tools are behind search_tools and execute_code. Search for what you need, then write one script that calls the tools as tools.<name>(args).",
};

/** What MCP clients read on connect. */
export function instructionsFor(mode: Mode): string {
  return BASICS + MODE_NOTES[mode];
}
