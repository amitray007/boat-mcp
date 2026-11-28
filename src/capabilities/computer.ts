import { randomUUID } from "node:crypto";

import type {
  CallToolResult,
  ContentBlock,
} from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import driver from "../generated/cua-driver-tools.json" with { type: "json" };
import type { JsonObjectSchema } from "../operation.ts";
import { operation } from "./api.ts";
import { errorResult, toToolResult } from "./result.ts";
import type { Capability } from "./types.ts";

// Every boat sandbox runs the Cua Driver daemon on its desktop. These tools reach it with
// `cua-driver call` through the command API, so they act on the screen `show_desktop` streams.
const DRIVER = "/opt/ascii/cua-driver/cua-driver";
const SOCKET = "/run/ascii-cua/driver.sock";
const CUSTOM_FORMATS = new Set(["uint32", "uint64", "double"]);

/**
 * Driver tools worth offering a model, with a plain hint that helps search and the model pick
 * the right one. The rest are driver administration or deprecated. The browser_* tools are left
 * out: they need an accessibility bus and a consent grant that boat sandboxes do not have, so
 * they always refuse. read_web_page and the desktop tools cover the browser instead.
 */
const OFFERED: Readonly<Record<string, string>> = {
  get_desktop_state:
    "Take a screenshot of the whole screen. To read a web page's text, read_web_page is cheaper.",
  get_screen_size: "",
  get_cursor_position: "",
  get_accessibility_tree: "",
  list_apps: "List installed and running apps.",
  list_windows: "List open windows.",
  get_window_state: "Read one window: screenshot plus its clickable elements.",
  verify_state: "",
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
  hotkey: "Press a key combination, such as ctrl+c.",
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
      description: `On the sandbox desktop: ${tool.description}`,
      toolset: "computer",
      inputSchema: withSandboxId(
        cleanSchema(tool.inputSchema) as Record<string, unknown>
      ),
      returns: DRIVER_RESULT,
      annotations: { ...tool.annotations, openWorldHint: true },
      run: ({ api }, input) => {
        const { sandboxId, ...args } = input;
        return callDriver(api, String(sandboxId), tool.name, args);
      },
    }));
}

/**
 * Runs one driver tool. Arguments go in and output comes back through temporary files, so typed
 * text, clipboard contents, and screenshots never appear in the command line or output that boat
 * keeps in the sandbox's command history.
 */
export async function callDriver(
  api: BoatApi,
  sandboxId: string,
  tool: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  const base = `/tmp/boat-mcp-${randomUUID()}`;
  const written = await api.call(operation("writeFile"), {
    sandboxId,
    path: `${base}.json`,
    content: JSON.stringify(args),
  });
  if (!written.ok) {
    return toToolResult(written);
  }
  const ran = await api.call(operation("command"), {
    sandboxId,
    command: driverCommand(tool, base),
    timeoutSeconds: 120,
  });
  if (!ran.ok || ran.body.kind !== "json") {
    return toToolResult(ran);
  }
  const output = await api.call(operation("readFile"), {
    sandboxId,
    path: `${base}.out`,
  });
  await api.call(operation("deleteFile"), { sandboxId, path: `${base}.out` });
  if (!output.ok || output.body.kind !== "json") {
    return toToolResult(output);
  }
  const { exitCode } = ran.body.value as { exitCode?: number };
  const { content } = output.body.value as { content?: string };
  return driverResult(exitCode ?? -1, content ?? "");
}

/** The shell command for one driver call. It holds only the tool name and temporary paths. */
export function driverCommand(tool: string, base: string): string {
  return `${DRIVER} call ${tool} "$(cat ${base}.json)" --socket ${SOCKET} > ${base}.out 2>&1; status=$?; rm -f ${base}.json; exit $status`;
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
  const images: ContentBlock[] = [];
  const rest = liftImages(parsed, images);
  return { content: [...images, { type: "text", text: JSON.stringify(rest) }] };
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
