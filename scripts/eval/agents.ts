// Runs one prompt through a headless coding agent whose only tools are the boat MCP server, and
// normalizes its transcript into tool calls, usage, and the final answer.
import { spawn } from "node:child_process";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export interface AgentConfig {
  /** Short label for reports, such as claude-sonnet or codex-sol. */
  name: string;
  cli: "claude" | "codex";
  model: string;
  /** Codex reasoning effort. */
  effort?: string;
}

export interface ServerSpec {
  /** Absolute path of the server entry, such as dist/cli.js. */
  entry: string;
  env: Record<string, string>;
}

export interface ToolCall {
  tool: string;
  input: string;
  resultBytes: number;
  images: number;
  isError: boolean;
  /** The start of the result when the call failed, to see why. */
  error?: string;
}

export interface Transcript {
  answer: string;
  calls: ToolCall[];
  turns: number;
  inputTokens: number;
  outputTokens: number;
  /** Dollars, when the CLI reports them (Claude Code does; Codex does not). */
  costUsd: number;
  timedOut: boolean;
}

export const AGENTS: Readonly<Record<string, AgentConfig>> = {
  "claude-haiku": { name: "claude-haiku", cli: "claude", model: "haiku" },
  "claude-sonnet": { name: "claude-sonnet", cli: "claude", model: "sonnet" },
  "claude-opus": { name: "claude-opus", cli: "claude", model: "opus" },
  "codex-sol": {
    name: "codex-sol",
    cli: "codex",
    model: "gpt-6.2-sol",
    effort: "medium",
  },
  "codex-luna": {
    name: "codex-luna",
    cli: "codex",
    model: "gpt-6-luna",
    effort: "medium",
  },
};

const MAX_TURNS = 30;

export function runAgent(
  agent: AgentConfig,
  prompt: string,
  server: ServerSpec,
  workdir: string,
  timeoutMs: number
): Promise<Transcript> {
  return agent.cli === "claude"
    ? runClaude(agent, prompt, server, workdir, timeoutMs)
    : runCodex(agent, prompt, server, workdir, timeoutMs);
}

async function runClaude(
  agent: AgentConfig,
  prompt: string,
  server: ServerSpec,
  workdir: string,
  timeoutMs: number
): Promise<Transcript> {
  const config = path.join(workdir, "mcp.json");
  await writeFile(
    config,
    JSON.stringify({
      mcpServers: {
        boat: {
          command: process.execPath,
          args: [server.entry],
          env: server.env,
        },
      },
    }),
    { mode: 0o600 }
  );
  const { lines, timedOut } = await run(
    "claude",
    [
      "-p",
      prompt,
      "--model",
      agent.model,
      "--tools",
      "",
      "--strict-mcp-config",
      "--mcp-config",
      config,
      "--allowedTools",
      "mcp__boat__*",
      "--setting-sources",
      "",
      "--output-format",
      "stream-json",
      "--verbose",
      "--max-turns",
      String(MAX_TURNS),
    ],
    { cwd: workdir, env: { ...process.env, MCP_TOOL_TIMEOUT: "600000" } },
    timeoutMs
  );
  return { ...claudeTranscript(lines), timedOut };
}

interface Block {
  type?: string;
  id?: string;
  tool_use_id?: string;
  name?: string;
  input?: unknown;
  content?: unknown;
  is_error?: boolean;
}

function recordResult(call: ToolCall | undefined, item: Block): void {
  if (!call) {
    return;
  }
  const blocks = (Array.isArray(item.content) ? item.content : []) as Block[];
  call.resultBytes = JSON.stringify(item.content ?? "").length;
  call.images = blocks.filter((block) => block.type === "image").length;
  call.isError = item.is_error === true;
  if (call.isError) {
    call.error = JSON.stringify(item.content ?? "").slice(0, 600);
  }
}

function toolUse(name: string, input: unknown): ToolCall {
  return {
    tool: name.replace(/^mcp__boat__/u, ""),
    input: JSON.stringify(input).slice(0, 2000),
    resultBytes: 0,
    images: 0,
    isError: false,
  };
}

/** Records the tool uses and results of one stream event. */
function collectCalls(
  event: Record<string, unknown>,
  calls: ToolCall[],
  byId: Map<string, ToolCall>
): void {
  const content = (event.message as { content?: unknown } | undefined)?.content;
  for (const item of (Array.isArray(content) ? content : []) as Block[]) {
    if (event.type === "assistant" && item.type === "tool_use" && item.name) {
      const call = toolUse(item.name, item.input);
      calls.push(call);
      byId.set(item.id ?? "", call);
    } else if (event.type === "user" && item.type === "tool_result") {
      recordResult(byId.get(item.tool_use_id ?? "") ?? calls.at(-1), item);
    }
  }
}

function claudeTranscript(
  events: Record<string, unknown>[]
): Omit<Transcript, "timedOut"> {
  const calls: ToolCall[] = [];
  // Parallel tool calls come back as several results after several uses; match them by id.
  const byId = new Map<string, ToolCall>();
  let result: Record<string, unknown> = {};
  for (const event of events) {
    if (event.type === "result") {
      result = event;
    }
    collectCalls(event, calls, byId);
  }
  const usage = (result.usage ?? {}) as Record<string, number>;
  return {
    answer: typeof result.result === "string" ? result.result : "",
    calls,
    turns: Number(result.num_turns ?? 0),
    inputTokens:
      (usage.input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      (usage.cache_creation_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
    costUsd: Number(result.total_cost_usd ?? 0),
  };
}

async function runCodex(
  agent: AgentConfig,
  prompt: string,
  server: ServerSpec,
  workdir: string,
  timeoutMs: number
): Promise<Transcript> {
  // A separate home keeps the user's own MCP servers, instructions, and hooks out of the run.
  const home = path.join(workdir, "codex-home");
  await mkdir(home, { recursive: true });
  await symlink(
    path.join(homedir(), ".codex", "auth.json"),
    path.join(home, "auth.json")
  ).catch(ignoreExisting);
  await writeFile(path.join(home, "config.toml"), codexConfig(agent, server), {
    mode: 0o600,
  });
  const { lines, timedOut } = await run(
    "codex",
    [
      "exec",
      "--json",
      "--skip-git-repo-check",
      "--ephemeral",
      // Only the boat server is enabled, and its destructive tools would otherwise wait for an
      // approval nobody can give in a headless run.
      "--dangerously-bypass-approvals-and-sandbox",
      "-m",
      agent.model,
      "-C",
      workdir,
      prompt,
    ],
    { cwd: workdir, env: { ...process.env, CODEX_HOME: home } },
    timeoutMs
  );
  return { ...codexTranscript(lines), timedOut };
}

function codexConfig(agent: AgentConfig, server: ServerSpec): string {
  const env = Object.entries(server.env)
    .map(([key, value]) => `${key} = ${JSON.stringify(value)}`)
    .join("\n");
  return `model_reasoning_effort = ${JSON.stringify(agent.effort ?? "medium")}
web_search = "disabled"

[features]
shell_tool = false
browser_use = false
computer_use = false
in_app_browser = false
apps = false

[mcp_servers.boat]
command = ${JSON.stringify(process.execPath)}
args = [${JSON.stringify(server.entry)}]
startup_timeout_sec = 60
tool_timeout_sec = 600

[mcp_servers.boat.env]
${env}
`;
}

interface CodexItem {
  type?: string;
  tool?: string;
  arguments?: unknown;
  result?: { content?: { type?: string }[]; isError?: boolean } | null;
  error?: unknown;
  status?: string;
  text?: string;
}

function codexCall(item: CodexItem): ToolCall {
  const content = item.result?.content ?? [];
  const failed =
    item.status === "failed" ||
    Boolean(item.error) ||
    item.result?.isError === true;
  return {
    tool: String(item.tool),
    input: JSON.stringify(item.arguments).slice(0, 2000),
    resultBytes: JSON.stringify(item.result ?? item.error ?? "").length,
    images: content.filter((block) => block.type === "image").length,
    isError: failed,
    ...(failed
      ? { error: JSON.stringify(item.error ?? item.result ?? "").slice(0, 600) }
      : {}),
  };
}

function codexTranscript(
  events: Record<string, unknown>[]
): Omit<Transcript, "timedOut"> {
  const calls: ToolCall[] = [];
  let answer = "";
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  for (const event of events) {
    const item = event.item as CodexItem | undefined;
    if (event.type === "item.completed" && item?.type === "mcp_tool_call") {
      calls.push(codexCall(item));
      turns += 1;
    } else if (
      event.type === "item.completed" &&
      item?.type === "agent_message"
    ) {
      answer = item.text ?? "";
      turns += 1;
    } else if (event.type === "turn.completed") {
      const usage = (event.usage ?? {}) as Record<string, number>;
      inputTokens += usage.input_tokens ?? 0;
      outputTokens += usage.output_tokens ?? 0;
    }
  }
  return { answer, calls, turns, inputTokens, outputTokens, costUsd: 0 };
}

/** Spawns a CLI with stdin closed, collects its JSON lines, and kills it at the timeout. */
function run(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
  timeoutMs: number
): Promise<{ lines: Record<string, unknown>[]; timedOut: boolean }> {
  const child = spawn(command, args, {
    ...options,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let timedOut = false;
  child.stdout.setEncoding("utf-8");
  child.stdout.on("data", (chunk: string) => {
    output += chunk;
  });
  child.stderr.resume();
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
  }, timeoutMs);
  const { promise, resolve } = Promise.withResolvers<{
    lines: Record<string, unknown>[];
    timedOut: boolean;
  }>();
  child.on("close", () => {
    clearTimeout(timer);
    const lines = output
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .flatMap((line) => {
        try {
          return [JSON.parse(line) as Record<string, unknown>];
        } catch {
          return [];
        }
      });
    resolve({ lines, timedOut });
  });
  return promise;
}

/** The link is already there from an earlier run in the same folder. */
function ignoreExisting(): void {
  // Nothing to do.
}
