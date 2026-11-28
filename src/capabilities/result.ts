import type {
  CallToolResult,
  ContentBlock,
} from "@modelcontextprotocol/server";

import type { ApiResult } from "../boat-api.ts";

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

export function toToolResult(result: ApiResult): CallToolResult {
  if (!result.ok) {
    return errorResult(
      `boat returned ${result.status} ${result.error.code}: ${result.error.message}${retryNote(result.error.retryable)}`
    );
  }
  const { body } = result;
  switch (body.kind) {
    case "json": {
      return jsonResult(body.value);
    }
    case "text": {
      return { content: [{ type: "text", text: body.value }] };
    }
    case "binary": {
      return { content: [binaryBlock(body.base64, body.mimeType)] };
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

/**
 * A JSON value as a tool result. Null fields are dropped to save the model's context, and an
 * image file read in base64 becomes an image block the model can see.
 */
export function jsonResult(value: unknown): CallToolResult {
  const image = imageFileContent(value);
  if (image) {
    return {
      content: [
        image,
        { type: "text", text: JSON.stringify(withoutField(value, "content")) },
      ],
    };
  }
  return {
    content: [{ type: "text", text: JSON.stringify(pruneNulls(value)) }],
  };
}

export function errorResult(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] };
}

function retryNote(retryable: boolean | undefined): string {
  return retryable === undefined ? "" : ` (retryable: ${retryable})`;
}

function binaryBlock(base64: string, mimeType: string): ContentBlock {
  return mimeType.startsWith("image/")
    ? { type: "image", data: base64, mimeType }
    : {
        type: "resource",
        resource: { uri: "boat://response", mimeType, blob: base64 },
      };
}

function imageFileContent(value: unknown): ContentBlock | undefined {
  if (
    !isRecord(value) ||
    value.encoding !== "base64" ||
    typeof value.content !== "string"
  ) {
    return undefined;
  }
  const extension =
    String(value.path ?? "")
      .split(".")
      .pop()
      ?.toLowerCase() ?? "";
  const mimeType = IMAGE_TYPES[extension];
  return mimeType
    ? { type: "image", data: value.content, mimeType }
    : undefined;
}

function pruneNulls(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(pruneNulls);
  }
  if (!isRecord(value)) {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, field]) => field !== null && field !== undefined)
      .map(([key, field]) => [key, pruneNulls(field)])
  );
}

function withoutField(value: unknown, field: string): unknown {
  return isRecord(value) ? pruneNulls({ ...value, [field]: undefined }) : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The id of the sandbox in a create or fork response. */
export function sandboxIdOf(result: ApiResult): string | undefined {
  if (!result.ok || result.body.kind !== "json") {
    return undefined;
  }
  return (result.body.value as { sandbox?: { id?: string } }).sandbox?.id;
}
