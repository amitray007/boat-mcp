import { ResourceTemplate } from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";

import type { BoatApi } from "./boat-api.ts";
import { operation } from "./capabilities/api.ts";

const FILE_TEMPLATE = "boat://sandboxes/{sandboxId}/files/{+path}";

/** Exposes sandbox files as resources, so clients can attach a file without a tool call. */
export function registerFileResources(server: McpServer, api: BoatApi): void {
  server.registerResource(
    "sandbox-file",
    new ResourceTemplate(FILE_TEMPLATE, { list: undefined }),
    {
      title: "Sandbox file",
      description: "A file in a boat sandbox, up to 5 MiB.",
    },
    async (uri, { sandboxId, path }) => {
      const result = await api.call(operation("readFile"), {
        sandboxId: String(sandboxId),
        path: String(path),
        encoding: "base64",
      });
      if (!result.ok || result.body.kind !== "json") {
        throw new Error(
          result.ok ? "Unexpected response from boat." : result.error.message
        );
      }
      const { content } = result.body.value as { content: string };
      return {
        contents: [
          {
            uri: uri.href,
            blob: content,
            mimeType: "application/octet-stream",
          },
        ],
      };
    }
  );
}
