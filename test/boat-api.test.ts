import { describe, expect, it } from "vitest";

import { createBoatApi, withCreateLabels } from "../src/boat-api.ts";
import type { ApiResult } from "../src/boat-api.ts";
import { loadStdioConfig } from "../src/config.ts";
import { operations } from "../src/generated/operations.ts";
import type { Operation } from "../src/operation.ts";

interface Sent {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

describe(createBoatApi, () => {
  it("puts path parameters in the path and query parameters in the query", async () => {
    const { sent } = await call("readFile", {
      sandboxId: "bx_a/b",
      path: "dir/x.txt",
      encoding: "base64",
    });
    expect(sent.method).toBe("GET");
    expect(sent.url).toBe(
      "https://boat.test/api/v1/sandboxes/bx_a%2Fb/files?path=dir%2Fx.txt&encoding=base64"
    );
    expect(sent.body).toBeUndefined();
  });

  it("sends the fields that are not path or query parameters as the JSON body", async () => {
    const { sent } = await call("writeFile", {
      sandboxId: "bx_1",
      path: "a.txt",
      content: "hi",
    });
    expect(sent.method).toBe("PUT");
    expect(sent.url).toBe("https://boat.test/api/v1/sandboxes/bx_1/files");
    expect(sent.body).toStrictEqual({ path: "a.txt", content: "hi" });
    expect(sent.headers["content-type"]).toBe("application/json");
  });

  it("repeats the target id in the delete confirmation header", async () => {
    const { sent } = await call("deleteSandbox", { sandboxId: "bx_9" });
    expect(sent.headers["X-Ascii-Confirm-Delete"]).toBe("bx_9");
  });

  it("omits the delete confirmation header elsewhere", async () => {
    const { sent } = await call("get", { sandboxId: "bx_9" });
    expect(sent.headers["X-Ascii-Confirm-Delete"]).toBeUndefined();
    expect(sent.headers.authorization).toBe("Bearer boat_test");
  });

  it("returns a parsed JSON body on success", async () => {
    const { result } = await call(
      "get",
      { sandboxId: "bx_9" },
      jsonResponse(200, { ok: true, id: "bx_9" })
    );
    expect(result).toStrictEqual({
      ok: true,
      status: 200,
      body: { kind: "json", value: { ok: true, id: "bx_9" } },
    });
  });

  it("reads boat's error envelope", async () => {
    const envelope = {
      ok: false,
      code: "sandbox_not_ready",
      message: "Resume it first.",
      error: {
        code: "sandbox_not_ready",
        message: "Resume it first.",
        status: 409,
        retryable: false,
      },
    };
    const { result } = await call(
      "command",
      { sandboxId: "bx_1", command: "ls" },
      jsonResponse(409, envelope)
    );
    expect(result).toStrictEqual({
      ok: false,
      status: 409,
      error: {
        code: "sandbox_not_ready",
        message: "Resume it first.",
        retryable: false,
      },
    });
  });

  it("falls back to the status when the error body is not JSON", async () => {
    const { result } = await call(
      "get",
      { sandboxId: "bx_1" },
      new Response("upstream down", { status: 502 })
    );
    expect(result).toStrictEqual({
      ok: false,
      status: 502,
      error: { code: "http_502", message: "upstream down" },
    });
  });

  it("collects newline-delimited JSON into an array", async () => {
    const ndjson = new Response(
      '{"type":"started"}\n{"type":"exit","exitCode":0}\n',
      {
        headers: { "content-type": "application/x-ndjson" },
      }
    );
    const { result } = await call(
      "command",
      { sandboxId: "bx_1", command: "ls", stream: true },
      ndjson
    );
    expect(result).toStrictEqual({
      ok: true,
      status: 200,
      body: {
        kind: "json",
        value: [{ type: "started" }, { type: "exit", exitCode: 0 }],
      },
    });
  });
});

async function call(
  operationId: string,
  input: Record<string, unknown>,
  response: Response = jsonResponse(200, { ok: true })
): Promise<{ sent: Sent; result: ApiResult }> {
  let sent: Sent | undefined;
  const api = createBoatApi({
    baseUrl: "https://boat.test/api/v1",
    token: "boat_test",
    userAgent: "boat-mcp-test",
    fetch: (url, init) => {
      sent = {
        url: String(url),
        method: init?.method ?? "GET",
        headers: init?.headers as Record<string, string>,
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : init?.body,
      };
      return Promise.resolve(response);
    },
  });
  const result = await api.call(operation(operationId), input);
  if (!sent) {
    throw new Error("no request sent");
  }
  return { sent, result };
}

function operation(id: string): Operation {
  const found = operations.find((candidate) => candidate.id === id);
  if (!found) {
    throw new Error(`no operation ${id}`);
  }
  return found;
}

function jsonResponse(status: number, body: unknown): Response {
  return Response.json(body, { status });
}

describe(withCreateLabels, () => {
  it("adds the configured labels to creates only, next to the caller's", async () => {
    const sent: { id: string; input: Record<string, unknown> }[] = [];
    const api = withCreateLabels(
      {
        call: (sentOperation, input) => {
          sent.push({ id: sentOperation.id, input });
          return Promise.resolve({
            ok: true,
            status: 200,
            body: { kind: "empty" },
          } as ApiResult);
        },
      },
      loadStdioConfig({ BOAT_MCP_LABELS: "team=growth, run = 7" }).labels
    );
    await api.call(operation("create"), { labels: { purpose: "demo" } });
    await api.call(operation("listWebhooks"), {});
    expect(sent.map((request) => request.input.labels)).toStrictEqual([
      { team: "growth", run: "7", purpose: "demo" },
      undefined,
    ]);
  });
});
