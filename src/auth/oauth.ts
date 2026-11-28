/** OAuth 2.1 client calls against boat's authorization server, for a public client (no secret). */

export interface OAuthClient {
  issuer: string;
  clientId: string;
  scopes: readonly string[];
  fetch?: typeof fetch;
}

export interface Endpoints {
  authorization: string;
  token: string;
  revocation?: string;
}

export interface Credentials {
  accessToken: string;
  refreshToken?: string;
  /** Epoch milliseconds when the access token expires, when boat said. */
  expiresAt?: number;
  scope?: string;
}

export class OAuthError extends Error {
  override name = "OAuthError";
}

/** Reads the server's RFC 8414 metadata, checking that it speaks for the expected issuer. */
export async function discover(client: OAuthClient): Promise<Endpoints> {
  const send = client.fetch ?? fetch;
  const url = `${client.issuer.replace(/\/+$/u, "")}/.well-known/oauth-authorization-server`;
  const response = await send(url, { headers: { accept: "application/json" } });
  if (!response.ok) {
    throw new OAuthError(`${url} returned ${response.status}.`);
  }
  const metadata = (await response.json()) as Record<string, unknown>;
  if (normalized(String(metadata.issuer)) !== normalized(client.issuer)) {
    throw new OAuthError(
      `${url} speaks for ${String(metadata.issuer)}, not ${client.issuer}.`
    );
  }
  if (
    typeof metadata.authorization_endpoint !== "string" ||
    typeof metadata.token_endpoint !== "string"
  ) {
    throw new OAuthError(`${url} lists no authorization or token endpoint.`);
  }
  return {
    authorization: metadata.authorization_endpoint,
    token: metadata.token_endpoint,
    ...(typeof metadata.revocation_endpoint === "string"
      ? { revocation: metadata.revocation_endpoint }
      : {}),
  };
}

export function exchangeCode(
  client: OAuthClient,
  endpoints: Endpoints,
  grant: { code: string; verifier: string; redirectUri: string }
): Promise<Credentials> {
  return tokenRequest(client, endpoints, {
    grant_type: "authorization_code",
    code: grant.code,
    code_verifier: grant.verifier,
    redirect_uri: grant.redirectUri,
  });
}

export async function refreshCredentials(
  client: OAuthClient,
  endpoints: Endpoints,
  refreshToken: string
): Promise<Credentials> {
  const fresh = await tokenRequest(client, endpoints, {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  });
  // A server that does not rotate refresh tokens leaves the old one valid.
  return { ...fresh, refreshToken: fresh.refreshToken ?? refreshToken };
}

/** Best effort: signing out locally must not depend on the server answering. */
export async function revoke(
  client: OAuthClient,
  endpoints: Endpoints,
  token: string
): Promise<void> {
  if (!endpoints.revocation) {
    return;
  }
  const send = client.fetch ?? fetch;
  try {
    await send(endpoints.revocation, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, client_id: client.clientId }),
    });
  } catch {
    // Offline or refused: the local sign-in is forgotten either way.
  }
}

async function tokenRequest(
  client: OAuthClient,
  endpoints: Endpoints,
  params: Record<string, string>
): Promise<Credentials> {
  const send = client.fetch ?? fetch;
  const response = await send(endpoints.token, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    },
    body: new URLSearchParams({ ...params, client_id: client.clientId }),
  });
  const body = (await response.json().catch(() => ({}))) as Record<
    string,
    unknown
  >;
  if (!response.ok || typeof body.access_token !== "string") {
    const reason =
      body.error_description ?? body.error ?? `status ${response.status}`;
    throw new OAuthError(`boat did not issue a token: ${String(reason)}`);
  }
  return {
    accessToken: body.access_token,
    ...(typeof body.refresh_token === "string"
      ? { refreshToken: body.refresh_token }
      : {}),
    ...(typeof body.expires_in === "number"
      ? { expiresAt: Date.now() + body.expires_in * 1000 }
      : {}),
    ...(typeof body.scope === "string" ? { scope: body.scope } : {}),
  };
}

function normalized(url: string): string {
  return url.replace(/\/+$/u, "");
}
