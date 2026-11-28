import { setTimeout as delay } from "node:timers/promises";

import type { CallToolResult } from "@modelcontextprotocol/server";

import type { ApiResult, BoatApi } from "../boat-api.ts";
import { operation } from "./api.ts";
import { MANAGED_LABEL } from "./guards.ts";
import { errorResult, jsonResult, toToolResult } from "./result.ts";
import type { Capability, RunContext } from "./types.ts";
import { readWebPage } from "./web.ts";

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
    readWebPage(),
  ];
}

function runInFreshSandbox(): Capability {
  return {
    name: "run_in_fresh_sandbox",
    title: "Run in a fresh sandbox",
    description:
      "Create a sandbox, write the given files, run one shell command, and delete the sandbox, like `boat run`. Returns the command's exit code, output, and machine time and cost. Pass keep: true to keep the sandbox for more work.",
    toolset: "workflows",
    returns:
      "{ exitCode: number | null; stdout: string; stderr: string; cost?: { seconds: number; dollars: number } /* estimated from run time */; sandboxId?: string /* only with keep: true */ }",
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
      const started = Date.now();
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
      const result = await runCommandIn(api, id, input, progress, started);
      return input.keep
        ? result
        : withDeletion(
            result,
            await api.call(operation("deleteSandbox"), { sandboxId: id }),
            id
          );
    },
  };
}

async function runCommandIn(
  api: BoatApi,
  id: string,
  input: Record<string, unknown>,
  progress: RunContext["progress"],
  /** When the run began, for the cost estimate. */
  started: number
): Promise<CallToolResult> {
  const files = (input.files ?? []) as { path: string; content: string }[];
  const writes = await Promise.all(
    // Only path and content: a stray sandboxId in a file entry must not redirect the write.
    files.map(({ path, content }) =>
      api.call(operation("writeFile"), { sandboxId: id, path, content })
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
  const usage = await api.call(operation("usage"), { sandboxId: id });
  return jsonResult({
    sandboxId: input.keep ? id : undefined,
    exitCode,
    stdout,
    stderr,
    cost: costOf(usage, (Date.now() - started) / 1000),
  });
}

function waitForCommand(): Capability {
  return {
    name: "wait_for_command",
    title: "Wait for a command",
    description:
      "Wait for a command started with run_command and detached: true. Sends progress while it runs and returns its status once it exits or the wait ends. Read its output with get_command_logs or the files it wrote.",
    toolset: "workflows",
    returns: `${operation("commandStatus").returns.slice(0, -2)}; finished: boolean }`,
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
    returns: `${operation("promptRunStatus").returns.slice(0, -2)}; finished: boolean }`,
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
    returns:
      '{ dryRun: true; sandboxes: { id: string; name: string; state: string }[] } | { action: "stop" | "delete"; outcomes: { id: string; ok: boolean }[] }',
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
      const [owner, listed] = await Promise.all([
        currentUserId(api),
        listManaged(api),
      ]);
      if (!owner.ok) {
        return toToolResult(owner.result);
      }
      if (!listed.ok) {
        return toToolResult(listed.result);
      }
      // In an organization the label is shared, so act only on sandboxes this user created.
      const mine = listed.sandboxes.filter(
        (sandbox) => sandbox.createdById === owner.id
      );
      if (input.dryRun !== false) {
        return jsonResult({
          dryRun: true,
          sandboxes: mine.map(({ id, name, state }) => ({ id, name, state })),
        });
      }
      const action = input.action === "delete" ? "deleteSandbox" : "stop";
      const results = await Promise.all(
        mine.map(({ id }) => api.call(operation(action), { sandboxId: id }))
      );
      const outcomes = mine.map(({ id }, index) => ({
        id,
        ok: results[index]?.ok === true,
      }));
      return jsonResult({ action: input.action ?? "stop", outcomes });
    },
  };
}

interface ManagedSandbox {
  id: string;
  name?: string;
  state?: string;
  createdById?: string;
}

type Listing =
  | { ok: true; sandboxes: ManagedSandbox[] }
  | { ok: false; result: ApiResult };

/** Every sandbox with the managed label, following the list's pages. */
async function listManaged(
  api: BoatApi,
  cursor?: string,
  found: ManagedSandbox[] = []
): Promise<Listing> {
  const result = await api.call(operation("sandboxes"), {
    label: `${MANAGED_LABEL.key}=${MANAGED_LABEL.value}`,
    limit: 100,
    ...(cursor ? { cursor } : {}),
  });
  if (!result.ok || result.body.kind !== "json") {
    return { ok: false, result };
  }
  const page = result.body.value as {
    sandboxes?: ManagedSandbox[];
    pageInfo?: { hasMore?: boolean; nextCursor?: string };
  };
  const sandboxes = [...found, ...(page.sandboxes ?? [])];
  return page.pageInfo?.hasMore && page.pageInfo.nextCursor
    ? listManaged(api, page.pageInfo.nextCursor, sandboxes)
    : { ok: true, sandboxes };
}

async function currentUserId(
  api: BoatApi
): Promise<{ ok: true; id: string } | { ok: false; result: ApiResult }> {
  const result = await api.call(operation("me"), {});
  const id =
    result.ok && result.body.kind === "json"
      ? (result.body.value as { user?: { id?: string } }).user?.id
      : undefined;
  return id ? { ok: true, id } : { ok: false, result };
}

/** Machine time and cost so far, from the sandbox usage response. */
/**
 * The run's cost, estimated the way `boat run` reports it: run time at the sandbox's rate. The
 * usage endpoint's own totals lag by minutes, so only its rate fields are used.
 */
function costOf(
  usage: ApiResult,
  seconds: number
): { seconds: number; dollars: number } | undefined {
  if (!usage.ok || usage.body.kind !== "json") {
    return undefined;
  }
  const { billingMultiplier, secondsPerDollar } = usage.body.value as Record<
    string,
    unknown
  >;
  if (
    typeof billingMultiplier !== "number" ||
    typeof secondsPerDollar !== "number" ||
    secondsPerDollar <= 0
  ) {
    return undefined;
  }
  return {
    seconds: Math.round(seconds),
    dollars: Number(
      ((seconds * billingMultiplier) / secondsPerDollar).toFixed(6)
    ),
  };
}

/** Adds a warning to a fresh-sandbox result when its sandbox could not be deleted. */
function withDeletion(
  result: CallToolResult,
  deleted: ApiResult,
  id: string
): CallToolResult {
  if (deleted.ok) {
    return result;
  }
  const reason = deleted.error.message;
  return {
    ...result,
    content: [
      ...result.content,
      {
        type: "text",
        text: `Warning: sandbox ${id} could not be deleted (${reason}). Delete it with delete_sandbox.`,
      },
    ],
  };
}

function showDesktop(): Capability {
  return {
    name: "show_desktop",
    title: "Show the sandbox desktop",
    description:
      "Show the sandbox's live desktop. Hosts that support MCP Apps render it inline; others get the URL. The URL must be opened within 10 minutes, and anyone with it can view the desktop.",
    toolset: "workflows",
    returns: "{ desktopUrl: string; sandboxId: string }",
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
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  desktopUrl,
                  sandboxId: input.sandboxId,
                }),
              },
            ],
            structuredContent: { desktopUrl, sandboxId: input.sandboxId },
          };
        }
        return attempt >= DESKTOP_ATTEMPTS
          ? errorResult(
              `The desktop did not start in ${(DESKTOP_ATTEMPTS * POLL_INTERVAL_MS) / 1000} seconds. Try show_desktop again.`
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

/** Waits, or returns early when the request is cancelled. */
async function sleep(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch {
    // Cancelled: the caller checks the signal.
  }
}
