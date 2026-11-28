import { describe, expect, it } from "vitest";

import { loadStdioConfig, presentationFor } from "../src/config.ts";
import { fileLocation } from "../src/resources.ts";

const MCP_URL = "https://mcp.example.com/mcp";

describe(presentationFor, () => {
  const narrowed = loadStdioConfig({
    BOAT_API_KEY: "k",
    BOAT_MCP_TOOLSETS: "sandboxes,files",
  });

  it("lets a connection narrow the operator's toolsets", () => {
    const presentation = presentationFor(
      new URL(`${MCP_URL}?toolsets=files&mode=search`),
      narrowed
    );
    expect(presentation.mode).toBe("search");
    expect(presentation.selection.toolsets).toStrictEqual(["files"]);
    expect(presentation.selection.allowed).toStrictEqual([
      "sandboxes",
      "files",
    ]);
  });

  it("refuses a toolset the operator did not allow", () => {
    expect(() =>
      presentationFor(new URL(`${MCP_URL}?toolsets=api_keys`), narrowed)
    ).toThrow("api_keys");
    expect(() =>
      presentationFor(new URL(`${MCP_URL}?toolsets=all`), narrowed)
    ).toThrow("does not offer");
  });

  it("allows every toolset when the operator set none", () => {
    const open = loadStdioConfig({ BOAT_API_KEY: "k" });
    const presentation = presentationFor(
      new URL(`${MCP_URL}?toolsets=computer`),
      open
    );
    expect(presentation.selection.toolsets).toStrictEqual(["computer"]);
  });
});

describe(fileLocation, () => {
  const uri = "boat://sandboxes/bx_1/files/x";

  it("decodes the path once", () => {
    expect(
      fileLocation(uri, { sandboxId: "bx_1", path: "notes/a%20b%2525.txt" })
    ).toStrictEqual({
      sandboxId: "bx_1",
      path: "notes/a b%25.txt",
    });
  });

  it("rejects a sandbox id boat could not have issued", () => {
    expect(() =>
      fileLocation(uri, { sandboxId: "bx_1/../x", path: "a" })
    ).toThrow("Expected");
    expect(() =>
      fileLocation(uri, { sandboxId: "bx_1", path: "%E0%A4" })
    ).toThrow("percent-encoding");
  });
});

describe(loadStdioConfig, () => {
  it("defaults to code mode", () => {
    expect(loadStdioConfig({ BOAT_API_KEY: "k" }).mode).toBe("code");
  });
});
