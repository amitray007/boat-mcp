// Measures how well coding agents do real boat tasks through the built server. Each session
// (agent x mode x repeat) gets its own small sandbox with a test site and sample projects, runs
// the tasks, checks the sandbox's real state, counts the sandboxes each task left behind, and
// deletes everything at the end.
// Usage: node --env-file=.env scripts/eval.ts [--agents claude-sonnet,codex-sol] [--modes code]
//          [--repeat 1] [--only name,name] [--suite tasks|vague|explore] [--parallel 4] [--sessions 3]
//          [--pairs claude-haiku:code,codex-sol:search] (instead of --agents x --modes)
//          [--cli dist/cli.js] [--out .eval/name.json]
import { randomUUID } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

import { AGENTS, runAgent } from "./eval/agents.ts";
import type { AgentConfig, ToolCall } from "./eval/agents.ts";
import { CALC, CALC_TESTS } from "./eval/fixtures.ts";
import {
  EXPLORATIONS,
  REPORT_REQUEST,
  SITE_PORT,
  TASKS,
} from "./eval/tasks.ts";
import type { Boat, Facts, Task } from "./eval/tasks.ts";
import { VAGUE_TASKS } from "./eval/vague.ts";
import { startClient } from "./lib/stdio-client.ts";
import type { StdioClient, ToolResult } from "./lib/stdio-client.ts";

const { values: options } = parseArgs({
  options: {
    cli: { type: "string", default: "dist/cli.js" },
    agents: { type: "string", default: "claude-sonnet" },
    modes: { type: "string", default: "code" },
    pairs: { type: "string" },
    repeat: { type: "string", default: "1" },
    only: { type: "string" },
    suite: { type: "string", default: "tasks" },
    parallel: { type: "string", default: "4" },
    sessions: { type: "string", default: "3" },
    timeout: { type: "string", default: "900" },
    out: { type: "string" },
    compare: { type: "string" },
  },
});

const key = process.env.BOAT_API_KEY;
if (!key) {
  throw new Error("Set BOAT_API_KEY.");
}
const entry = await snapshotBuild(path.resolve(options.cli));
const SITE_DIR = path.join(import.meta.dirname, "eval", "site");

interface Run {
  session: string;
  agent: string;
  mode: string;
  task: string;
  passed: boolean;
  reason?: string;
  answer: string;
  turns: number;
  overBudget: boolean;
  calls: number;
  toolErrors: number;
  images: number;
  skillReads: number;
  searches: number;
  toolResultBytes: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  seconds: number;
  timedOut: boolean;
  /** Sandboxes the task created and did not delete or keep on purpose. */
  leftovers: number;
  trace: ToolCall[];
}

interface Session {
  id: string;
  agent: AgentConfig;
  mode: string;
}

function knownAgent(name: string): AgentConfig {
  const agent = AGENTS[name];
  if (!agent) {
    throw new Error(
      `Unknown agent ${name}. Known: ${Object.keys(AGENTS).join(", ")}`
    );
  }
  return agent;
}
const agents = options.agents.split(",").map(knownAgent);
const pairs: [AgentConfig, string][] = options.pairs
  ? options.pairs.split(",").map((pair) => {
      const [name = "", mode = "code"] = pair.split(":");
      return [knownAgent(name), mode];
    })
  : agents.flatMap((agent) =>
      options.modes
        .split(",")
        .map((mode): [AgentConfig, string] => [agent, mode])
    );
const sessions: Session[] = pairs.flatMap(([agent, mode]) =>
  Array.from({ length: Number(options.repeat) }, () => ({
    id: randomUUID().slice(0, 8),
    agent,
    mode,
  }))
);
const explore = options.suite === "explore";
const tasks = (options.suite === "vague" ? VAGUE_TASKS : TASKS).filter(
  (task) => !options.only || options.only.split(",").includes(task.name)
);

const sessionRuns = await inBatches(
  sessions,
  Number(options.sessions),
  (session) =>
    runSession(session).catch((error: unknown) => {
      // A session that cannot start (such as a start limit) is reported, not fatal to the rest.
      console.error(
        `session ${session.agent.name}/${session.mode} failed: ${String(error)}`
      );
      return [];
    })
);
const runs = sessionRuns.flat();
report(runs);
if (options.compare) {
  compare(JSON.parse(await readFile(options.compare, "utf-8")) as Run[], runs);
}
const out =
  options.out ??
  `.eval/${new Date().toISOString().replaceAll(/[:.]/gu, "-")}.json`;
await mkdir(path.dirname(out), { recursive: true });
await writeFile(out, `${JSON.stringify(runs, null, 2)}\n`);
console.log(`wrote ${out}`);

async function runSession(session: Session): Promise<Run[]> {
  const workdir = await mkdtemp(path.join(tmpdir(), "boat-mcp-eval-"));
  const setup = await startClient(entry, {
    BOAT_API_KEY: key ?? "",
    BOAT_MCP_MODE: "tools",
  });
  let sandboxId: string | undefined;
  try {
    const sandboxName = `boat-mcp-eval-${session.agent.name}-${session.id}`;
    sandboxId = await createSandbox(setup, session, sandboxName);
    const boat = boatHelpers(setup, sandboxId);
    const facts = await prepare(boat, session, sandboxId, sandboxName);
    const work = (task: Task) => runTask(session, task, facts, boat, workdir);
    if (explore) {
      return await inBatches(
        EXPLORATIONS.map((item) => exploration(item.name, item.prompt)),
        Number(options.parallel),
        work
      );
    }
    const [parallel, desktop] = await Promise.all([
      inBatches(
        tasks.filter((task) => task.lane === "parallel"),
        Number(options.parallel),
        work
      ),
      inBatches(
        tasks.filter((task) => task.lane === "desktop"),
        1,
        work
      ),
    ]);
    return [...parallel, ...desktop];
  } finally {
    if (sandboxId) {
      await setup.callTool("delete_sandbox", { sandboxId });
    }
    setup.close();
    await rm(workdir, { recursive: true, force: true });
  }
}

function exploration(name: string, prompt: string): Task {
  return {
    name,
    lane: "parallel",
    prompt: () => `${prompt}${REPORT_REQUEST}`,
    check: () => Promise.resolve(undefined),
    turns: 30,
  };
}

async function runTask(
  session: Session,
  task: Task,
  facts: Facts,
  boat: Boat,
  sessionDir: string
): Promise<Run> {
  const started = Date.now();
  // The agent starts in its own folder, which holds a local project for push_folder, as a user's
  // client starts in their project.
  const workdir = await mkdtemp(path.join(sessionDir, `${task.name}-`));
  await writeLocalProject(workdir);
  const transcript = await runAgent(
    session.agent,
    task.prompt(facts),
    {
      entry,
      env: {
        BOAT_API_KEY: key ?? "",
        BOAT_MCP_MODE: session.mode,
        BOAT_MCP_LABELS: `eval-run=${session.id},eval-task=${task.name}`,
        BOAT_MCP_LOCAL_ROOT: workdir,
      },
    },
    workdir,
    Number(options.timeout) * 1000
  );
  let reason: string | undefined;
  try {
    reason = await task.check({
      answer: transcript.answer,
      calls: transcript.calls,
      facts,
      boat,
    });
  } catch (error) {
    reason = `check failed: ${String(error)}`;
  }
  if (transcript.timedOut) {
    reason = `timed out after ${options.timeout} s${reason ? `; ${reason}` : ""}`;
  }
  const leftovers = await removeTaskSandboxes(boat, session, task, facts);
  const { calls } = transcript;
  const run: Run = {
    session: session.id,
    agent: session.agent.name,
    mode: session.mode,
    task: task.name,
    passed: reason === undefined,
    reason,
    answer: transcript.answer.slice(0, explore ? 20_000 : 400),
    turns: transcript.turns,
    overBudget: transcript.turns > task.turns,
    calls: calls.length,
    toolErrors: calls.filter((call) => call.isError).length,
    images: calls.reduce((total, call) => total + call.images, 0),
    skillReads: calls.filter((call) => call.tool === "read_boat_skill").length,
    searches: calls.filter((call) => call.tool === "search_boat_tools").length,
    toolResultBytes: calls.reduce((total, call) => total + call.resultBytes, 0),
    inputTokens: transcript.inputTokens,
    outputTokens: transcript.outputTokens,
    costUsd: transcript.costUsd,
    seconds: Math.round((Date.now() - started) / 1000),
    timedOut: transcript.timedOut,
    leftovers,
    trace: calls,
  };
  console.log(
    `${run.agent}/${run.mode} ${run.task}: ${run.passed ? "pass" : `FAIL (${run.reason})`} turns=${run.turns} calls=${run.calls} errors=${run.toolErrors} leftovers=${run.leftovers} ${run.seconds}s`
  );
  return run;
}

/** Deletes what the task created; returns how many it left that it was not asked to keep. */
async function removeTaskSandboxes(
  boat: Boat,
  session: Session,
  task: Task,
  facts: Facts
): Promise<number> {
  const { sandboxes } = (await boat.call("list_sandboxes", {})) as {
    sandboxes: {
      id: string;
      name: string;
      state: string;
      labels?: Record<string, string>;
    }[];
  };
  const created = sandboxes.filter(
    (sandbox) =>
      sandbox.labels?.["eval-run"] === session.id &&
      sandbox.labels["eval-task"] === task.name
  );
  const kept = task.keeps?.(facts);
  const left = created.filter(
    (sandbox) =>
      sandbox.name !== kept && !["deleted", "deleting"].includes(sandbox.state)
  );
  await Promise.all(
    created.map((sandbox) =>
      boat
        .call("delete_sandbox", { sandboxId: sandbox.id })
        .catch(reportCleanupFailure)
    )
  );
  return left.length;
}

function boatHelpers(client: StdioClient, sandboxId: string): Boat {
  const boat: Boat = {
    call: async (tool, args) => {
      const result = await client.callTool(tool, args);
      if (result.isError) {
        throw new TypeError(`${tool}: ${textOf(result)}`);
      }
      return JSON.parse(textOf(result) || "null") as unknown;
    },
    shell: async (command) => {
      const ran = (await boat.call("run_command", {
        sandboxId,
        command,
        timeoutSeconds: 120,
      })) as { stdout: string };
      return ran.stdout;
    },
  };
  return boat;
}

function textOf(result: ToolResult): string {
  return result.content.find((block) => block.type === "text")?.text ?? "";
}

async function createSandbox(
  client: StdioClient,
  session: Session,
  name: string
): Promise<string> {
  const result = await client.callTool("create_sandbox", {
    type: "small",
    name,
    ttlSeconds: 4 * 3600,
    labels: { "eval-run": session.id, "eval-task": "session" },
  });
  if (result.isError) {
    throw new TypeError(`create_sandbox: ${textOf(result)}`);
  }
  return (JSON.parse(textOf(result)) as { sandbox: { id: string } }).sandbox.id;
}

async function prepare(
  boat: Boat,
  session: Session,
  sandboxId: string,
  sandboxName: string
): Promise<Facts> {
  const siteToken = `boat-eval-${randomUUID().slice(0, 12)}`;
  await writeSandboxFiles(boat, sandboxId, siteToken);
  // Background processes end with a plain command, so the site runs as a detached command.
  await boat.call("run_command", {
    sandboxId,
    command: `cd /home/user/evalsite && EVAL_SITE_PORT=${SITE_PORT} python3 server.py`,
    detached: true,
  });
  const ready = await boat.shell(
    [
      "mkdir -p /home/user/.eval-orig && cp /home/user/proj-b/test_calc.py /home/user/.eval-orig/",
      `for i in $(seq 1 20); do curl -s -o /dev/null http://localhost:${SITE_PORT}/ && break; sleep 0.5; done`,
      `curl -s -o /dev/null -w '%{http_code}' http://localhost:${SITE_PORT}/form.html; echo`,
      "nproc; python3 -c 'import platform; print(platform.python_version())'",
    ].join("; ")
  );
  const [status = "", cores = "", python = ""] = ready.trim().split("\n");
  if (status !== "200") {
    throw new Error(`the test site did not start: ${ready}`);
  }
  return {
    sandboxId,
    sandboxName,
    cores,
    python,
    siteToken,
    runId: session.id,
  };
}

async function writeSandboxFiles(
  boat: Boat,
  sandboxId: string,
  siteToken: string
): Promise<void> {
  const siteFiles = await readdir(SITE_DIR);
  const files: [string, string][] = [
    ...(await Promise.all(
      siteFiles.map(
        async (name) =>
          [
            `/home/user/evalsite/${name}`,
            await readFile(path.join(SITE_DIR, name), "utf-8"),
          ] as [string, string]
      )
    )),
    ["/home/user/proj-a/calc.py", CALC],
    ["/home/user/proj-a/test_calc.py", CALC_TESTS],
    ["/home/user/proj-b/calc.py", CALC],
    ["/home/user/proj-b/test_calc.py", CALC_TESTS],
    [
      "/home/user/site/index.html",
      `<!doctype html><title>Eval site</title><h1>${siteToken}</h1>`,
    ],
  ];
  for (const [filePath, content] of files) {
    // oxlint-disable-next-line no-await-in-loop -- a few small files, written in order
    await boat.call("write_file", { sandboxId, path: filePath, content });
  }
}

async function writeLocalProject(workdir: string): Promise<void> {
  const folder = path.join(workdir, "localproj");
  await mkdir(folder, { recursive: true });
  const rows = Array.from({ length: 40 }, (_, i) => `${i},item-${i},${i * 3}`);
  await writeFile(
    path.join(folder, "data.csv"),
    `id,name,value\n${rows.join("\n")}\n`
  );
  await writeFile(path.join(folder, "README.md"), "# Local project\n");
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

function report(all: Run[]): void {
  const groups = Map.groupBy(all, (run) => `${run.agent}/${run.mode}`);
  console.log("\nBy agent and mode");
  console.table([...groups].map(([name, group]) => summary(name, group)));
  if (!explore) {
    console.log("\nBy task (passes / runs)");
    const byTask = Map.groupBy(all, (run) => run.task);
    console.table(
      [...byTask].map(([task, group]) => ({
        task,
        ...Object.fromEntries(
          [...Map.groupBy(group, (run) => `${run.agent}/${run.mode}`)].map(
            ([name, configRuns]) => [
              name,
              `${configRuns.filter((run) => run.passed).length}/${configRuns.length}`,
            ]
          )
        ),
      }))
    );
    const failures = all.filter((run) => !run.passed);
    for (const run of failures) {
      console.log(`FAIL ${run.agent}/${run.mode} ${run.task}: ${run.reason}`);
    }
  }
  console.log(`\nTOTAL ${JSON.stringify(summary("all", all))}`);
}

function summary(name: string, group: Run[]): Record<string, unknown> {
  const sum = (pick: (run: Run) => number) =>
    group.reduce((total, run) => total + pick(run), 0);
  const median = (pick: (run: Run) => number) => {
    const sorted = group.map(pick).toSorted((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
  };
  return {
    name,
    passed: `${group.filter((run) => run.passed).length}/${group.length}`,
    overBudget: group.filter((run) => run.overBudget).length,
    turns: sum((run) => run.turns),
    toolErrors: sum((run) => run.toolErrors),
    images: sum((run) => run.images),
    skillReads: sum((run) => run.skillReads),
    searches: sum((run) => run.searches),
    resultKB: Math.round(sum((run) => run.toolResultBytes) / 1024),
    medianInputK: Math.round(median((run) => run.inputTokens) / 1000),
    outputK: Math.round(sum((run) => run.outputTokens) / 1000),
    costUsd: sum((run) => run.costUsd).toFixed(2),
    leftovers: sum((run) => run.leftovers),
    timeouts: group.filter((run) => run.timedOut).length,
    medianSeconds: median((run) => run.seconds),
  };
}

function reportCleanupFailure(error: unknown): void {
  console.error(`cleanup: ${String(error)}`);
}

/**
 * Copies the built package (dist, skills, assets) aside and returns its entry, so rebuilding
 * dist while an eval runs does not change the server the eval is measuring.
 */
async function snapshotBuild(cli: string): Promise<string> {
  const root = path.resolve(path.dirname(cli), "..");
  // Inside the repository, so the copy resolves its dependencies from node_modules.
  const builds = path.join(root, ".eval", "builds");
  await mkdir(builds, { recursive: true });
  const copy = await mkdtemp(path.join(builds, "build-"));
  await Promise.all(
    ["dist", "skills", "assets", "package.json"].map((name) =>
      cp(path.join(root, name), path.join(copy, name), {
        recursive: true,
      }).catch(skipMissing)
    )
  );
  return path.join(copy, path.relative(root, cli));
}

/** Older builds have no skills or assets folder. */
function skipMissing(error: NodeJS.ErrnoException): void {
  if (error.code !== "ENOENT") {
    throw error;
  }
}

/** Prints how each agent and mode moved against an earlier results file. */
function compare(before: Run[], after: Run[]): void {
  const metrics: [string, (group: Run[]) => number][] = [
    [
      "pass%",
      (group) =>
        (100 * group.filter((run) => run.passed).length) / group.length,
    ],
    ["calls/run", (group) => average(group.map((run) => run.calls))],
    ["searches/run", (group) => average(group.map((run) => run.searches))],
    ["skillReads/run", (group) => average(group.map((run) => run.skillReads))],
    ["images/run", (group) => average(group.map((run) => run.images))],
    [
      "inputK/run",
      (group) => average(group.map((run) => run.inputTokens)) / 1000,
    ],
    ["seconds/run", (group) => average(group.map((run) => run.seconds))],
  ];
  const groupOf = (run: Run) => `${run.agent}/${run.mode}`;
  const old = Map.groupBy(before, groupOf);
  console.log(`\nCompared with ${options.compare}`);
  console.table(
    [...Map.groupBy(after, groupOf)].flatMap(([name, group]) => {
      const previous = old.get(name);
      if (!previous) {
        return [];
      }
      return [
        {
          name,
          ...Object.fromEntries(
            metrics.map(([metric, pick]) => [
              metric,
              `${pick(previous).toFixed(1)} -> ${pick(group).toFixed(1)}`,
            ])
          ),
        },
      ];
    })
  );
}

function average(values: number[]): number {
  return (
    values.reduce((total, value) => total + value, 0) / (values.length || 1)
  );
}
