import { describe, expect, it } from "vitest";

import { INPUT_TYPE, RESULT_TYPE, typeText } from "../src/modes/signature.ts";

describe(typeText, () => {
  it("lists required properties first, with descriptions as comments", () => {
    const schema = {
      type: "object",
      properties: {
        cwd: {
          type: "string",
          description: "Working directory. Defaults to home.",
        },
        command: { type: "string" },
      },
      required: ["command"],
    };
    expect(typeText(schema, INPUT_TYPE)).toBe(
      "{ command: string; cwd?: string /* Working directory. */ }"
    );
  });

  it("collapses long enums and deep objects in results", () => {
    const schema = {
      type: "object",
      properties: {
        state: { enum: ["a", "b", "c", "d", "e"] },
        outer: {
          type: "object",
          properties: {
            inner: {
              type: "object",
              properties: {
                deep: {
                  type: "object",
                  properties: { x: { type: "integer" } },
                },
              },
            },
          },
        },
        tags: { type: "array", items: { type: ["string", "null"] } },
      },
    };
    expect(typeText(schema, RESULT_TYPE)).toBe(
      "{ state?: string; outer?: { inner?: { deep?: {...} } }; tags?: (string | null)[] }"
    );
  });

  it("ignores anyOf that only groups required fields", () => {
    const schema = {
      type: "object",
      properties: { pid: { type: "integer" } },
      anyOf: [{ required: ["pid"] }],
    };
    expect(typeText(schema, RESULT_TYPE)).toBe("{ pid?: number }");
  });
});
