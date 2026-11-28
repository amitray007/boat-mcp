import { randomUUID } from "node:crypto";

import type { CallToolResult } from "@modelcontextprotocol/server";

import type { ApiResult, BoatApi } from "../boat-api.ts";
import { operation } from "./api.ts";
import { MANAGED_LABEL } from "./guards.ts";
import { MAX_WAIT_SECONDS, poll } from "./polling.ts";
import {
  errorResult,
  jsonResult,
  sandboxIdOf,
  toToolResult,
} from "./result.ts";
import type { Capability, RunContext } from "./types.ts";

const DEFAULT_FOLDER = "/home/user/task";
const DEFAULT_WAIT_SECONDS = 240;
const MAX_OUTPUT_CHARS = 100_000;
const MAX_CHANGED = 200;
const PROVIDERS = [
  "claude-code",
  "codex",
  "pi",
  "opencode",
  "prime-agent",
  "kimi-code",
  "mistral",
];

interface Job {
  sandboxId: string;
  promptId: string;
  folder: string;
  outputs: string[];
}

/**
 * Hands a task to one of boat's coding agents and brings back what it did: its reply, the files
 * it changed, and the outputs asked for. One call covers the whole job, like a delegated
 * ticket. A long job returns its promptId so the next call keeps waiting.
 */
export function delegateTask(): Capability {
  return {
    name: "delegate_task",
    title: "Delegate a task to a coding agent",
    description: `Give a coding agent (Claude Code, Codex, and others) a task in a sandbox and wait for it to finish. Creates a small sandbox unless you pass sandboxId, writes the given files into the task folder, and returns the agent's reply, the files it changed, and the contents of the outputs you name. If the agent is still working when the wait ends, call again with the returned sandboxId and promptId to keep waiting. The sandbox stays so you can follow up; stop or delete it when done. The agent's key or subscription must be connected on boat's Agents page.`,
    toolset: "workflows",
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description:
            "What the agent should do. Required unless you pass promptId.",
        },
        provider: {
          type: "string",
          enum: PROVIDERS,
          description: "Which agent. Default: claude-code.",
        },
        model: {
          type: "string",
          description:
            "Model id for the agent. Default: the one set on boat's Agents page.",
        },
        sandboxId: {
          type: "string",
          description: "Run in this sandbox instead of creating one.",
        },
        type: {
          type: "string",
          enum: ["small", "default", "large", "xlarge"],
          description: "Machine size for a new sandbox. Default: small.",
        },
        files: {
          type: "array",
          description:
            "Files to write into the task folder first, with paths relative to it.",
          items: {
            type: "object",
            properties: {
              path: { type: "string" },
              content: { type: "string" },
            },
            required: ["path", "content"],
          },
        },
        folder: {
          type: "string",
          description: `Task folder in the sandbox. Default: ${DEFAULT_FOLDER}.`,
        },
        outputs: {
          type: "array",
          items: { type: "string" },
          description:
            "Files to return when the agent finishes, relative to the task folder.",
        },
        promptId: {
          type: "string",
          description:
            "Keep waiting for an earlier delegate_task (pass its sandboxId too).",
        },
        timeoutSeconds: {
          type: "integer",
          minimum: 1,
          maximum: MAX_WAIT_SECONDS,
          description: `How long to wait in this call. Default: ${DEFAULT_WAIT_SECONDS}.`,
        },
      },
    },
    returns:
      "{ sandboxId: string; promptId: string; status: string; done: boolean; reply?: string; changedFiles?: string[]; outputs?: { path: string; content?: string; error?: string }[] }",
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
    run: async (context, input) => {
      const started = input.promptId
        ? resume(input)
        : await start(context, input);
      if ("error" in started) {
        return started.error;
      }
      const wait = Math.min(
        Number(input.timeoutSeconds ?? DEFAULT_WAIT_SECONDS),
        MAX_WAIT_SECONDS
      );
      return waitAndCollect(context, started.job, Date.now() + wait * 1000);
    },
  };
}

function resume(
  input: Record<string, unknown>
): { job: Job } | { error: CallToolResult } {
  if (typeof input.sandboxId !== "string") {
    return {
      error: errorResult(
        "Pass the sandboxId that came back with the promptId."
      ),
    };
  }
  return { job: jobOf(input, input.sandboxId, String(input.promptId)) };
}

async function start(
  context: RunContext,
  input: Record<string, unknown>
): Promise<{ job: Job } | { error: CallToolResult }> {
  if (typeof input.task !== "string" || input.task.trim() === "") {
    return { error: errorResult("Pass the task for the agent.") };
  }
  const { api, progress } = context;
  const given =
    typeof input.sandboxId === "string" ? input.sandboxId : undefined;
  let sandboxId = given;
  if (!sandboxId) {
    await progress("Creating a sandbox");
    const created = await api.call(operation("create"), {
      type: input.type ?? "small",
      labels: { [MANAGED_LABEL.key]: MANAGED_LABEL.value },
    });
    sandboxId = sandboxIdOf(created);
    if (!sandboxId) {
      return { error: toToolResult(created) };
    }
  }
  const created = given ? undefined : sandboxId;
  // A sandbox this call created is deleted when the task cannot start, so a failure costs nothing.
  const fail = async (
    result: ApiResult
  ): Promise<{ error: CallToolResult }> => {
    const error = toToolResult(result);
    if (created) {
      await api.call(operation("deleteSandbox"), { sandboxId: created });
      error.content.push({
        type: "text",
        text: "Deleted the sandbox this call created.",
      });
    }
    return { error };
  };
  const folder = folderOf(input);
  const files = (input.files ?? []) as { path: string; content: string }[];
  // Only path and content from each entry, so a stray field cannot redirect the write.
  const writes = await Promise.all(
    files.map(({ path, content }) =>
      api.call(operation("writeFile"), {
        sandboxId,
        path: `${folder}/${path}`,
        content,
      })
    )
  );
  const marker = `/tmp/boat-mcp-task-${randomUUID()}`;
  const prepared = await api.call(operation("command"), {
    sandboxId,
    command: `mkdir -p ${quote(folder)} && touch ${marker}`,
  });
  const failed = [...writes, prepared].find(
    (result) => !result.ok || exitCodeOf(result) > 0
  );
  if (failed) {
    return fail(failed);
  }
  await progress("Sending the task to the agent");
  const prompted = await api.call(operation("prompt"), {
    sandboxId,
    provider: input.provider ?? "claude-code",
    ...(input.model ? { model: input.model } : {}),
    new: true,
    prompt: `${input.task}\n\nWork in ${folder}. Leave your results there.`,
  });
  const promptId = jsonOf(prompted)?.promptId;
  if (typeof promptId !== "string") {
    return fail(prompted);
  }
  // The marker, renamed after the prompt, lets a later call find the files the agent changed.
  await api.call(operation("command"), {
    sandboxId,
    command: `mv ${marker} ${markerFor(promptId)}`,
  });
  return { job: jobOf(input, sandboxId, promptId) };
}

function waitAndCollect(
  context: RunContext,
  job: Job,
  deadline: number
): Promise<CallToolResult> {
  return poll(context, async () => {
    const status = await context.api.call(operation("promptRunStatus"), {
      sandboxId: job.sandboxId,
      promptId: job.promptId,
    });
    const run = jsonOf(status)?.promptRun as
      | { status?: string; done?: boolean }
      | undefined;
    if (!run) {
      return toToolResult(status);
    }
    if (run.done === true) {
      return jsonResult({
        ...(await collect(context.api, job)),
        status: run.status,
        done: true,
      });
    }
    if (Date.now() >= deadline || context.signal.aborted) {
      return jsonResult({
        sandboxId: job.sandboxId,
        promptId: job.promptId,
        status: run.status,
        done: false,
        next: "The agent is still working. Call delegate_task again with this sandboxId and promptId to keep waiting.",
      });
    }
    return `Agent ${run.status ?? "working"}`;
  });
}

async function collect(
  api: BoatApi,
  job: Job
): Promise<Record<string, unknown>> {
  const [events, changed, outputs] = await Promise.all([
    api.call(operation("events"), {
      sandboxId: job.sandboxId,
      type: "response",
      sort: "desc",
      limit: 100,
    }),
    api.call(operation("command"), {
      sandboxId: job.sandboxId,
      command: `cd ${quote(job.folder)} && find . -type f -newer ${markerFor(job.promptId)} -not -path './.git/*' -not -path '*/node_modules/*' | sed 's|^./||' | sort | head -${MAX_CHANGED}`,
    }),
    Promise.all(job.outputs.map((path) => readOutput(api, job, path))),
  ]);
  const stdout = jsonOf(changed)?.stdout;
  return {
    sandboxId: job.sandboxId,
    promptId: job.promptId,
    reply: replyOf(events, job.promptId),
    changedFiles:
      typeof stdout === "string"
        ? stdout.split("\n").filter(Boolean)
        : undefined,
    outputs: job.outputs.length > 0 ? outputs : undefined,
  };
}

/** The agent's last non-empty response text for this prompt. Events come newest first. */
function replyOf(events: ApiResult, promptId: string): string | undefined {
  const list = (jsonOf(events)?.events ?? []) as {
    taskId?: string | null;
    data?: { content?: unknown; is_streaming?: unknown };
  }[];
  const last = list.find(
    (event) =>
      event.taskId === promptId &&
      typeof event.data?.content === "string" &&
      event.data.content !== "" &&
      event.data.is_streaming !== true
  );
  return last?.data?.content as string | undefined;
}

async function readOutput(
  api: BoatApi,
  job: Job,
  path: string
): Promise<Record<string, unknown>> {
  const read = await api.call(operation("readFile"), {
    sandboxId: job.sandboxId,
    path: `${job.folder}/${path}`,
  });
  if (!read.ok) {
    return { path, error: read.error.message };
  }
  const content = jsonOf(read)?.content;
  if (typeof content !== "string") {
    return { path, error: "Unexpected response from boat." };
  }
  return content.length > MAX_OUTPUT_CHARS
    ? { path, content: content.slice(0, MAX_OUTPUT_CHARS), truncated: true }
    : { path, content };
}

function jobOf(
  input: Record<string, unknown>,
  sandboxId: string,
  promptId: string
): Job {
  return {
    sandboxId,
    promptId,
    folder: folderOf(input),
    outputs: Array.isArray(input.outputs) ? input.outputs.map(String) : [],
  };
}

function folderOf(input: Record<string, unknown>): string {
  return String(input.folder ?? DEFAULT_FOLDER).replace(/\/+$/u, "");
}

function markerFor(promptId: string): string {
  return `/tmp/boat-mcp-task-${promptId.replaceAll(/[^\w-]/gu, "")}`;
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function jsonOf(result: ApiResult): Record<string, unknown> | undefined {
  return result.ok && result.body.kind === "json"
    ? (result.body.value as Record<string, unknown>)
    : undefined;
}

function exitCodeOf(result: ApiResult): number {
  const code = jsonOf(result)?.exitCode;
  return typeof code === "number" ? code : 0;
}
