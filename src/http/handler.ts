import {
  createMcpHandler,
  getOAuthProtectedResourceMetadataUrl,
  hostHeaderValidationResponse,
  oauthMetadataResponse,
  requireBearerAuth,
} from "@modelcontextprotocol/server";
import type {
  OAuthMetadata,
  OAuthTokenVerifier,
} from "@modelcontextprotocol/server";

import { createBoatApi } from "../boat-api.ts";
import type { Capability } from "../capabilities/types.ts";
import { presentationFor } from "../config.ts";
import type { Presentation } from "../config.ts";
import { createServer } from "../server.ts";
import type { SkillLibrary } from "../skills.ts";

export interface HttpHandlerOptions {
  /** Public URL of the MCP endpoint, such as https://mcp.example.com/mcp. It is the OAuth resource identifier. */
  resourceUrl: URL;
  /** RFC 8414 metadata of the authorization server that issues boat tokens. */
  authorizationServer: OAuthMetadata;
  verifier: OAuthTokenVerifier;
  /** Scopes advertised to clients, which request them at sign-in. */
  scopes: string[];
  apiUrl: string;
  capabilities: readonly Capability[];
  skills?: SkillLibrary;
  /** Default mode and toolsets; a connection can override them with URL query parameters. */
  presentation: Presentation;
  version: string;
}

/**
 * A web-standard fetch handler for the Streamable HTTP transport. It acts as an OAuth resource
 * server: it publishes RFC 9728 metadata that points clients at boat's authorization server,
 * accepts boat bearer tokens, and serves each request from a fresh server bound to that token.
 * It stores nothing between requests.
 */
export function createHttpHandler(
  options: HttpHandlerOptions
): (request: Request) => Promise<Response> {
  const metadataOptions = {
    oauthMetadata: options.authorizationServer,
    resourceServerUrl: options.resourceUrl,
    resourceName: "boat",
    scopesSupported: options.scopes,
  };
  const authenticate = requireBearerAuth({
    verifier: options.verifier,
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(
      options.resourceUrl
    ),
  });
  const mcp = createMcpHandler(({ authInfo, requestInfo }) =>
    createServer({
      api: createBoatApi({
        baseUrl: options.apiUrl,
        token: authInfo?.token ?? "",
        userAgent: `boat-mcp/${options.version}`,
      }),
      capabilities: options.capabilities,
      skills: options.skills,
      ...presentationFor(
        new URL(requestInfo?.url ?? options.resourceUrl),
        options.presentation
      ),
      version: options.version,
    })
  );
  const allowedHosts = [options.resourceUrl.hostname];

  return async (request) => {
    const rejectedHost = hostHeaderValidationResponse(request, allowedHosts);
    if (rejectedHost) {
      return rejectedHost;
    }
    const metadata = oauthMetadataResponse(request, metadataOptions);
    if (metadata) {
      return metadata;
    }
    if (new URL(request.url).pathname !== options.resourceUrl.pathname) {
      return new Response("Not found", { status: 404 });
    }
    const badQuery = queryProblem(request, options.presentation);
    if (badQuery) {
      return new Response(badQuery, { status: 400 });
    }
    const auth = await authenticate(request);
    return auth instanceof Response
      ? auth
      : mcp.fetch(request, { authInfo: auth });
  };
}

function queryProblem(
  request: Request,
  defaults: Presentation
): string | undefined {
  try {
    presentationFor(new URL(request.url), defaults);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
