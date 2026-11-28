import type { McpServer } from "@modelcontextprotocol/server";

import { DESKTOP_UI } from "../capabilities/workflows.ts";

const MIME_TYPE = "text/html;profile=mcp-app";

// The view waits for show_desktop's result and frames the live desktop URL. It speaks the
// MCP Apps postMessage protocol directly, so it needs no script from a CDN.
const HTML = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
  html, body { margin: 0; font: 13px system-ui, sans-serif; color: #444; background: transparent; }
  #frame { display: none; width: 100%; aspect-ratio: 16 / 9; border: 0; border-radius: 8px; background: #111; }
  #status { padding: 12px; }
</style></head>
<body>
<div id="status">Waiting for the desktop…</div>
<iframe id="frame" allow="clipboard-read; clipboard-write; fullscreen" title="Sandbox desktop"></iframe>
<script>
  const post = (message) => window.parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  const show = (result) => {
    const url = result && result.structuredContent && result.structuredContent.desktopUrl;
    if (!url) return;
    const frame = document.getElementById("frame");
    frame.src = url;
    frame.style.display = "block";
    document.getElementById("status").textContent = "";
    post({ method: "ui/notifications/size-changed", params: { width: document.body.scrollWidth, height: document.body.scrollHeight } });
  };
  window.addEventListener("message", (event) => {
    if (event.source !== window.parent) return;
    const message = event.data || {};
    if (message.id === 1 && message.result) post({ method: "ui/notifications/initialized", params: {} });
    if (message.method === "ui/notifications/tool-result") show(message.params);
  });
  post({ id: 1, method: "ui/initialize", params: {
    protocolVersion: "2026-01-26",
    appCapabilities: { availableDisplayModes: ["inline"] },
    appInfo: { name: "boat-desktop", version: "1" }
  } });
</script>
</body></html>`;

/** Registers the ui:// resource that show_desktop's result renders in, for MCP Apps hosts. */
export function registerDesktopApp(server: McpServer): void {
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
}
