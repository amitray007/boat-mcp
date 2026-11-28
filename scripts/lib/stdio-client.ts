// A minimal JSON-RPC client for a boat-mcp process over stdio, for the smoke and e2e scripts.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export interface ToolResult {
  content: { type: string; text?: string }[];
  isError?: boolean;
}

export interface StdioClient {
  listTools: () => Promise<{ name: string }[]>;
  callTool: (name: string, args: object) => Promise<ToolResult>;
  close: () => void;
}

interface Reply {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message: string };
}

export async function startClient(
  entry: string,
  env: Record<string, string>,
  /** Client capabilities to send in initialize, such as the MCP Apps extension. */
  capabilities: object = {}
): Promise<StdioClient> {
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, ...env },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const pending = new Map<number, (reply: Reply) => void>();
  let nextId = 1;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const reply = JSON.parse(line) as Reply;
    if (reply.id !== undefined) {
      pending.get(reply.id)?.(reply);
    }
  });

  async function request(
    method: string,
    params: object
  ): Promise<Record<string, unknown>> {
    const id = nextId;
    nextId += 1;
    child.stdin.write(
      `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`
    );
    const { promise, resolve } = Promise.withResolvers<Reply>();
    pending.set(id, resolve);
    const reply = await promise;
    if (reply.error) {
      throw new Error(`${method}: ${reply.error.message}`);
    }
    return reply.result ?? {};
  }

  await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities,
    clientInfo: { name: "boat-mcp-scripts", version: "0" },
  });
  child.stdin.write(
    `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`
  );

  return {
    listTools: async () => {
      const result = await request("tools/list", {});
      return (result.tools ?? []) as { name: string }[];
    },
    callTool: async (name, args) =>
      (await request("tools/call", {
        name,
        arguments: args,
      })) as unknown as ToolResult,
    close: () => child.kill(),
  };
}
