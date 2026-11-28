import { createHash } from "node:crypto";

import { OAuthError, OAuthErrorCode } from "@modelcontextprotocol/server";
import type {
  AuthInfo,
  OAuthTokenVerifier,
} from "@modelcontextprotocol/server";

export interface TokenVerifierOptions {
  apiUrl: string;
  userAgent: string;
  /** How long a token stays trusted after boat last accepted it. */
  cacheMs: number;
  now?: () => number;
  fetch?: typeof fetch;
}

const MAX_CACHED_TOKENS = 10_000;

/**
 * Accepts a bearer token when boat accepts it. boat tokens are opaque, so the verifier asks boat
 * with GET /caller-address, which any valid key or session may call, and remembers the answer
 * for `cacheMs` so a burst of tool calls costs one check. Only token hashes are kept. A token
 * revoked inside that window still passes this gate, but boat rejects every API call it makes.
 */
export function createBoatTokenVerifier(
  options: TokenVerifierOptions
): OAuthTokenVerifier {
  const now = options.now ?? Date.now;
  const send = options.fetch ?? fetch;
  const trustedUntil = new Map<string, number>();

  return {
    async verifyAccessToken(token: string): Promise<AuthInfo> {
      const key = hash(token);
      const cached = trustedUntil.get(key);
      if (cached !== undefined && cached > now()) {
        return authInfo(token, cached);
      }
      await confirmWithBoat(token);
      const until = now() + options.cacheMs;
      remember(trustedUntil, key, until);
      return authInfo(token, until);
    },
  };

  async function confirmWithBoat(token: string): Promise<void> {
    const response = await send(`${options.apiUrl}/caller-address`, {
      headers: {
        authorization: `Bearer ${token}`,
        "user-agent": options.userAgent,
      },
    });
    if (response.status === 401 || response.status === 403) {
      throw new OAuthError(
        OAuthErrorCode.InvalidToken,
        "boat rejected the access token"
      );
    }
    if (!response.ok) {
      throw new Error(`boat token check returned ${response.status}`);
    }
  }
}

function authInfo(token: string, trustedUntilMs: number): AuthInfo {
  // boat checks scopes on every API call, so the verifier claims none and the API answers 403.
  return {
    token,
    clientId: "boat",
    scopes: [],
    expiresAt: Math.floor(trustedUntilMs / 1000),
  };
}

function remember(
  cache: Map<string, number>,
  key: string,
  until: number
): void {
  cache.delete(key);
  cache.set(key, until);
  if (cache.size > MAX_CACHED_TOKENS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
}

function hash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}
