import type { McpServer, RegisteredTool } from "@modelcontextprotocol/server";

import type { BoatApi } from "../boat-api.ts";
import { operation } from "../capabilities/api.ts";
import { callDriver } from "../capabilities/computer.ts";
import { errorResult, jsonResult } from "../capabilities/result.ts";
import { DESKTOP_UI } from "../capabilities/workflows.ts";
import { inputSchemaFor } from "../modes/schemas.ts";

const MIME_TYPE = "text/html;profile=mcp-app";

/** The tool the view calls for its buttons. Hosts hide it from the model. */
const VIEW_TOOL = "desktop_view_action";

const VIEW_INPUT = {
  type: "object",
  properties: {
    sandboxId: { type: "string" },
    action: { type: "string", enum: ["screenshot", "stop"] },
  },
  required: ["sandboxId", "action"],
} as const;

// The view frames show_desktop's live URL and adds a small toolbar. It speaks the MCP Apps
// postMessage protocol (2026-01-26) directly, so it loads no script from a CDN. Every control
// appears only when the host says it supports it.
const HTML = String.raw`<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
  :root {
    --bg: var(--color-background-primary, light-dark(#ffffff, #171717));
    --fg: var(--color-text-primary, light-dark(#171717, #ededed));
    --muted: var(--color-text-secondary, light-dark(#666666, #a1a1a1));
    --line: var(--color-border-primary, light-dark(#e5e5e5, #2e2e2e));
    --hover: var(--color-background-secondary, light-dark(#f5f5f5, #232323));
    --danger: light-dark(#c62828, #ff6b6b);
    --ok: light-dark(#1a7f37, #3fb950);
    color-scheme: light dark;
  }
  :root[data-theme="light"] { color-scheme: light; }
  :root[data-theme="dark"] { color-scheme: dark; }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  html, body { margin: 0; background: transparent; color: var(--fg); font: 12px/1.4 var(--font-sans, system-ui, -apple-system, sans-serif); }
  .bar { display: flex; align-items: center; gap: 8px; height: 36px; padding: 0 4px 0 8px; }
  .title { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: var(--muted); flex: none; }
  .dot.live { background: var(--ok); }
  .name { font-weight: 500; white-space: nowrap; }
  .id { color: var(--muted); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .actions { display: flex; gap: 2px; flex: none; }
  button { display: inline-flex; align-items: center; gap: 5px; height: 26px; padding: 0 8px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); font: inherit; cursor: pointer; }
  button:hover { background: var(--hover); color: var(--fg); }
  button:focus-visible { outline: 2px solid var(--fg); outline-offset: 1px; }
  button:disabled { opacity: .5; cursor: default; }
  button.danger.armed { color: var(--danger); }
  button svg { width: 14px; height: 14px; flex: none; }
  .stage { position: relative; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; background: #111; aspect-ratio: 16 / 9; }
  body.fill .stage { aspect-ratio: auto; height: calc(100vh - 36px); }
  iframe { display: block; width: 100%; height: 100%; border: 0; }
  .status { position: absolute; inset: 0; display: grid; place-items: center; color: #a1a1a1; font-size: 13px; text-align: center; padding: 16px; }
  .toast { position: absolute; left: 50%; bottom: 10px; transform: translateX(-50%); padding: 6px 10px; border-radius: 6px; background: rgba(0,0,0,.75); color: #fff; font-size: 12px; white-space: nowrap; max-width: calc(100% - 20px); overflow: hidden; text-overflow: ellipsis; opacity: 0; transition: opacity .15s; pointer-events: none; }
  .toast.show { opacity: 1; }
  @media (max-width: 520px) { button .label { display: none; } button.armed .label { display: inline; } }
  @media (prefers-reduced-motion: reduce) { .toast { transition: none; } }
</style></head>
<body>
<div class="bar">
  <div class="title"><span class="dot" id="dot"></span><span class="name">Sandbox desktop</span><span class="id" id="sandbox"></span></div>
  <div class="actions" id="actions"></div>
</div>
<div class="stage">
  <iframe id="frame" hidden allow="clipboard-read; clipboard-write; fullscreen" title="Sandbox desktop"></iframe>
  <div class="status" id="status">Waiting for the desktop…</div>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
</div>
<script>
  const ICONS = {
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    pip: '<rect x="3" y="5" width="18" height="14" rx="2"/><rect x="12" y="11" width="7" height="6" rx="1"/>',
    expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
    shrink: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
    open: '<path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
  };
  const state = { sandboxId: null, url: null, host: {}, context: {}, nextId: 1, pending: new Map() };
  const $ = (id) => document.getElementById(id);

  function send(message) { window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*"); }
  function notify(method, params) { send({ method, params }); }
  function request(method, params) {
    const id = state.nextId++;
    send({ id, method, params });
    return new Promise((resolve, reject) => state.pending.set(id, { resolve, reject }));
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const message = event.data || {};
    if (message.id !== undefined && state.pending.has(message.id) && !message.method) {
      const { resolve, reject } = state.pending.get(message.id);
      state.pending.delete(message.id);
      message.error ? reject(new Error(message.error.message || "The host refused.")) : resolve(message.result);
      return;
    }
    switch (message.method) {
      case "ui/notifications/tool-input": return showInput(message.params);
      case "ui/notifications/tool-result": return showResult(message.params);
      case "ui/notifications/host-context-changed": return applyContext(message.params);
      case "ui/resource-teardown": return send({ id: message.id, result: {} });
    }
  });

  function showInput(params) {
    const id = params && params.arguments && params.arguments.sandboxId;
    if (id) { state.sandboxId = id; $("sandbox").textContent = id; }
  }

  function showResult(result) {
    const data = (result && result.structuredContent) || {};
    if (!data.desktopUrl) {
      $("status").textContent = result && result.isError ? "The desktop did not start." : "No desktop URL.";
      return;
    }
    state.url = data.desktopUrl;
    state.sandboxId = data.sandboxId || state.sandboxId;
    $("sandbox").textContent = state.sandboxId || "";
    $("frame").src = data.desktopUrl;
    $("frame").hidden = false;
    $("status").hidden = true;
    $("dot").classList.add("live");
    renderActions();
  }

  function applyContext(context) {
    Object.assign(state.context, context);
    const { theme, styles, displayMode } = state.context;
    if (theme) document.documentElement.dataset.theme = theme;
    for (const [key, value] of Object.entries((styles && styles.variables) || {})) {
      if (value) document.documentElement.style.setProperty(key, value);
    }
    document.body.classList.toggle("fill", displayMode === "fullscreen" || displayMode === "pip");
    renderActions();
  }

  function button(icon, label, onClick, extra) {
    const node = document.createElement("button");
    node.type = "button";
    node.title = label;
    node.setAttribute("aria-label", label);
    node.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + ICONS[icon] + '</svg><span class="label">' + label + "</span>";
    if (extra) node.classList.add(extra);
    node.addEventListener("click", () => onClick(node));
    return node;
  }

  function renderActions() {
    const actions = $("actions");
    actions.replaceChildren();
    if (!state.url) return;
    const modes = state.context.availableDisplayModes || [];
    const mode = state.context.displayMode || "inline";
    const tools = Boolean(state.host.serverTools);
    if (tools && state.host.updateModelContext) actions.append(button("camera", "Share screenshot", shareScreenshot));
    if (modes.includes("pip") && mode !== "pip") actions.append(button("pip", "Pop out", () => setMode("pip")));
    if (modes.includes("fullscreen") && mode !== "fullscreen") actions.append(button("expand", "Full screen", () => setMode("fullscreen")));
    if (mode !== "inline" && modes.includes("inline")) actions.append(button("shrink", "Back to chat", () => setMode("inline")));
    if (state.host.openLinks) actions.append(button("open", "Open", () => request("ui/open-link", { url: state.url }).catch(fail)));
    if (tools) actions.append(button("stop", "Stop", stopSandbox, "danger"));
  }

  async function setMode(mode) {
    try {
      const result = await request("ui/request-display-mode", { mode });
      applyContext({ displayMode: result && result.mode });
    } catch (error) { fail(error); }
  }

  async function shareScreenshot(node) {
    node.disabled = true;
    try {
      const result = await request("tools/call", { name: "${VIEW_TOOL}", arguments: { sandboxId: state.sandboxId, action: "screenshot" } });
      if (result.isError) throw new Error("The screenshot failed.");
      const images = result.content.filter((block) => block.type === "image");
      const note = { type: "text", text: "The user shared a screenshot of the desktop of sandbox " + state.sandboxId + " at " + new Date().toISOString() + "." };
      const content = state.host.updateModelContext.image ? [note, ...images] : [note];
      await request("ui/update-model-context", { content });
      toast(state.host.updateModelContext.image ? "Screenshot shared with the model" : "This host can't share images; sent a note instead");
    } catch (error) { fail(error); } finally { node.disabled = false; }
  }

  async function stopSandbox(node) {
    if (!node.classList.contains("armed")) {
      node.classList.add("armed");
      node.querySelector(".label").textContent = "Click again to stop";
      node.setAttribute("aria-label", "Click again to stop the sandbox");
      setTimeout(() => { node.classList.remove("armed"); node.querySelector(".label").textContent = "Stop"; node.setAttribute("aria-label", "Stop"); }, 3000);
      return;
    }
    node.disabled = true;
    try {
      const result = await request("tools/call", { name: "${VIEW_TOOL}", arguments: { sandboxId: state.sandboxId, action: "stop" } });
      if (result.isError) throw new Error((result.content[0] && result.content[0].text) || "The sandbox did not stop.");
      $("frame").hidden = true;
      $("frame").src = "about:blank";
      $("status").hidden = false;
      $("status").textContent = "Sandbox stopped. Its disk is kept; resume it to continue.";
      $("dot").classList.remove("live");
      state.url = null;
      renderActions();
      if (state.host.updateModelContext) {
        request("ui/update-model-context", { content: [{ type: "text", text: "The user stopped sandbox " + state.sandboxId + " from the desktop view." }] }).catch(() => {});
      }
    } catch (error) { node.disabled = false; fail(error); }
  }

  let toastTimer;
  function toast(text) {
    $("toast").textContent = text;
    $("toast").classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $("toast").classList.remove("show"), 2500);
  }
  function fail(error) { toast(error && error.message ? error.message : "Something went wrong."); }

  new ResizeObserver(() => notify("ui/notifications/size-changed", { width: document.body.scrollWidth, height: document.body.scrollHeight })).observe(document.body);

  request("ui/initialize", {
    protocolVersion: "2026-01-26",
    appInfo: { name: "boat-desktop", version: "2" },
    appCapabilities: { availableDisplayModes: ["inline", "fullscreen", "pip"] },
  }).then((result) => {
    state.host = (result && result.hostCapabilities) || {};
    applyContext((result && result.hostContext) || {});
    notify("ui/notifications/initialized", {});
  }).catch(() => notify("ui/notifications/initialized", {}));
</script>
</body></html>`;

/**
 * Registers the ui:// resource that show_desktop's result renders in, for MCP Apps hosts, and
 * the app-only tool its buttons call. `canStop` is false in read-only mode.
 */
export function registerDesktopApp(
  server: McpServer,
  api: BoatApi,
  canStop: boolean
): RegisteredTool {
  server.registerResource(
    "desktop",
    DESKTOP_UI,
    {
      title: "Sandbox desktop",
      mimeType: MIME_TYPE,
      description: "Live view of a boat sandbox desktop.",
    },
    (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: MIME_TYPE,
          text: HTML,
          _meta: {
            ui: {
              csp: {
                frameDomains: ["https://*.on.boat.dev", "https://boat.dev"],
              },
              prefersBorder: false,
            },
          },
        },
      ],
    })
  );
  return server.registerTool(
    VIEW_TOOL,
    {
      title: "Desktop view action",
      description:
        "Used by the live desktop view's buttons: take a screenshot, or stop the sandbox.",
      inputSchema: inputSchemaFor(VIEW_INPUT),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        openWorldHint: true,
      },
      _meta: { ui: { resourceUri: DESKTOP_UI, visibility: ["app"] } },
    },
    async (input) => {
      const { sandboxId, action } = input as {
        sandboxId: string;
        action: string;
      };
      if (action === "screenshot") {
        return callDriver(api, sandboxId, "get_desktop_state", {});
      }
      if (!canStop) {
        return errorResult(
          "This server is read-only, so it cannot stop sandboxes."
        );
      }
      const stopped = await api.call(operation("stop"), { sandboxId });
      return stopped.ok
        ? jsonResult({ stopped: sandboxId })
        : errorResult(stopped.error.message);
    }
  );
}
