import type {
  CallToolResult,
  ContentBlock,
} from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import driver from "../generated/cua-driver-tools.json" with { type: "json" };
import type { JsonObjectSchema } from "../operation.ts";
import {
  CAP_WINDOW_IMAGES,
  clickArgs,
  DESKTOP_IMAGE_WIDTH,
  desktopScreenshotCommand,
  driverCall,
  inDesktopFrame,
  KEYBOARD_TOOLS,
  keyboardCommand,
  scaleCommand,
} from "./desktop-input.ts";
import { errorResult } from "./result.ts";
import { runScript } from "./sandbox-script.ts";
import type { Capability } from "./types.ts";

// Every boat sandbox runs the Cua Driver daemon on its desktop. These tools reach it with
// `cua-driver call` through the command API, so they act on the screen `show_desktop` streams.
const CUSTOM_FORMATS = new Set(["uint32", "uint64", "double"]);

/**
 * Driver tools worth offering a model, with a plain hint that helps search and the model pick
 * the right one. The rest are driver administration or deprecated. The browser_* tools are left
 * out: they need an accessibility bus and a consent grant that boat sandboxes do not have, so
 * they always refuse. read_web_page and the desktop tools cover the browser instead.
 */
const OFFERED: Readonly<Record<string, string>> = {
  get_desktop_state:
    'Take a screenshot of the whole screen, 1280 pixels wide. Use its pixels as x, y with scope: "desktop". To read a web page\'s text, read_web_page is cheaper.',
  get_screen_size:
    "The display's real size in pixels. For clicks, use the pixels of the 1280-wide image from get_desktop_state instead.",
  get_accessibility_tree: "",
  list_apps: "List installed and running apps.",
  list_windows: "List open windows.",
  get_window_state: "Read one window: screenshot plus its clickable elements.",
  verify_state:
    "Wait until a native app window shows a condition, such as a button or text, instead of sleeping. It cannot see inside Chrome pages.",
  zoom: "Take a close-up screenshot of part of a window.",
  launch_app:
    "Open an app, such as Chrome or a terminal, or a URL with urls: [...]. To read the page, use read_web_page.",
  kill_app: "",
  bring_to_front: "",
  set_window_frame: "",
  invoke_menu: "",
  click: "Click a button, link, or point.",
  double_click: "",
  right_click: "",
  drag: "",
  scroll: "Scroll a window.",
  move_cursor: "",
  type_text: "Type text into a window.",
  press_key: "Press one key, such as Enter.",
  hotkey: "Press a key combination, such as ctrl+l or ctrl+c.",
  set_value: "",
  clipboard_read: "Read the clipboard.",
  clipboard_write: "Write to the clipboard.",
  start_recording: "Start recording the desktop actions.",
  stop_recording: "",
  get_recording_state: "",
};

interface DriverTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Capability["annotations"];
}

/** Tools whose driver description no longer matches what the server does. */
const DESCRIPTIONS: Readonly<Record<string, string>> = {
  get_desktop_state:
    "On the sandbox desktop: take a screenshot of the whole screen. Returns a JPEG 1280 pixels wide and the screen's real size. Pass x, y in the image's pixels with scope: \"desktop\" to click or type there; the server scales them to the screen. To save a screenshot as a file in the sandbox, run `DISPLAY=:0 import -window root /home/user/screen.png` with run_command.",
};

const DRIVER_RESULT =
  "The desktop driver's JSON result. Screenshots arrive as images; in run_boat_code each is { image: n, mimeType }.";

const SANDBOX_ID = {
  type: "string",
  description:
    "The sandbox whose desktop to use, as returned by create_sandbox or list_sandboxes.",
};

export function computerCapabilities(): Capability[] {
  return (driver.tools as unknown as DriverTool[])
    .filter((tool) => tool.name in OFFERED)
    .map((tool) => ({
      name: `desktop_${tool.name}`,
      title: OFFERED[tool.name] || tool.name.replaceAll("_", " "),
      description:
        DESCRIPTIONS[tool.name] ??
        `On the sandbox desktop: ${tool.description}`,
      toolset: "computer",
      inputSchema: withSandboxId(
        cleanSchema(tool.inputSchema) as Record<string, unknown>
      ),
      returns: DRIVER_RESULT,
      annotations: { ...tool.annotations, openWorldHint: true },
      run: ({ api }, input) => {
        const { sandboxId, ...args } = input;
        return runDesktopTool(
          api,
          String(sandboxId),
          tool.name,
          withForeground(tool, args)
        );
      },
    }));
}

/**
 * Background delivery cannot reach most windows on boat's X11 desktop; the driver refuses it, or
 * worse, reports success for keys the window ignores. Foreground works everywhere.
 */
function withForeground(
  tool: DriverTool,
  args: Record<string, unknown>
): Record<string, unknown> {
  const properties = tool.inputSchema.properties as
    | Record<string, unknown>
    | undefined;
  return properties?.delivery_mode && args.delivery_mode === undefined
    ? { ...args, delivery_mode: "foreground" }
    : args;
}

/** Screenshot tools whose image the driver sizes itself. */
const WINDOW_SCREENSHOT_TOOLS = new Set(["get_window_state", "verify_state"]);

function runDesktopTool(
  api: BoatApi,
  sandboxId: string,
  tool: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  if (tool === "get_desktop_state") {
    return desktopScreenshot(api, sandboxId);
  }
  const byElement =
    args.element_token !== undefined || args.element_index !== undefined;
  if (KEYBOARD_TOOLS.has(tool) && !byElement) {
    return keyboard(api, sandboxId, tool, args);
  }
  const inputs = { ".json": JSON.stringify(args) };
  if (inDesktopFrame(args)) {
    return driverScript(api, sandboxId, inputs, (base) =>
      [scaleCommand(base), driverCall(tool, base)].join(" && ")
    );
  }
  if (WINDOW_SCREENSHOT_TOOLS.has(tool)) {
    return driverScript(api, sandboxId, inputs, (base) =>
      [CAP_WINDOW_IMAGES, driverCall(tool, base)].join("; ")
    );
  }
  return callDriver(api, sandboxId, tool, args);
}

function keyboard(
  api: BoatApi,
  sandboxId: string,
  tool: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  const built = keyboardCommand(tool, args);
  if ("problem" in built) {
    return Promise.resolve(errorResult(built.problem));
  }
  return driverScript(
    api,
    sandboxId,
    {
      ".txt": typeof args.text === "string" ? args.text : "",
      ".click.json": JSON.stringify(clickArgs(args)),
    },
    built.command
  );
}

async function desktopScreenshot(
  api: BoatApi,
  sandboxId: string
): Promise<CallToolResult> {
  const ran = await runScript(api, sandboxId, {}, desktopScreenshotCommand, [
    ".out",
    ".jpg",
  ]);
  if (!ran.ok) {
    return ran.result;
  }
  const [output = "", image = ""] = ran.files;
  if (ran.exitCode !== 0 || !image) {
    return driverResult(ran.exitCode === 0 ? 1 : ran.exitCode, output);
  }
  const screen = JSON.parse(output) as {
    screen_width: number;
    screen_height: number;
  };
  const scale = Math.min(DESKTOP_IMAGE_WIDTH / screen.screen_width, 1);
  const width = Math.round(screen.screen_width * scale);
  const height = Math.round(screen.screen_height * scale);
  return {
    content: [
      { type: "image", data: image, mimeType: "image/jpeg" },
      {
        type: "text",
        text: JSON.stringify({
          imageWidth: width,
          imageHeight: height,
          screenWidth: screen.screen_width,
          screenHeight: screen.screen_height,
          coordinates: `Pass x, y in this image's pixels with scope: "desktop"; the server scales them to the screen.`,
        }),
      },
    ],
  };
}

/**
 * Runs one driver tool. Arguments go in and output comes back through temporary files, so typed
 * text, clipboard contents, and screenshots never appear in the command line or output that boat
 * keeps in the sandbox's command history.
 */
export function callDriver(
  api: BoatApi,
  sandboxId: string,
  tool: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  return driverScript(
    api,
    sandboxId,
    { ".json": JSON.stringify(args) },
    (base) => driverCall(tool, base)
  );
}

/** Runs a command whose output is the driver's answer, and turns that into a tool result. */
async function driverScript(
  api: BoatApi,
  sandboxId: string,
  inputs: Record<string, string>,
  command: (base: string) => string
): Promise<CallToolResult> {
  const ran = await runScript(
    api,
    sandboxId,
    inputs,
    (base) => `{ ${command(base)}; } > ${base}.out 2>&1`,
    [".out"]
  );
  return ran.ok ? driverResult(ran.exitCode, ran.files[0] ?? "") : ran.result;
}

/** Turns a driver call's exit code and output into a tool result, lifting base64 images into image blocks. */
export function driverResult(exitCode: number, output: string): CallToolResult {
  if (exitCode !== 0) {
    return errorResult(
      `The desktop driver failed (exit ${exitCode}): ${output.trim()}`
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(output);
  } catch {
    return { content: [{ type: "text", text: output }] };
  }
  const refusal = refusalOf(parsed);
  if (refusal) {
    return errorResult(refusal);
  }
  const images: ContentBlock[] = [];
  const rest = liftImages(parsed, images);
  return { content: [...images, { type: "text", text: JSON.stringify(rest) }] };
}

/** The driver answers a refused action with `{ code, detail?, suggestion? }` and exit code 0. */
function refusalOf(parsed: unknown): string | undefined {
  if (typeof parsed !== "object" || parsed === null) {
    return undefined;
  }
  const { code, detail, suggestion } = parsed as Record<string, unknown>;
  if (typeof code !== "string") {
    return undefined;
  }
  return [`The desktop driver refused the action: ${code}.`, detail, suggestion]
    .filter((part) => typeof part === "string" && part !== "")
    .join(" ");
}

function withSandboxId(schema: Record<string, unknown>): JsonObjectSchema {
  const required = Array.isArray(schema.required)
    ? (schema.required as string[])
    : [];
  const properties = (schema.properties ??
    {}) as JsonObjectSchema["properties"];
  return {
    ...schema,
    type: "object",
    properties: { sandboxId: SANDBOX_ID, ...properties },
    required: ["sandboxId", ...required],
  };
}

/**
 * Prepares a driver schema for MCP clients: drops formats such as uint64 that JSON Schema
 * validators do not know, and drops `*_out_file` options, which write files on the sandbox from
 * tools the driver marks read-only and would bypass the read-only mode.
 */
function cleanSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(cleanSchema);
  }
  if (typeof schema !== "object" || schema === null) {
    return schema;
  }
  return Object.fromEntries(
    Object.entries(schema)
      .filter(
        ([key, value]) =>
          !(key === "format" && CUSTOM_FORMATS.has(String(value))) &&
          !key.endsWith("_out_file")
      )
      .map(([key, value]) => [key, cleanSchema(value)])
  );
}

function liftImages(value: unknown, images: ContentBlock[]): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => liftImages(item, images));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const record = value as Record<string, unknown>;
  const kept: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(record)) {
    if (key.endsWith("_b64") && typeof field === "string") {
      images.push({
        type: "image",
        data: field,
        mimeType: imageMimeType(key, record),
      });
    } else {
      kept[key] = liftImages(field, images);
    }
  }
  return kept;
}

function imageMimeType(key: string, record: Record<string, unknown>): string {
  const prefix = key.replace(/_(?:png|jpeg|jpg)?_?b64$/u, "");
  const declared = record[`${prefix}_mime_type`] ?? record.mime_type;
  if (typeof declared === "string") {
    return declared;
  }
  return key.includes("jpeg") || key.includes("jpg")
    ? "image/jpeg"
    : "image/png";
}
