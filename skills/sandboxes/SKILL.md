---
name: sandboxes
description: Run commands and code on boat sandboxes, move files in and out, run long jobs, serve a port, and keep cost down. Read before the first create_sandbox or run_command of a task.
---

# Sandboxes

A sandbox is a full Ubuntu 24.04 VM with sudo, Python 3, Node 24, Docker, git, and Chrome. Boat bills it per second while it runs. Sizes: `small` (2 vCPU, 4 GB, half rate), `default` (4 vCPU, 8 GB), `large` (8 vCPU, 16 GB, 2x rate), `xlarge`.

## Pick the shortest path

| Task | Call |
| --- | --- |
| One command, then throw the machine away | `run_in_fresh_sandbox({ command, files?, type? })`. It creates, runs, and deletes in one call, and reports the cost. |
| Several steps on one machine | `create_sandbox({ type: "small", name })`, then `run_command`, then `delete_sandbox` or `stop_sandbox` |
| Reuse a machine the user already has | `list_sandboxes()` and pick by name. A stopped sandbox needs `resume_sandbox` first. |

A download-and-analyze job fits one call: `run_in_fresh_sandbox({ command: "curl -sSL https://example.com/data.csv -o data.csv && python3 analyze.py", files: [{ path: "analyze.py", content: "..." }] })`.

`create_sandbox` returns while the machine starts (`status: "provisioning"`). Commands and files work right away. The desktop takes up to a minute longer; `get_sandbox` shows `desktopAvailable: true` when it is ready, and the browser tools wait for it on their own.

A new sandbox stops itself after `ttlSeconds` (default 3600, one hour). Pass a longer `ttlSeconds` when the user needs it longer, such as for a shared link.

Use `small` unless the task needs more. `large`, `xlarge`, and creating several sandboxes need `confirm: true`, which you send only after the user agrees to the cost.

## Commands

- `run_command({ sandboxId, command, cwd?, timeoutSeconds? })` waits up to 600 seconds and returns `stdout`, `stderr`, `exitCode`. Commands run in `/home/user` as `user`; use `sudo` for root.
- Chain related steps in one command (`cd app && npm ci && npm test`) instead of one call per step.
- For work over a few minutes, start it with `detached: true`, which returns a `processId`. Then call `wait_for_command({ sandboxId, processId })`, which waits up to 300 seconds per call and sends progress. Call it again while `finished` is false.
- Do not poll with `sleep` inside `run_command`. `wait_for_command` is cheaper and shows progress.
- Output is cut at a limit. For long output, write it to a file and read the part you need (`tail -50 log.txt`, `grep`).

## Files

- `write_file({ sandboxId, path, content })` and `read_file({ sandboxId, path })` move text. Paths are relative to `/home/user`, or absolute under `/home/user` or `/tmp`.
- `push_folder({ sandboxId, localPath })` copies a folder from the user's computer, like `boat push`. In a git repository it copies only what git tracks or does not ignore.
- `list_files`, `find_in_files`, and `replace_in_files` work without a shell.
- For a file the user should download, `create_download_url` returns a link.

## Serve something

1. Start the server with `run_command({ sandboxId, command: "cd /home/user/site && python3 -m http.server 8080", detached: true })`. A detached command keeps running; do not add `&` or `nohup`.
2. Check it from inside: `run_command({ sandboxId, command: "curl -s -o /dev/null -w '%{http_code}' localhost:8080/" })` should print 200. If the port is taken (`Address already in use`), pick another one.
3. Call `host_port({ sandboxId, port: 8080 })`. It returns a stable HTTPS URL to give the user. The link works while the sandbox runs, so tell the user when the sandbox stops (its `ttlSeconds`), and leave the sandbox running.

The URL carries a `_token` that signs the browser in with a cookie, then redirects; it works in a browser, but `curl` needs `-L -c /tmp/c -b /tmp/c` to follow it. Pass `public: true` for a URL without a token, and ask the user before making a port public.

## Finish cleanly

- `delete_sandbox` removes the machine and its disk. It answers right away with a pending status while boat finishes in the background; that is normal. `stop_sandbox` keeps the disk for 14 days and stops billing; `resume_sandbox` brings it back.
- When the task is done, ask whether to keep the sandbox. Delete it if the user does not need it.
- `cleanup_sandboxes({ dryRun: true })` lists the sandboxes this connector created, so you can stop or delete leftovers.

## Errors

- `403`: the user's sign-in or API key lacks that permission. Tell the user which one; do not retry.
- `409 provider_not_configured` on an agent call: the user must connect an agent on boat's Agents page first.
- A sandbox in `provisioning` state is still starting; wait a few seconds and retry the call.
