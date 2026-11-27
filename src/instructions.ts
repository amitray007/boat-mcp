// What MCP clients read on connect.
export const INSTRUCTIONS = `boat runs full Ubuntu VMs called sandboxes, billed per second while they run.

- Start with create_sandbox, then run_command and the file tools. Paths resolve under /home/user or /tmp.
- run_command waits for the command, up to 600 seconds. For longer work pass detached: true and poll get_command_status.
- stop_sandbox keeps the disk as a snapshot (resume_sandbox brings it back); delete_sandbox removes it. Stop or delete sandboxes you no longer need, because a running sandbox costs money.
- open_desktop returns a browser URL for the sandbox desktop. It must be opened within 10 minutes, and anyone with the full URL can open it.
- host_port gives a public HTTPS URL for a port in the sandbox.
- A 403 means the connected account did not grant that permission.`;
