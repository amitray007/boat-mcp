---
name: coding-agents
description: Hand a coding task to an agent (Claude Code, Codex, and others) that runs inside a boat sandbox, follow it, and collect its work. Read before delegate_task or prompt_agent.
---

# Coding agents

A boat sandbox can run a coding agent: Claude Code, Codex, pi, OpenCode, Prime Agent, Kimi Code, or Mistral Vibe. The agent works on its own machine and returns a reply and the files it changed.

## Prerequisite

The user must connect the agent on boat's Agents page (their own subscription or API key). Until then, agent calls fail with `409 provider_not_configured`. Tell the user to open boat's Agents page and connect one; there is nothing to retry before that.

## One task: `delegate_task`

```
delegate_task({
  task: "Add a --json flag to cli.py and a test for it. Run the tests.",
  provider: "claude-code",          // default
  files: [{ path: "cli.py", content: "..." }],
  outputs: ["cli.py", "test_cli.py"]
})
```

- It creates a small sandbox unless you pass `sandboxId`, writes `files` into the task folder (`/home/user/task`), runs the agent there, and returns `reply`, `changedFiles`, and the contents of `outputs`.
- To give the agent a whole project, create a sandbox, `push_folder` the project into it, and pass that `sandboxId` and `folder`.
- If the agent is still working when the call's wait ends, the result has `done: false` and a `next` hint. Call `delegate_task({ promptId, sandboxId })` to keep waiting. Do not start the task again.
- Write the task like an issue: the goal, the files, how to check the work (a test command), and what to return.

## Finer control

- `prompt_agent` sends one prompt and returns a `promptId`. `wait_for_agent` waits for it. `steer_agent` adds a message to a running turn; `interrupt_agent` stops it.
- `list_events` and `list_conversations` show what the agent said and did.

## After the work

Read the changed files you need with `read_file`, or ask the agent to write a patch file (`git diff > /home/user/task/changes.patch`) and name it in `outputs`. Delete the sandbox when the user does not need it.
