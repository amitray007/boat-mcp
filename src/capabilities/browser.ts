import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { CallToolResult } from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import type { JsonObjectSchema } from "../operation.ts";
import { operation } from "./api.ts";
import { driverResult } from "./computer.ts";
import { errorResult, toToolResult } from "./result.ts";
import { runScript } from "./sandbox-script.ts";
import type { Capability } from "./types.ts";

// The browser tools drive a Chrome window on the sandbox desktop through the DevTools protocol:
// a small Node script (assets/browser-agent.mjs) runs in the sandbox for each action. Clicks and
// typing are trusted browser input, elements are found by refs from a page snapshot instead of
// pixels, and the window stays visible, so show_desktop shows what the model does.

const AGENT_FILE = fileURLToPath(
  new URL("../../assets/browser-agent.mjs", import.meta.url)
);
const PROFILE = "/home/user/.config/boat-mcp-chrome";
const CHROME = [
  "google-chrome",
  "--remote-debugging-port=9222",
  `--user-data-dir=${PROFILE}`,
  "--no-first-run",
  "--no-default-browser-check",
  "--window-position=0,40",
  "--window-size=1920,1040",
  "about:blank",
].join(" ");
const EXIT_NO_AGENT = 3;
const EXIT_NO_CHROME = 4;

let agentSource: Promise<{ text: string; path: string }> | undefined;

function agent(): Promise<{ text: string; path: string }> {
  agentSource ??= readFile(AGENT_FILE, "utf-8").then((text) => ({
    text,
    path: `/tmp/boat-mcp-browser-${createHash("sha256").update(text).digest("hex").slice(0, 12)}.mjs`,
  }));
  return agentSource;
}

const SANDBOX_ID = {
  type: "string",
  description: "The sandbox whose browser to use.",
};
const REF = {
  type: "string",
  description:
    "Element ref from browser_open or browser_snapshot, such as e12.",
};
const LABEL = {
  type: "string",
  description:
    "Instead of ref: visible text or label of the element, such as Submit order.",
};
const POINT = {
  type: "object",
  properties: { x: { type: "number" }, y: { type: "number" } },
  required: ["x", "y"],
};

const PAGE_RESULT =
  '{ url: string; title: string; elements: string /* one line per element: [ref] role "name" */; text: string; textTruncated: boolean }';
const PAGE_OPTIONS = {
  find: {
    type: "string",
    description: "Only list elements whose line contains this text.",
  },
  maxText: {
    type: "integer",
    description:
      "Characters of page text to return. Default: 3000. Use 0 when you only need the elements.",
  },
};

const ACTION_RESULT = "{ url: string; title: string; navigated: boolean }";

interface BrowserTool {
  action: string;
  title: string;
  description: string;
  properties: Record<string, unknown>;
  required?: string[];
  returns: string;
  readOnly?: boolean;
}

const TOOLS: BrowserTool[] = [
  {
    action: "open",
    title: "Open a page in the browser",
    description:
      "Open a URL in Chrome on the sandbox desktop and return the page: its text and a list of the elements you can click or type into, each with a ref such as e12. Starts Chrome the first time. Use the refs with browser_click, browser_type, and browser_select.",
    properties: {
      url: { type: "string", description: "The URL to open." },
      newTab: {
        type: "boolean",
        description: "Open it in a new tab instead of the current one.",
      },
      ...PAGE_OPTIONS,
    },
    required: ["url"],
    returns: PAGE_RESULT,
  },
  {
    action: "snapshot",
    title: "Read the current page",
    description:
      "Return the current page's text and its clickable and typeable elements with refs. Take a new snapshot after the page changes; old refs may no longer exist.",
    properties: PAGE_OPTIONS,
    returns: PAGE_RESULT,
    readOnly: true,
  },
  {
    action: "click",
    title: "Click an element",
    description:
      "Click an element of the page by ref, or by its visible label. Returns the page's URL and title, and whether the click opened another page.",
    properties: { ref: REF, label: LABEL },
    returns: ACTION_RESULT,
  },
  {
    action: "type",
    title: "Type into a field",
    description:
      "Click a text field by ref or label, replace its contents with text, and optionally press Enter.",
    properties: {
      ref: REF,
      label: LABEL,
      text: { type: "string", description: "The text to type." },
      submit: { type: "boolean", description: "Press Enter afterwards." },
      clear: {
        type: "boolean",
        description: "Clear the field first. Default: true.",
      },
    },
    required: ["text"],
    returns: ACTION_RESULT,
  },
  {
    action: "select",
    title: "Choose an option",
    description:
      "Choose an option of a select element (a dropdown) by its value or visible text.",
    properties: {
      ref: REF,
      value: { type: "string", description: "Option value or text." },
    },
    required: ["ref", "value"],
    returns: "{ selected: string }",
  },
  {
    action: "press",
    title: "Press a key",
    description:
      "Press a key in the page, such as Enter, Tab, Escape, or ArrowDown, optionally with modifiers. Pass ref or label to focus an element first.",
    properties: {
      key: { type: "string", description: "Key name, such as Enter." },
      modifiers: {
        type: "array",
        items: { type: "string", enum: ["ctrl", "shift", "alt", "meta"] },
      },
      ref: REF,
      label: LABEL,
    },
    required: ["key"],
    returns: ACTION_RESULT,
  },
  {
    action: "wait",
    title: "Wait for the page",
    description:
      "Wait until the page shows some text or matches a CSS selector, up to 60 seconds. Use it instead of a fixed sleep after an action that loads something.",
    properties: {
      text: { type: "string", description: "Text to wait for." },
      selector: { type: "string", description: "CSS selector to wait for." },
      timeoutMs: {
        type: "integer",
        description: "Longest wait. Default: 10000.",
      },
    },
    returns: "{ found: boolean; waitedMs: number; url?: string }",
    readOnly: true,
  },
  {
    action: "eval",
    title: "Run JavaScript in the page",
    description:
      "Run a JavaScript expression in the page and return its value as JSON. Promises are awaited. Use it to read data the snapshot does not show.",
    properties: {
      expression: { type: "string", description: "A JavaScript expression." },
    },
    required: ["expression"],
    returns: "{ value: unknown }",
  },
  {
    action: "screenshot",
    title: "Screenshot the page",
    description:
      "Take a screenshot of the page's visible area. Its pixels are the coordinates browser_drag uses. A snapshot is cheaper when you only need text or elements.",
    properties: {},
    returns: "{ width: number; height: number } plus the image",
    readOnly: true,
  },
  {
    action: "drag",
    title: "Drag the mouse",
    description:
      "Press the mouse at one point, move to another, and release, such as to draw on a canvas or move a slider. With ref, the points are relative to that element's top-left corner (canvases show their box in the snapshot); without it, they are pixels of the browser_screenshot image.",
    properties: {
      ref: REF,
      from: POINT,
      to: POINT,
      steps: {
        type: "integer",
        description: "Mouse moves along the way. Default: 20.",
      },
    },
    required: ["from", "to"],
    returns: "{ dragged: { from: { x, y }; to: { x, y } } }",
  },
];

export function browserCapabilities(): Capability[] {
  return TOOLS.map((tool) => ({
    name: `browser_${tool.action}`,
    title: tool.title,
    description: tool.description,
    toolset: "browser",
    inputSchema: {
      type: "object",
      properties: { sandboxId: SANDBOX_ID, ...tool.properties },
      required: ["sandboxId", ...(tool.required ?? [])],
    } as JsonObjectSchema,
    returns: tool.returns,
    annotations: {
      readOnlyHint: tool.readOnly === true,
      destructiveHint: false,
      openWorldHint: true,
    },
    run: ({ api }, input) => {
      const { sandboxId, ...args } = input;
      return runBrowser(api, String(sandboxId), {
        ...args,
        action: tool.action,
      });
    },
  }));
}

/** Runs one action; uploads the agent script or starts Chrome when the first try says so. */
async function runBrowser(
  api: BoatApi,
  sandboxId: string,
  args: Record<string, unknown>
): Promise<CallToolResult> {
  const { path } = await agent();
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each retry depends on the last attempt's exit code
    const ran = await runScript(
      api,
      sandboxId,
      { ".json": JSON.stringify(args) },
      (base) =>
        `{ [ -f ${path} ] || exit ${EXIT_NO_AGENT}; node ${path} ${base}.json; } > ${base}.out 2>&1`,
      [".out"]
    );
    if (!ran.ok) {
      return ran.result;
    }
    const [output = ""] = ran.files;
    if (ran.exitCode === EXIT_NO_AGENT) {
      // oxlint-disable-next-line no-await-in-loop -- see above
      const uploaded = await uploadAgent(api, sandboxId);
      if (uploaded) {
        return uploaded;
      }
    } else if (ran.exitCode === EXIT_NO_CHROME) {
      // oxlint-disable-next-line no-await-in-loop -- see above
      const started = await startChrome(api, sandboxId);
      if (started) {
        return started;
      }
    } else {
      return browserResult(ran.exitCode, output);
    }
  }
  return errorResult("Chrome did not start on the sandbox desktop.");
}

function browserResult(exitCode: number, output: string): CallToolResult {
  if (exitCode === 0) {
    return driverResult(0, output);
  }
  let message = output.trim();
  try {
    message = String((JSON.parse(output) as { error?: unknown }).error);
  } catch {
    // Not JSON: Node itself failed; the raw output says why.
  }
  return errorResult(`The browser action failed: ${message}`);
}

async function uploadAgent(
  api: BoatApi,
  sandboxId: string
): Promise<CallToolResult | undefined> {
  const { text, path } = await agent();
  const written = await api.call(operation("writeFile"), {
    sandboxId,
    path,
    content: text,
  });
  return written.ok ? undefined : toToolResult(written);
}

/** Starts Chrome with a debugging port as a detached command, so it outlives this call. */
async function startChrome(
  api: BoatApi,
  sandboxId: string
): Promise<CallToolResult | undefined> {
  const launched = await api.call(operation("command"), {
    sandboxId,
    // A new sandbox's desktop can take a minute to come up; wait for its X server first.
    command: `for i in $(seq 1 240); do [ -S /tmp/.X11-unix/X0 ] && break; sleep 0.25; done; export DISPLAY=\${DISPLAY:-:0}; exec ${CHROME}`,
    detached: true,
  });
  if (!launched.ok) {
    return toToolResult(launched);
  }
  const ready = await api.call(operation("command"), {
    sandboxId,
    command:
      "for i in $(seq 1 360); do curl -sf http://127.0.0.1:9222/json/version > /dev/null && exit 0; sleep 0.25; done; exit 1",
    timeoutSeconds: 120,
  });
  if (!ready.ok) {
    return toToolResult(ready);
  }
  return undefined;
}
