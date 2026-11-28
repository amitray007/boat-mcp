import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { ApiResult, BoatApi } from "../src/boat-api.ts";
import { driverResult } from "../src/capabilities/computer.ts";
import {
  allCapabilities,
  selectCapabilities,
} from "../src/capabilities/index.ts";
import { localCapabilities } from "../src/capabilities/local.ts";
import { withSandboxNames } from "../src/capabilities/names.ts";
import type { Capability, RunContext } from "../src/capabilities/types.ts";
import { readCommand } from "../src/capabilities/web.ts";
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

  it("finds the screenshot tools from plain words", () => {
    const names = searchCapabilities(
      allCapabilities(),
      "take a screenshot of the screen",
      undefined,
      3
    ).map((item) => item.name);
    expect(names).toContain("desktop_get_desktop_state");
  });

  it("puts exact tool names first", () => {
    const names = searchCapabilities(
      allCapabilities(),
      "desktop_verify_state, host_port",
      undefined,
      5
    ).map((item) => item.name);
    expect(names.slice(0, 2)).toStrictEqual([
      "desktop_verify_state",
      "host_port",
    ]);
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
  it("keeps typed text out of the command line", async () => {
    const api = recordingApi();
    await capability("desktop_type_text").run(context(api), {
      sandboxId: "bx_1",
      text: "hunter2",
      window_id: 7,
    });
    const command = String(commandOf(api));
    expect(command).not.toContain("hunter2");
    expect(command).toMatch(
      /xdotool windowactivate --sync 7 .*xdotool type .*--file \/tmp\/boat-mcp-[\w-]+\.txt/u
    );
    expect(
      api.calls.some((call) => call.input.content === "hunter2")
    ).toBeTruthy();
  });

  it("sends key combinations as real key presses", async () => {
    const api = recordingApi();
    await capability("desktop_hotkey").run(context(api), {
      sandboxId: "bx_1",
      keys: ["ctrl", "L"],
    });
    expect(commandOf(api)).toContain("xdotool key --clearmodifiers ctrl+L");
    const refused = await capability("desktop_press_key").run(
      context(recordingApi()),
      { sandboxId: "bx_1", key: "Return;ls" }
    );
    expect(refused.isError).toBeTruthy();
  });

  it("scales desktop coordinates and delivers clicks in the foreground", async () => {
    const api = recordingApi();
    await capability("desktop_click").run(context(api), {
      sandboxId: "bx_1",
      scope: "desktop",
      x: 640,
      y: 360,
    });
    expect(commandOf(api)).toMatch(
      /^\{ python3 -c .* && .*cua-driver call click/u
    );
    const written = api.calls.find((call) => call.id === "writeFile");
    expect(JSON.parse(String(written?.input.content))).toStrictEqual({
      scope: "desktop",
      x: 640,
      y: 360,
      delivery_mode: "foreground",
    });
  });

  it("reports an action the driver refused as a tool error", () => {
    const result = driverResult(
      0,
      JSON.stringify({
        code: "background_unavailable",
        suggestion: 'Retry with delivery_mode:"foreground".',
      })
    );
    expect(result).toMatchObject({ isError: true });
    expect(JSON.stringify(result.content)).toContain("background_unavailable");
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

async function project() {
  const root = await mkdtemp(path.join(tmpdir(), "boat-mcp-push-"));
  await mkdir(path.join(root, "app", "src"), { recursive: true });
  await writeFile(path.join(root, "app", "a.txt"), "hi");
  await writeFile(path.join(root, "app", "src", "b.txt"), "there");
  await writeFile(path.join(root, "secret.txt"), "outside the folder");
  await symlink(
    path.join(root, "secret.txt"),
    path.join(root, "app", "link.txt")
  );
  const [push] = localCapabilities(root) as [Capability];
  return { root, push };
}

describe("push_folder", () => {
  it("copies the folder's files and skips symlinks", async () => {
    const { push } = await project();
    const api = recordingApi();
    const result = await push.run(context(api), {
      sandboxId: "bx_1",
      localPath: "app",
    });
    const writes = api.calls.map((call) => [
      call.input.path,
      call.input.content,
    ]);
    expect(writes.toSorted()).toStrictEqual([
      ["/home/user/app/a.txt", Buffer.from("hi").toString("base64")],
      ["/home/user/app/src/b.txt", Buffer.from("there").toString("base64")],
    ]);
    expect(result.content[0]).toMatchObject({
      text: expect.stringContaining("link.txt (symlink"),
    });
  });

  it("refuses a folder outside its root", async () => {
    const { push } = await project();
    const api = recordingApi();
    const result = await push.run(context(api), {
      sandboxId: "bx_1",
      localPath: "/",
    });
    expect(result.isError).toBeTruthy();
    expect(api.calls).toHaveLength(0);
  });
});

describe("delegate_task", () => {
  const promptId = "prompt_abc";
  const responses = {
    create: json({ sandbox: { id: "bx_new" } }),
    command: json({
      exitCode: 0,
      stdout: "notes.md\nsrc/app.ts\n",
      stderr: "",
    }),
    prompt: json({ promptId, conversationId: "conv_1" }),
    promptRunStatus: json({ promptRun: { status: "finished", done: true } }),
    events: json({
      events: [
        { taskId: "prompt_other", data: { content: "not this one" } },
        { taskId: promptId, data: { content: "Partial", is_streaming: true } },
        { taskId: promptId, data: { content: "Done: wrote notes.md." } },
      ],
    }),
    readFile: json({ content: "# Notes" }),
  };

  it("creates a sandbox, prompts the agent, and returns its reply, changes, and outputs", async () => {
    const api = recordingApi(responses);
    const result = await capability("delegate_task").run(context(api), {
      task: "Write notes.md",
      files: [
        { path: "brief.txt", content: "context", sandboxId: "bx_victim" },
      ],
      outputs: ["notes.md"],
    });
    const prompt = api.calls.find((call) => call.id === "prompt")?.input;
    expect(prompt).toMatchObject({
      sandboxId: "bx_new",
      provider: "claude-code",
      new: true,
    });
    expect(String(prompt?.prompt)).toContain("Work in /home/user/task.");
    expect(
      api.calls.find((call) => call.id === "writeFile")?.input
    ).toStrictEqual({
      sandboxId: "bx_new",
      path: "/home/user/task/brief.txt",
      content: "context",
    });
    expect(
      JSON.parse((result.content[0] as { text: string }).text)
    ).toStrictEqual({
      sandboxId: "bx_new",
      promptId,
      reply: "Done: wrote notes.md.",
      changedFiles: ["notes.md", "src/app.ts"],
      outputs: [{ path: "notes.md", content: "# Notes" }],
      status: "finished",
      done: true,
    });
  });

  it("deletes the sandbox it created when no agent is connected", async () => {
    const api = recordingApi({
      ...responses,
      prompt: {
        ok: false,
        status: 409,
        error: {
          code: "provider_not_configured",
          message: "Connect an agent first.",
          retryable: false,
        },
      },
    });
    const result = await capability("delegate_task").run(context(api), {
      task: "Write a haiku",
    });
    expect(result.isError).toBeTruthy();
    expect(
      api.calls.find((call) => call.id === "deleteSandbox")?.input
    ).toStrictEqual({ sandboxId: "bx_new" });
  });

  it("asks before creating a large sandbox for the task", async () => {
    const api = recordingApi(responses);
    const refused = await capability("delegate_task").run(context(api), {
      task: "x",
      type: "xlarge",
    });
    expect(refused.isError).toBeTruthy();
    expect(api.calls).toHaveLength(0);
  });

  it("returns the promptId to keep waiting when the agent is still working", async () => {
    const api = recordingApi({
      ...responses,
      promptRunStatus: json({ promptRun: { status: "running", done: false } }),
    });
    const result = await capability("delegate_task").run(context(api), {
      sandboxId: "bx_1",
      promptId,
      timeoutSeconds: 1,
    });
    expect(
      JSON.parse((result.content[0] as { text: string }).text)
    ).toMatchObject({
      sandboxId: "bx_1",
      promptId,
      done: false,
    });
    expect(api.calls.some((call) => call.id === "prompt")).toBeFalsy();
  });
});

describe("read_web_page", () => {
  it("quotes the URL for the shell", () => {
    expect(readCommand("https://example.com/it's")).toContain(
      `'https://example.com/it'\\''s'`
    );
  });

  it("refuses a non-web URL", async () => {
    const api = recordingApi();
    const result = await capability("read_web_page").run(context(api), {
      sandboxId: "bx_1",
      url: "file:///etc/passwd",
    });
    expect(result.isError).toBeTruthy();
    expect(api.calls).toHaveLength(0);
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

function commandOf(api: ReturnType<typeof recordingApi>): unknown {
  return api.calls.find((call) => call.id === "command")?.input.command;
}

function capability(name: string): Capability {
  const found = allCapabilities().find((item) => item.name === name);
  if (!found) {
    throw new Error(`no capability ${name}`);
  }
  return found;
}

describe("run_command hints", () => {
  it("warns that a process put in the background will stop", async () => {
    const api = recordingApi({
      command: json({ exitCode: 0, stdout: "200", stderr: "" }),
    });
    const background = await capability("run_command").run(context(api), {
      sandboxId: "bx_1",
      command: "nohup python3 -m http.server 8000 > /tmp/log 2>&1 & sleep 1",
    });
    const plain = await capability("run_command").run(context(api), {
      sandboxId: "bx_1",
      command: "make && make test",
    });
    const [warned, quiet] = [background, plain].map(
      (result) =>
        JSON.parse((result.content[0] as { text: string }).text) as {
          warning?: string;
        }
    );
    expect([warned?.warning, quiet?.warning]).toStrictEqual([
      expect.stringContaining("detached: true"),
      undefined,
    ]);
  });
});

function listed(ids: string[]): ApiResult {
  return {
    ok: true,
    status: 200,
    body: {
      kind: "json",
      value: { sandboxes: ids.map((id) => ({ id, state: "running" })) },
    },
  };
}

describe("sandbox names", () => {
  it("passes ids through without a lookup", async () => {
    const api = recordingApi();
    await capability("get_sandbox").run(context(api), {
      sandboxId: "bx_ab12cd34",
    });
    expect(api.calls.map((call) => call.id)).toStrictEqual(["get"]);
  });

  it("resolves a sandbox name to its id", async () => {
    const api = recordingApi({ sandboxes: listed(["bx_ab12cd34"]) });
    await capability("get_sandbox").run(context(api), {
      sandboxId: "ci-runner",
    });
    expect(api.calls[0]?.input).toMatchObject({ name: "ci-runner" });
    expect(api.calls[1]).toStrictEqual({
      id: "get",
      input: { sandboxId: "bx_ab12cd34" },
    });
  });

  it("explains a name that matches no sandbox or several", async () => {
    const none = await capability("get_sandbox").run(
      context(recordingApi({ sandboxes: listed([]) })),
      { sandboxId: "nope" }
    );
    expect(none.isError).toBeTruthy();
    expect(JSON.stringify(none.content)).toContain(
      'No sandbox is named \\"nope\\"'
    );
    const two = await capability("get_sandbox").run(
      context(
        recordingApi({ sandboxes: listed(["bx_ab12cd34", "bx_ef56gh78"]) })
      ),
      { sandboxId: "dup" }
    );
    expect(JSON.stringify(two.content)).toContain("bx_ef56gh78");
  });

  it("resolves names for push_folder too", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "boat-names-"));
    await writeFile(path.join(root, "a.txt"), "a");
    const push = withSandboxNames(localCapabilities(root)).find(
      (item) => item.name === "push_folder"
    );
    const api = recordingApi({ sandboxes: listed(["bx_ab12cd34"]) });
    await push?.run(context(api), {
      sandboxId: "ci-runner",
      localPath: ".",
      remotePath: "/home/user/p",
    });
    expect(
      api.calls
        .filter((call) => call.id === "writeFile")
        .map((call) => call.input.sandboxId)
    ).toStrictEqual(["bx_ab12cd34"]);
  });

  it("drops the id pattern so names validate", () => {
    const schema = capability("browser_open").inputSchema.properties
      ?.sandboxId as { pattern?: string; description: string };
    expect(schema.pattern).toBeUndefined();
    expect(schema.description).toContain("exact name");
  });
});
