import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { OAuthError, exchangeCode } from "./oauth.ts";
import type { Credentials, Endpoints, OAuthClient } from "./oauth.ts";

export interface SignInOptions {
  client: OAuthClient;
  endpoints: Endpoints;
  /** Receives the sign-in URL as soon as it exists: open it in a browser, or show it. */
  onUrl: (url: string) => void;
  timeoutMs: number;
}

const DONE_PAGE = `<!doctype html><meta charset="utf-8"><title>Signed in</title>
<body style="font:15px system-ui,sans-serif;display:grid;place-items:center;height:90vh;color:#222">
<p>Signed in. You can close this tab and go back to your AI client.</p></body>`;

/**
 * Runs the authorization code flow with PKCE for a native app (RFC 8252): a one-time server on a
 * random loopback port receives the redirect, then the code is exchanged for tokens.
 */
export async function signIn(options: SignInOptions): Promise<Credentials> {
  const verifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(16));
  const { promise: redirected, resolve, reject } = Promise.withResolvers<URL>();
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback") {
      response.writeHead(404).end();
      return;
    }
    // A stray or forged request must not end the wait; only a matching state counts.
    if (url.searchParams.get("state") !== state) {
      response
        .writeHead(400, { "content-type": "text/plain" })
        .end(
          "This sign-in link does not match. Start again from your AI client."
        );
      return;
    }
    response
      .writeHead(200, { "content-type": "text/html; charset=utf-8" })
      .end(DONE_PAGE);
    resolve(url);
  });
  const { promise: listening, resolve: ready } =
    Promise.withResolvers<undefined>();
  server.listen(0, "127.0.0.1", () => ready(undefined));
  await listening;
  const timer = setTimeout(
    () => reject(new OAuthError("Sign-in timed out.")),
    options.timeoutMs
  );
  try {
    const { port } = server.address() as AddressInfo;
    const redirectUri = `http://127.0.0.1:${port}/callback`;
    options.onUrl(authorizationUrl(options, { redirectUri, state, verifier }));
    const callback = await redirected;
    const code = codeFrom(callback, options.client.issuer);
    return await exchangeCode(options.client, options.endpoints, {
      code,
      verifier,
      redirectUri,
    });
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

function authorizationUrl(
  options: SignInOptions,
  flow: { redirectUri: string; state: string; verifier: string }
): string {
  const url = new URL(options.endpoints.authorization);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: options.client.clientId,
    redirect_uri: flow.redirectUri,
    scope: options.client.scopes.join(" "),
    state: flow.state,
    code_challenge: base64url(
      createHash("sha256").update(flow.verifier).digest()
    ),
    code_challenge_method: "S256",
  }).toString();
  return url.toString();
}

/** The code from the redirect, after checking for an error and the issuer (RFC 9207). */
function codeFrom(callback: URL, issuer: string): string {
  const error = callback.searchParams.get("error");
  if (error) {
    throw new OAuthError(
      `Sign-in was not completed: ${callback.searchParams.get("error_description") ?? error}.`
    );
  }
  const iss = callback.searchParams.get("iss");
  if (
    iss !== null &&
    iss.replace(/\/+$/u, "") !== issuer.replace(/\/+$/u, "")
  ) {
    throw new OAuthError(`The sign-in answer came from ${iss}, not ${issuer}.`);
  }
  const code = callback.searchParams.get("code");
  if (!code) {
    throw new OAuthError("The sign-in answer had no code.");
  }
  return code;
}

function base64url(bytes: Buffer): string {
  return bytes.toString("base64url");
}
