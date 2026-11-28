import { serve } from "@hono/node-server";
import type { OAuthMetadata } from "@modelcontextprotocol/server";

import { allCapabilities } from "../capabilities/index.ts";
import type { HttpConfig } from "../config.ts";
import { loadBoatSkills } from "../skills.ts";
import { createHttpHandler } from "./handler.ts";
import { createBoatTokenVerifier } from "./token-verifier.ts";

export async function serveHttp(
  config: HttpConfig,
  version: string
): Promise<void> {
  const userAgent = `boat-mcp/${version}`;
  const capabilities = allCapabilities();
  const handler = createHttpHandler({
    resourceUrl: config.resourceUrl,
    authorizationServer: await fetchAuthorizationServer(config.issuer),
    scopes: config.scopes,
    verifier: createBoatTokenVerifier({
      apiUrl: config.apiUrl,
      userAgent,
      cacheMs: config.tokenCacheMs,
    }),
    apiUrl: config.apiUrl,
    capabilities,
    skills: await loadBoatSkills(capabilities),
    presentation: { mode: config.mode, selection: config.selection },
    version,
  });
  serve(
    { fetch: handler, hostname: config.host, port: config.port },
    ({ port }) => {
      console.error(
        `boat-mcp ${version} serving ${config.resourceUrl.href} on port ${port}`
      );
    }
  );
}

async function fetchAuthorizationServer(
  issuer: string
): Promise<OAuthMetadata> {
  const url = new URL("/.well-known/oauth-authorization-server", issuer);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`GET ${url.href} returned ${response.status}`);
  }
  return (await response.json()) as OAuthMetadata;
}
