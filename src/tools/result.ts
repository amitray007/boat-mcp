import type { CallToolResult } from "@modelcontextprotocol/server";

import type { ApiResult } from "../boat-api.ts";

export function toToolResult(result: ApiResult): CallToolResult {
  if (!result.ok) {
    const retry =
      result.error.retryable === undefined
        ? ""
        : ` (retryable: ${result.error.retryable})`;
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: `boat returned ${result.status} ${result.error.code}: ${result.error.message}${retry}`,
        },
      ],
    };
  }
  const { body } = result;
  switch (body.kind) {
    case "json": {
      return { content: [{ type: "text", text: JSON.stringify(body.value) }] };
    }
    case "text": {
      return { content: [{ type: "text", text: body.value }] };
    }
    case "binary": {
      return {
        content: [
          body.mimeType.startsWith("image/")
            ? { type: "image", data: body.base64, mimeType: body.mimeType }
            : {
                type: "resource",
                resource: {
                  uri: "boat://response",
                  mimeType: body.mimeType,
                  blob: body.base64,
                },
              },
        ],
      };
    }
    case "empty": {
      return {
        content: [{ type: "text", text: `Done (HTTP ${result.status}).` }],
      };
    }
    default: {
      return body satisfies never;
    }
  }
}
