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
});

describe(selectCapabilities, () => {
  it("keeps only read-only capabilities in read-only mode", () => {
    const selected = selectCapabilities(allCapabilities(), {
      toolsets: ["sandboxes"],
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
  it("quotes arguments for the shell", () => {
    expect(driverCommand("type_text", { text: "it's" })).toBe(
      `/opt/ascii/cua-driver/cua-driver call type_text '{"text":"it'\\''s"}' --socket /run/ascii-cua/driver.sock`
    );
  });

  it("turns a base64 screenshot into an image block", () => {
    const stdout = JSON.stringify({
      screen_width: 1920,
      screenshot_png_b64: "iVBOR",
      screenshot_mime_type: "image/png",
    });
    const result = driverResult({ exitCode: 0, stdout, stderr: "" });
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
    const result = driverResult({
      exitCode: 2,
      stdout: "",
      stderr: "no such window",
    });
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

function recordingApi(response?: ApiResult) {
  const calls: RecordedCall[] = [];
  const api: BoatApi = {
    call: (operation, input) => {
      calls.push({ id: operation.id, input });
      return Promise.resolve(response ?? OK);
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
