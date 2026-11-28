import type { CallToolResult } from "@modelcontextprotocol/server";

import type { ApiResult, BoatApi } from "../boat-api.ts";
import { operation } from "./api.ts";
import { MANAGED_LABEL } from "./guards.ts";
import { errorResult, jsonResult, toToolResult } from "./result.ts";
import type { Capability, RunContext } from "./types.ts";

export const DESKTOP_UI = "ui://boat-mcp/desktop.html";
const POLL_INTERVAL_MS = 3000;
const MAX_WAIT_SECONDS = 300;
const DESKTOP_ATTEMPTS = 10;

const sandboxId = { type: "string", description: "Sandbox id." };
const waitSeconds = {
  type: "integer",
  minimum: 1,
  maximum: MAX_WAIT_SECONDS,
  description: `How long to wait before returning the current state, at most ${MAX_WAIT_SECONDS} seconds. Call again to keep waiting.`,
};

export function workflowCapabilities(): Capability[] {
  return [
    runInFreshSandbox(),
    waitForCommand(),
    waitForAgent(),
    cleanupSandboxes(),
    showDesktop(),
  ];
}

function runInFreshSandbox(): Capability {
  return {
    name: "run_in_fresh_sandbox",
    title: "Run in a fresh sandbox",
    description:
      "Create a sandbox, write the given files, run one shell command, and delete the sandbox, like `boat run`. Returns the command's exit code and output. Pass keep: true to keep the sandbox for more work.",
    toolset: "workflows",
    inputSchema: {
      type: "object",
      properties: {
        command: {
          type: "string",
          description: "Shell command to run in /home/user.",
        },
        files: {
          type: "array",
          description: "Files to write first, relative to /home/user.",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              content: { type: "string" },
            },
            required: ["path", "content"],
          },
        },
        type: {
          type: "string",
          enum: ["small", "default", "large", "xlarge"],
          description: "Machine size. Default: small.",
        },
        from: {
          type: "string",
          description: "Saved snapshot name or share code to start from.",
        },
        timeoutSeconds: {
          type: "integer",
          minimum: 1,
          maximum: 600,
          description: "Command timeout. Default: 300.",
        },
        keep: {
          type: "boolean",
          description: "Keep the sandbox instead of deleting it.",
        },
      },
      required: ["command"],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    run: async ({ api, progress }, input) => {
      await progress("Creating a sandbox");
      const created = await api.call(operation("create"), {
        type: input.type ?? "small",
        ...(input.from ? { from: input.from } : {}),
        labels: { [MANAGED_LABEL.key]: MANAGED_LABEL.value },
      });
      const id = sandboxIdOf(created);
      if (!id) {
        return toToolResult(created);
      }
      try {
        return await runCommandIn(api, id, input, progress);
      } finally {
        if (!input.keep) {
          await api.call(operation("deleteSandbox"), { sandboxId: id });
        }
      }
    },
  };
}

async function runCommandIn(
  api: BoatApi,
  id: string,
  input: Record<string, unknown>,
  progress: RunContext["progress"]
): Promise<CallToolResult> {
  const files = (input.files ?? []) as { path: string; content: string }[];
  const writes = await Promise.all(
    files.map((file) =>
      api.call(operation("writeFile"), { sandboxId: id, ...file })
    )
  );
  const failedWrite = writes.find((written) => !written.ok);
  if (failedWrite) {
    return toToolResult(failedWrite);
  }
  await progress("Running the command");
  const ran = await api.call(operation("command"), {
    sandboxId: id,
    command: input.command,
    timeoutSeconds: input.timeoutSeconds ?? 300,
  });
  if (!ran.ok || ran.body.kind !== "json") {
    return toToolResult(ran);
  }
  const { exitCode, stdout, stderr } = ran.body.value as Record<
    string,
    unknown
  >;
  return jsonResult({
    sandboxId: input.keep ? id : undefined,
    exitCode,
    stdout,
    stderr,
  });
}

function waitForCommand(): Capability {
  return {
    name: "wait_for_command",
    title: "Wait for a command",
    description:
      "Wait for a command started with run_command and detached: true. Sends progress while it runs and returns its status and the end of its output once it exits or the wait ends.",
    toolset: "workflows",
    inputSchema: {
      type: "object",
      properties: {
        sandboxId,
        processId: { type: "integer" },
        timeoutSeconds: waitSeconds,
      },
      required: ["sandboxId", "processId"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: (context, input) =>
      pollUntil(
        context,
        input,
        "commandStatus",
        (value) => value.status !== "running",
        (value) => `Command ${String(value.status)}`
      ),
  };
}

function waitForAgent(): Capability {
  return {
    name: "wait_for_agent",
    title: "Wait for an agent prompt",
    description:
      "Wait for a prompt sent with prompt_agent to finish. Sends progress while the agent works and returns the prompt's final status, or its current status when the wait ends. Read the agent's messages with list_events.",
    toolset: "workflows",
    inputSchema: {
      type: "object",
      properties: {
        sandboxId,
        promptId: { type: "string" },
        timeoutSeconds: waitSeconds,
      },
      required: ["sandboxId", "promptId"],
    },
    annotations: { readOnlyHint: true, openWorldHint: true },
    run: (context, input) =>
      pollUntil(
        context,
        input,
        "promptRunStatus",
        (value) => promptRun(value).done === true,
        (value) => `Agent ${String(promptRun(value).status)}`
      ),
  };
}

function promptRun(value: Record<string, unknown>): Record<string, unknown> {
  return (value.promptRun ?? value) as Record<string, unknown>;
}

function pollUntil(
  context: RunContext,
  input: Record<string, unknown>,
  operationId: string,
  isDone: (value: Record<string, unknown>) => boolean,
  describe: (value: Record<string, unknown>) => string
): Promise<CallToolResult> {
  const { timeoutSeconds, ...query } = input;
  const deadline =
    Date.now() +
    Math.min(Number(timeoutSeconds ?? 120), MAX_WAIT_SECONDS) * 1000;
  return poll(context, async () => {
    const result = await context.api.call(operation(operationId), query);
    if (!result.ok || result.body.kind !== "json") {
      return toToolResult(result);
    }
    const value = result.body.value as Record<string, unknown>;
    if (isDone(value) || Date.now() >= deadline || context.signal.aborted) {
      return jsonResult({ ...value, finished: isDone(value) });
    }
    return describe(value);
  });
}

/**
 * Calls `step` every few seconds. A step returns a tool result to stop, or a progress message
 * to report before the next try.
 */
async function poll(
  context: RunContext,
  step: (attempt: number) => Promise<CallToolResult | string>,
  attempt = 1
): Promise<CallToolResult> {
  const outcome = await step(attempt);
  if (typeof outcome !== "string") {
    return outcome;
  }
  await context.progress(outcome, attempt);
  await sleep(POLL_INTERVAL_MS, context.signal);
  return poll(context, step, attempt + 1);
}

function cleanupSandboxes(): Capability {
  return {
    name: "cleanup_sandboxes",
    title: "Clean up sandboxes",
    description: `Stop or delete the sandboxes this connector created (label ${MANAGED_LABEL.key}=${MANAGED_LABEL.value}). Lists them first; nothing changes unless dryRun is false.`,
    toolset: "workflows",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["stop", "delete"],
          description: "Default: stop.",
        },
        dryRun: {
          type: "boolean",
          description: "Only list what would change. Default: true.",
        },
      },
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: true,
    },
    run: async ({ api }, input) => {
      const listed = await api.call(operation("sandboxes"), {
        label: `${MANAGED_LABEL.key}=${MANAGED_LABEL.value}`,
      });
      if (!listed.ok || listed.body.kind !== "json") {
        return toToolResult(listed);
      }
      const sandboxes =
        (
          listed.body.value as {
            sandboxes?: { id: string; name?: string; state?: string }[];
          }
        ).sandboxes ?? [];
      if (input.dryRun !== false) {
        return jsonResult({
          dryRun: true,
          sandboxes: sandboxes.map(({ id, name, state }) => ({
            id,
            name,
            state,
          })),
        });
      }
      const action = input.action === "delete" ? "deleteSandbox" : "stop";
      const results = await Promise.all(
        sandboxes.map(({ id }) =>
          api.call(operation(action), { sandboxId: id })
        )
      );
      const outcomes = sandboxes.map(({ id }, index) => ({
        id,
        ok: results[index]?.ok === true,
      }));
      return jsonResult({ action: input.action ?? "stop", outcomes });
    },
  };
}

function showDesktop(): Capability {
  return {
    name: "show_desktop",
    title: "Show the sandbox desktop",
    description:
      "Show the sandbox's live desktop. Hosts that support MCP Apps render it inline; others get the URL. The URL must be opened within 10 minutes, and anyone with it can view the desktop.",
    toolset: "workflows",
    uiResource: DESKTOP_UI,
    inputSchema: {
      type: "object",
      properties: { sandboxId },
      required: ["sandboxId"],
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
    run: (context, input) =>
      poll(context, async (attempt) => {
        const result = await context.api.call(operation("desktop"), input);
        if (!result.ok || result.body.kind !== "json") {
          return toToolResult(result);
        }
        const { desktopUrl } = result.body.value as {
          desktopUrl?: string | null;
        };
        if (desktopUrl) {
          return {
            content: [{ type: "text", text: `Live desktop: ${desktopUrl}` }],
            structuredContent: { desktopUrl, sandboxId: input.sandboxId },
          };
        }
        return attempt >= DESKTOP_ATTEMPTS
          ? errorResult(
              "The desktop did not start in 30 seconds. Try show_desktop again."
            )
          : "The desktop is starting";
      }),
  };
}

function sandboxIdOf(result: ApiResult): string | undefined {
  if (!result.ok || result.body.kind !== "json") {
    return undefined;
  }
  return (result.body.value as { sandbox?: { id?: string } }).sandbox?.id;
}

function sleep(ms: number, signal: AbortSignal): Promise<undefined> {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  const timer = setTimeout(() => resolve(undefined), ms);
  signal.addEventListener("abort", () => {
    clearTimeout(timer);
    resolve(undefined);
  });
  return promise;
}
