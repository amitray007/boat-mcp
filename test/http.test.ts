import type { OAuthMetadata } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";

import { allCapabilities } from "../src/capabilities/index.ts";
import { createHttpHandler } from "../src/http/handler.ts";
import { createBoatTokenVerifier } from "../src/http/token-verifier.ts";

const RESOURCE = new URL("https://mcp.example.test/mcp");
const AUTHORIZATION_SERVER: OAuthMetadata = {
  issuer: "https://auth.example.test",
  authorization_endpoint: "https://auth.example.test/authorize",
  token_endpoint: "https://auth.example.test/token",
  response_types_supported: ["code"],
  scopes_supported: ["sandbox.read", "exec"],
};
const VALID_TOKEN = "boat_valid";

describe(createHttpHandler, () => {
  it("publishes protected resource metadata that names boat's authorization server", async () => {
    const response = await handle(
      new Request(
        "https://mcp.example.test/.well-known/oauth-protected-resource/mcp",
        { headers: { host: RESOURCE.host } }
      )
    );
    expect(response.status).toBe(200);
    const metadata = (await response.json()) as Record<string, unknown>;
    expect(metadata.resource).toBe("https://mcp.example.test/mcp");
    expect(metadata.scopes_supported).toStrictEqual(["sandbox.read", "exec"]);
    expect(metadata.authorization_servers).toStrictEqual([
      "https://auth.example.test",
    ]);
  });

  it("answers a request without a token with 401 and the metadata URL", async () => {
    const response = await handle(mcpRequest(undefined));
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toContain(
      'resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp"'
    );
  });

  it("answers a token that boat rejects with 401", async () => {
    const response = await handle(mcpRequest("boat_revoked"));
    expect(response.status).toBe(401);
  });

  it("serves MCP to a token that boat accepts", async () => {
    const response = await handle(mcpRequest(VALID_TOKEN));
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('"name":"boat-mcp"');
  });

  it("rejects a Host header that is not the public URL's host", async () => {
    const request = new Request("https://other.example.test/mcp", {
      method: "POST",
    });
    const response = await handle(request);
    expect(response.status).toBe(403);
  });
});

describe(createBoatTokenVerifier, () => {
  it("asks boat once per token inside the cache window", async () => {
    const boat = fakeBoat();
    const verifier = createBoatTokenVerifier({
      apiUrl: "https://boat.test/api/v1",
      userAgent: "test",
      cacheMs: 60_000,
      now: () => 1_000_000,
      fetch: boat.fetch,
    });
    await verifier.verifyAccessToken(VALID_TOKEN);
    const info = await verifier.verifyAccessToken(VALID_TOKEN);
    expect(boat.calls()).toBe(1);
    expect(info.expiresAt).toBe(1060);
  });

  it("asks boat again after the cache window", async () => {
    const boat = fakeBoat();
    let clock = 0;
    const verifier = createBoatTokenVerifier({
      apiUrl: "https://boat.test/api/v1",
      userAgent: "test",
      cacheMs: 1000,
      now: () => clock,
      fetch: boat.fetch,
    });
    await verifier.verifyAccessToken(VALID_TOKEN);
    clock = 1001;
    await verifier.verifyAccessToken(VALID_TOKEN);
    expect(boat.calls()).toBe(2);
  });
});

function handle(request: Request): Promise<Response> {
  const handler = createHttpHandler({
    resourceUrl: RESOURCE,
    authorizationServer: AUTHORIZATION_SERVER,
    verifier: createBoatTokenVerifier({
      apiUrl: "https://boat.test/api/v1",
      userAgent: "test",
      cacheMs: 60_000,
      fetch: fakeBoat().fetch,
    }),
    apiUrl: "https://boat.test/api/v1",
    scopes: ["sandbox.read", "exec"],
    capabilities: allCapabilities(),
    presentation: {
      mode: "tools",
      selection: {
        toolsets: ["account"],
        allowed: ["account"],
        readOnly: false,
      },
    },
    version: "0.0.0-test",
  });
  return handler(request);
}

function mcpRequest(token: string | undefined): Request {
  return new Request(RESOURCE, {
    method: "POST",
    headers: {
      host: RESOURCE.host,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "test", version: "0" },
      },
    }),
  });
}

/** Stands in for boat's GET /caller-address: accepts VALID_TOKEN, rejects anything else. */
function fakeBoat(): { fetch: typeof fetch; calls: () => number } {
  let count = 0;
  return {
    calls: () => count,
    fetch: (_url, init) => {
      count += 1;
      const auth = new Headers(init?.headers).get("authorization");
      return Promise.resolve(
        auth === `Bearer ${VALID_TOKEN}`
          ? Response.json({ ok: true, address: "192.0.2.1" })
          : Response.json({ ok: false, code: "unauthorized" }, { status: 401 })
      );
    },
  };
}
