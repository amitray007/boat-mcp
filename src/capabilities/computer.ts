import type {
  CallToolResult,
  ContentBlock,
} from "@modelcontextprotocol/server";

import driver from "../generated/cua-driver-tools.json" with { type: "json" };
import type { JsonObjectSchema } from "../operation.ts";
import { operation } from "./api.ts";
import { errorResult, toToolResult } from "./result.ts";
import type { Capability } from "./types.ts";

// Every boat sandbox runs the Cua Driver daemon on its desktop. These tools reach it with
// `cua-driver call` through the command API, so they act on the screen `open_desktop` streams.
const DRIVER = "/opt/ascii/cua-driver/cua-driver";
const SOCKET = "/run/ascii-cua/driver.sock";
const CUSTOM_FORMATS = new Set(["uint32", "uint64", "double"]);

/**
 * Driver tools worth offering a model, with a plain hint that helps search and the model pick
 * the right one. The rest are driver administration or deprecated.
 */
const OFFERED: Readonly<Record<string, string>> = {
  get_desktop_state: "Take a screenshot of the whole screen.",
  get_screen_size: "",
  get_cursor_position: "",
  get_accessibility_tree: "",
  list_apps: "List installed and running apps.",
  list_windows: "List open windows.",
  get_window_state: "Read one window: screenshot plus its clickable elements.",
  verify_state: "",
  zoom: "Take a close-up screenshot of part of a window.",
  launch_app: "Open an app, such as Chrome or a terminal.",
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
  hotkey: "Press a key combination, such as ctrl+c.",
  set_value: "",
  clipboard_read: "Read the clipboard.",
  clipboard_write: "Write to the clipboard.",
  get_browser_state:
    "Read the browser: tabs, page content, and clickable elements.",
  browser_prepare: "",
  browser_navigate: "Open a URL in the browser.",
  browser_click: "Click an element on a web page.",
  browser_type: "Type into a field on a web page.",
  browser_pointer: "",
  browser_dialog: "",
  browser_download: "",
  browser_set_input_files: "",
  start_recording: "Start recording the desktop actions.",
  stop_recording: "",
  get_recording_state: "",
};

interface DriverTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown> & {
    properties?: Record<string, Record<string, unknown>>;
  };
  annotations?: Capability["annotations"];
}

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
      description: `On the sandbox desktop: ${tool.description}`,
      toolset: "computer",
      inputSchema: withSandboxId(
        withoutCustomFormats(tool.inputSchema) as DriverTool["inputSchema"]
      ),
      annotations: { ...tool.annotations, openWorldHint: true },
      run: async ({ api }, input) => {
        const { sandboxId, ...args } = input;
        const result = await api.call(operation("command"), {
          sandboxId,
          command: driverCommand(tool.name, args),
          timeoutSeconds: 120,
        });
        return result.ok && result.body.kind === "json"
          ? driverResult(result.body.value)
          : toToolResult(result);
      },
    }));
}

function withSandboxId(schema: DriverTool["inputSchema"]): JsonObjectSchema {
  const required = Array.isArray(schema.required)
    ? (schema.required as string[])
    : [];
  return {
    ...schema,
    type: "object",
    properties: { sandboxId: SANDBOX_ID, ...schema.properties },
    required: ["sandboxId", ...required],
  };
}

/** The driver's schemas use formats such as uint64 that JSON Schema validators do not know. */
function withoutCustomFormats(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(withoutCustomFormats);
  }
  if (typeof schema !== "object" || schema === null) {
    return schema;
  }
  return Object.fromEntries(
    Object.entries(schema)
      .filter(
        ([key, value]) =>
          !(key === "format" && CUSTOM_FORMATS.has(String(value)))
      )
      .map(([key, value]) => [key, withoutCustomFormats(value)])
  );
}

export function driverCommand(
  tool: string,
  args: Record<string, unknown>
): string {
  return `${DRIVER} call ${tool} ${shellQuote(JSON.stringify(args))} --socket ${SOCKET}`;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Turns a finished `cua-driver call` into a tool result, lifting base64 images into image blocks. */
export function driverResult(command: unknown): CallToolResult {
  const { exitCode, stdout, stderr } = command as {
    exitCode?: number;
    stdout?: string;
    stderr?: string;
  };
  if (exitCode !== 0) {
    return errorResult(
      `The desktop driver failed (exit ${exitCode}): ${(stderr || stdout || "").trim()}`
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout ?? "");
  } catch {
    return { content: [{ type: "text", text: stdout ?? "" }] };
  }
  const images: ContentBlock[] = [];
  const rest = liftImages(parsed, images);
  return { content: [...images, { type: "text", text: JSON.stringify(rest) }] };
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
