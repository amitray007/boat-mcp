import {
  ResourceNotFoundError,
  ResourceTemplate,
} from "@modelcontextprotocol/server";
import type { McpServer } from "@modelcontextprotocol/server";

import type { BoatApi } from "./boat-api.ts";
import { operation } from "./capabilities/api.ts";

const FILE_TEMPLATE = "boat://sandboxes/{sandboxId}/files/{+path}";
const SANDBOX_ID = /^[\w-]+$/u;

/** Exposes sandbox files as resources, so clients can attach a file without a tool call. */
export function registerFileResources(server: McpServer, api: BoatApi): void {
  server.registerResource(
    "sandbox-file",
    new ResourceTemplate(FILE_TEMPLATE, { list: undefined }),
    {
      title: "Sandbox file",
      description:
        "A file in a boat sandbox, up to 5 MiB. The path is relative to the sandbox's working directory; start it with / for an absolute path.",
    },
    async (uri, variables) => {
      const { sandboxId, path } = fileLocation(uri.href, variables);
      const result = await api.call(operation("readFile"), {
        sandboxId,
        path,
        encoding: "base64",
      });
      if (!result.ok) {
        if (result.status === 404) {
          throw new ResourceNotFoundError(uri.href, result.error.message);
        }
        throw new Error(result.error.message);
      }
      if (result.body.kind !== "json") {
        throw new Error("Unexpected response from boat.");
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

/** The template match is still percent-encoded; decode it once and reject what boat can't name. */
export function fileLocation(
  uri: string,
  variables: Record<string, string | string[]>
): { sandboxId: string; path: string } {
  const sandboxId = String(variables.sandboxId);
  let path: string;
  try {
    path = decodeURIComponent(String(variables.path));
  } catch {
    throw new ResourceNotFoundError(
      uri,
      "The file path is not valid percent-encoding."
    );
  }
  if (!SANDBOX_ID.test(sandboxId) || path === "") {
    throw new ResourceNotFoundError(
      uri,
      "Expected boat://sandboxes/<sandbox id>/files/<path>."
    );
  }
  return { sandboxId, path };
}
