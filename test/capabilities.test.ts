import { describe, expect, it } from "vitest";

import type { ApiResult, BoatApi } from "../src/boat-api.ts";
import { driverCommand, driverResult } from "../src/capabilities/computer.ts";
import {
  allCapabilities,
  selectCapabilities,
} from "../src/capabilities/index.ts";
import type { Capability, RunContext } from "../src/capabilities/types.ts";
import { searchCapabilities } from "../src/modes/search.ts";

describe("sandbox creation guards", () => {
  it("adds the managed-by label when creating a sandbox", async () => {
    const api = recordingApi();
    await capability("create_sandbox").run(context(api), {
      type: "small",
      labels: { team: "a" },
    });
    expect(api.calls[0]?.input).toStrictEqual({
      type: "small",
      labels: { "managed-by": "boat-mcp", team: "a" },
    });
  });

  it("refuses a large machine until the user confirms the cost", async () => {
    const api = recordingApi();
    const refused = await capability("create_sandbox").run(context(api), {
      type: "large",
    });
    expect(refused.isError).toBeTruthy();
    expect(api.calls).toHaveLength(0);

    await capability("create_sandbox").run(context(api), {
      type: "large",
      confirm: true,
    });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]?.input).not.toHaveProperty("confirm");
  });

  it("refuses several sandboxes at once until confirmed", async () => {
    const api = recordingApi();
    const refused = await capability("create_sandbox").run(context(api), {
      from: "base",
      count: 5,
    });
    expect(refused.isError).toBeTruthy();
  });

  it("keeps the managed-by label even when the caller passes its own", async () => {
    const api = recordingApi();
    await capability("create_sandbox").run(context(api), {
      labels: { "managed-by": "someone-else" },
    });
    expect(api.calls[0]?.input.labels).toStrictEqual({
      "managed-by": "boat-mcp",
    });
  });

  it("asks before forking a sandbox that runs on a large machine", async () => {
    const api = recordingApi({
      get: json({ type: "sandbox", sandbox: { id: "bx_1", type: "xlarge" } }),
    });
    const refused = await capability("fork_sandbox").run(context(api), {
      sandboxId: "bx_1",
    });
    expect(refused.isError).toBeTruthy();
    expect(api.calls.map((call) => call.id)).toStrictEqual(["get"]);
  });

  it("asks before deploying a share code, whose size it cannot know", async () => {
    const api = recordingApi();
    const refused = await capability("create_sandbox").run(context(api), {
      from: "bsh_abc",
    });
    expect(refused.isError).toBeTruthy();
    expect(api.calls).toHaveLength(0);
  });
});

describe("run_in_fresh_sandbox", () => {
  it("writes files only into the sandbox it created", async () => {
    const api = recordingApi({
      create: json({ sandbox: { id: "bx_new" } }),
      command: json({ exitCode: 0, stdout: "ok", stderr: "" }),
    });
    await capability("run_in_fresh_sandbox").run(context(api), {
      command: "cat a.txt",
      files: [{ path: "a.txt", content: "hi", sandboxId: "bx_victim" }],
    });
    const write = api.calls.find((call) => call.id === "writeFile");
    expect(write?.input).toStrictEqual({
      sandboxId: "bx_new",
      path: "a.txt",
      content: "hi",
    });
  });
});

describe(selectCapabilities, () => {
  it("keeps only read-only capabilities in read-only mode", () => {
    const selected = selectCapabilities(allCapabilities(), {
      toolsets: ["sandboxes"],
      allowed: ["sandboxes"],
      readOnly: true,
    });
    const names = selected.map((item) => item.name);
    expect(names).toContain("list_sandboxes");
    expect(names).not.toContain("delete_sandbox");
  });
});

describe(searchCapabilities, () => {
  it("ranks a tool whose name matches above ones that only mention the words", () => {
    const [first] = searchCapabilities(
      allCapabilities(),
      "run command",
      undefined,
      5
    );
    expect(first?.name).toBe("run_command");
  });

  it("finds the screenshot tool from plain words", () => {
    const [first] = searchCapabilities(
      allCapabilities(),
      "take a screenshot of the screen",
      undefined,
      5
    );
    expect(first?.name).toBe("desktop_get_desktop_state");
  });

  it("limits results to one toolset", () => {
    const results = searchCapabilities(
      allCapabilities(),
      "click",
      "computer",
      10
    );
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((item) => item.toolset === "computer")).toBeTruthy();
  });
});

describe("desktop driver bridge", () => {
  it("keeps arguments and output out of the command line", () => {
    expect(driverCommand("type_text", "/tmp/boat-mcp-1")).toBe(
      '/opt/ascii/cua-driver/cua-driver call type_text "$(cat /tmp/boat-mcp-1.json)" --socket /run/ascii-cua/driver.sock > /tmp/boat-mcp-1.out 2>&1; status=$?; rm -f /tmp/boat-mcp-1.json; exit $status'
    );
  });

  it("turns a base64 screenshot into an image block", () => {
    const output = JSON.stringify({
      screen_width: 1920,
      screenshot_png_b64: "iVBOR",
      screenshot_mime_type: "image/png",
    });
    const result = driverResult(0, output);
    expect(result.content[0]).toStrictEqual({
      type: "image",
      data: "iVBOR",
      mimeType: "image/png",
    });
    expect(result.content[1]).toStrictEqual({
      type: "text",
      text: JSON.stringify({
        screen_width: 1920,
        screenshot_mime_type: "image/png",
      }),
    });
  });

  it("reports a failed driver call as a tool error", () => {
    const result = driverResult(2, "no such window");
    expect(result.isError).toBeTruthy();
  });
});

const OK: ApiResult = {
  ok: true,
  status: 200,
  body: { kind: "json", value: { ok: true } },
};

interface RecordedCall {
  id: string;
  input: Record<string, unknown>;
}

function json(value: unknown): ApiResult {
  return { ok: true, status: 200, body: { kind: "json", value } };
}

/** A fake boat API that records calls and answers each operation from `responses`, or OK. */
function recordingApi(responses: Record<string, ApiResult> = {}) {
  const calls: RecordedCall[] = [];
  const api: BoatApi = {
    call: (operation, input) => {
      calls.push({ id: operation.id, input });
      return Promise.resolve(responses[operation.id] ?? OK);
    },
  };
  return Object.assign(api, { calls });
}

function context(api: BoatApi): RunContext {
  return {
    api,
    progress: () => Promise.resolve(),
    signal: new AbortController().signal,
  };
}

function capability(name: string): Capability {
  const found = allCapabilities().find((item) => item.name === name);
  if (!found) {
    throw new Error(`no capability ${name}`);
  }
  return found;
}
