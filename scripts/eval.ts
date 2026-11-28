// Measures how well a model does real tasks through the built server, using headless Claude Code
// as the client. Creates one small sandbox for the tasks and deletes it at the end.
// Usage: node --env-file=.env scripts/eval.ts [--cli dist/cli.js] [--mode code] [--model sonnet]
//          [--repeat 1] [--only name,name] [--out results.json]
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { startClient } from "./lib/stdio-client.ts";

const { values: options } = parseArgs({
  options: {
    cli: { type: "string", default: "dist/cli.js" },
    mode: { type: "string", default: "code" },
    model: { type: "string", default: "sonnet" },
    repeat: { type: "string", default: "1" },
    only: { type: "string" },
    out: { type: "string" },
    parallel: { type: "string", default: "3" },
  },
});

const key = process.env.BOAT_API_KEY;
if (!key) {
  throw new Error("Set BOAT_API_KEY.");
}

interface Facts {
  sandboxId: string;
  sandboxName: string;
  cores: string;
  python: string;
}

interface Task {
  name: string;
  prompt: (facts: Facts) => string;
  passes: (answer: string, facts: Facts) => boolean;
}

/** The tools each mode exposes, for --allowedTools. */
const ALLOWED: Readonly<Record<string, string>> = {
  code: "mcp__boat__search_boat_tools,mcp__boat__run_boat_code",
  search: "mcp__boat__search_boat_tools,mcp__boat__call_boat_tool",
  tools: "mcp__boat__*",
};

const TASKS: Task[] = [
  {
    name: "fresh-run",
    prompt: () =>
      "Use a fresh boat sandbox to compute 2**100 with Python. Reply with the number only.",
    passes: (answer) => answer.includes("1267650600228229401496703205376"),
  },
  {
    name: "files",
    prompt: ({ sandboxId }) =>
      `In boat sandbox ${sandboxId}, write a file /home/user/eval/notes.txt containing exactly "boat eval" (no newline). Then ask boat for the file's size and reply with the size in bytes only.`,
    passes: (answer) => /\b9\b/u.test(answer),
  },
  {
    name: "system-info",
    prompt: ({ sandboxId }) =>
      `How many CPU cores does boat sandbox ${sandboxId} have, and which Python 3 version is installed? Reply as "cores=<n> python=<version>".`,
    passes: (answer, { cores, python }) =>
      answer.includes(`cores=${cores}`) && answer.includes(python),
  },
  {
    name: "screen-size",
    prompt: ({ sandboxId }) =>
      `What is the screen resolution of the desktop on boat sandbox ${sandboxId}? Reply as WIDTHxHEIGHT.`,
    passes: (answer) => /1920\s*[x×]\s*1080/u.test(answer),
  },
  {
    name: "browser",
    prompt: ({ sandboxId }) =>
      `On the desktop of boat sandbox ${sandboxId}, open https://example.com in the browser and reply with the main heading of the page only.`,
    passes: (answer) => /example domain/iu.test(answer),
  },
  {
    name: "background-job",
    prompt: ({ sandboxId }) =>
      `In boat sandbox ${sandboxId}, start "sleep 20; echo finished-${"$"}((6*7)) > /tmp/eval-flag" in the background, wait until it has finished, then reply with the contents of /tmp/eval-flag only.`,
    passes: (answer) => answer.includes("finished-42"),
  },
  {
    name: "list-sandboxes",
    prompt: () =>
      "List the names of my boat sandboxes. Reply with the names only, one per line.",
    passes: (answer, { sandboxName }) => answer.includes(sandboxName),
  },
];

interface Run {
  task: string;
  passed: boolean;
  answer: string;
  turns: number;
  toolCalls: Record<string, number>;
  toolResultBytes: number;
  /** Each tool call's input and result size, to see where a run spent its turns. */
  trace: { tool: string; input: string; resultBytes: number }[];
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
}

const tasks = options.only
  ? TASKS.filter((task) => options.only?.split(",").includes(task.name))
  : TASKS;
const cli = path.resolve(options.cli);
const setup = await startClient(cli, {
  BOAT_API_KEY: key,
  BOAT_MCP_MODE: "tools",
});
const workdir = await mkdtemp(path.join(tmpdir(), "boat-mcp-eval-"));
let sandboxId: string | undefined;
try {
  const facts = await prepare();
  ({ sandboxId } = facts);
  await writeFile(
    path.join(workdir, "mcp.json"),
    JSON.stringify({
      mcpServers: {
        boat: {
          command: process.execPath,
          args: [cli],
          env: { BOAT_API_KEY: key, BOAT_MCP_MODE: options.mode },
        },
      },
    }),
    { mode: 0o600 }
  );
  const jobs = Array.from(
    { length: Number(options.repeat) },
    () => tasks
  ).flat();
  const runs = await inBatches(jobs, Number(options.parallel), (task) =>
    runTask(task, facts)
  );
  report(runs);
  if (options.out) {
    await writeFile(options.out, `${JSON.stringify(runs, null, 2)}\n`);
  }
} finally {
  if (sandboxId) {
    await setup.callTool("delete_sandbox", { sandboxId });
  }
  setup.close();
  await rm(workdir, { recursive: true, force: true });
}

async function prepare(): Promise<Facts> {
  const sandboxName = `boat-mcp-eval-${Date.now().toString(36)}`;
  const created = parse(
    await setup.callTool("create_sandbox", { type: "small", name: sandboxName })
  ) as { sandbox: { id: string } };
  const { id } = created.sandbox;
  const ran = parse(
    await setup.callTool("run_command", {
      sandboxId: id,
      command:
        "nproc; python3 -c 'import platform; print(platform.python_version())'",
    })
  ) as { stdout: string };
  const [cores = "", python = ""] = ran.stdout.trim().split("\n");
  return { sandboxId: id, sandboxName, cores, python };
}

async function runTask(task: Task, facts: Facts): Promise<Run> {
  const started = Date.now();
  const { result, ...calls } = traceOf(await claude(task.prompt(facts)));
  const usage = (result.usage ?? {}) as Record<string, number>;
  const answer = typeof result.result === "string" ? result.result : "";
  return {
    task: task.name,
    passed: task.passes(answer, facts),
    answer: answer.slice(0, 200),
    turns: Number(result.num_turns ?? 0),
    ...calls,
    inputTokens:
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
    costUsd: Number(result.total_cost_usd ?? 0),
    durationMs: Date.now() - started,
  };
}

interface Block {
  type?: string;
  name?: string;
  input?: unknown;
  content?: unknown;
}

/** Tool calls, result sizes, and the final result event from a stream-json transcript. */
function traceOf(events: Record<string, unknown>[]) {
  const toolCalls: Record<string, number> = {};
  const trace: Run["trace"] = [];
  let toolResultBytes = 0;
  let result: Record<string, unknown> = {};
  for (const event of events) {
    if (event.type === "result") {
      result = event;
    }
    const content = (event.message as { content?: unknown } | undefined)
      ?.content;
    for (const item of (Array.isArray(content) ? content : []) as Block[]) {
      if (event.type === "assistant" && item.type === "tool_use" && item.name) {
        const name = item.name.replace(/^mcp__boat__/u, "");
        toolCalls[name] = (toolCalls[name] ?? 0) + 1;
        trace.push({
          tool: name,
          input: JSON.stringify(item.input).slice(0, 600),
          resultBytes: 0,
        });
      } else if (event.type === "user" && item.type === "tool_result") {
        const bytes = JSON.stringify(item.content ?? "").length;
        toolResultBytes += bytes;
        const last = trace.at(-1);
        if (last) {
          last.resultBytes = bytes;
        }
      }
    }
  }
  return { toolCalls, toolResultBytes, trace, result };
}

/** Runs headless Claude Code with only the boat server's tools. */
function claude(prompt: string): Promise<Record<string, unknown>[]> {
  const allowed = ALLOWED[String(options.mode)] ?? "mcp__boat__*";
  const child = spawn(
    "claude",
    [
      "-p",
      prompt,
      "--model",
      String(options.model),
      "--tools",
      "",
      "--strict-mcp-config",
      "--mcp-config",
      path.join(workdir, "mcp.json"),
      "--allowedTools",
      allowed,
      "--setting-sources",
      "",
      "--output-format",
      "stream-json",
      "--verbose",
      "--max-turns",
      "20",
    ],
    { cwd: workdir, stdio: ["ignore", "pipe", "pipe"] }
  );
  const { promise, resolve: done } =
    Promise.withResolvers<Record<string, unknown>[]>();
  let output = "";
  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (chunk: string) => {
    output += chunk;
  });
  child.on("close", () => {
    done(
      output
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>)
    );
  });
  return promise;
}

async function inBatches<T, R>(
  items: T[],
  size: number,
  work: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const item = items[next] as T;
      next += 1;
      // oxlint-disable-next-line no-await-in-loop -- a worker runs its items one at a time
      results.push(await work(item));
    }
  };
  await Promise.all(Array.from({ length: size }, worker));
  return results;
}

function report(runs: Run[]): void {
  const sum = (pick: (run: Run) => number) =>
    runs.reduce((total, run) => total + pick(run), 0);
  console.table(
    runs.map((run) => ({
      task: run.task,
      passed: run.passed,
      turns: run.turns,
      calls: Object.entries(run.toolCalls)
        .map(([name, count]) => `${name}×${count}`)
        .join(" "),
      resultKB: Math.round(run.toolResultBytes / 1024),
      inputKTok: Math.round(run.inputTokens / 1000),
      costUsd: run.costUsd.toFixed(3),
      seconds: Math.round(run.durationMs / 1000),
    }))
  );
  console.log(
    `passed ${runs.filter((run) => run.passed).length}/${runs.length}, turns ${sum((run) => run.turns)}, tool result ${Math.round(sum((run) => run.toolResultBytes) / 1024)} KB, input ${Math.round(sum((run) => run.inputTokens) / 1000)}k tokens, cost $${sum((run) => run.costUsd).toFixed(2)}`
  );
}

function parse(result: {
  content: { type: string; text?: string }[];
}): unknown {
  const text = result.content.find((block) => block.type === "text")?.text;
  return JSON.parse(text ?? "null");
}
