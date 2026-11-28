import type { TokenSource } from "../boat-api.ts";
import { OAuthError, discover, refreshCredentials } from "./oauth.ts";
import type { Credentials, Endpoints, OAuthClient } from "./oauth.ts";
import { signIn } from "./sign-in.ts";
import {
  accountKey,
  deleteCredentials,
  loadCredentials,
  saveCredentials,
} from "./store.ts";

/** Refresh this long before boat's stated expiry, so a slow request does not carry a dead token. */
const EXPIRY_MARGIN_MS = 60_000;
/** How long one tool call waits for the user to finish signing in before asking them to retry. */
const CALL_WAIT_MS = 90_000;
/** How long a started sign-in keeps listening for the browser's answer. */
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;

class SignInRequiredError extends Error {
  override name = "SignInRequiredError";
}

export interface SessionOptions {
  client: OAuthClient;
  /** The credentials file, from credentialsPath(). */
  file: string;
  /** Opens the sign-in URL in the user's browser. Failing is fine: the URL is also in the error. */
  openBrowser: (url: string) => void;
  callWaitMs?: number;
}

/**
 * Bearer tokens for the stdio server from "Sign in with boat". It reuses the saved sign-in,
 * refreshes it before it expires, and when there is none it opens the browser and waits briefly
 * for the user to approve.
 */
export function createSession(options: SessionOptions): TokenSource {
  const key = accountKey(options.client.issuer, options.client.clientId);
  let credentials: Credentials | undefined;
  let loaded = false;
  let endpoints: Promise<Endpoints> | undefined;
  let refreshing: Promise<Credentials | undefined> | undefined;
  let signingIn:
    | Promise<{ done: Promise<Credentials>; url: string }>
    | undefined;

  /** Discovered once; a failed discovery is retried on the next call. */
  async function getEndpoints(): Promise<Endpoints> {
    endpoints ??= discover(options.client);
    try {
      return await endpoints;
    } catch (error) {
      endpoints = undefined;
      throw error;
    }
  }

  async function current(): Promise<Credentials | undefined> {
    if (!loaded) {
      credentials = await loadCredentials(options.file, key);
      loaded = true;
    }
    return credentials;
  }

  async function store(
    fresh: Credentials | undefined
  ): Promise<Credentials | undefined> {
    credentials = fresh;
    await (fresh
      ? saveCredentials(options.file, key, fresh)
      : deleteCredentials(options.file, key));
    return fresh;
  }

  /** One refresh at a time. Another server process may have refreshed first, so check the file. */
  function refresh(stale: Credentials): Promise<Credentials | undefined> {
    refreshing ??= (async () => {
      const onDisk = await loadCredentials(options.file, key);
      if (
        onDisk &&
        onDisk.accessToken !== stale.accessToken &&
        !expiring(onDisk)
      ) {
        credentials = onDisk;
        return onDisk;
      }
      if (!stale.refreshToken) {
        return store(undefined);
      }
      try {
        return await store(
          await refreshCredentials(
            options.client,
            await getEndpoints(),
            stale.refreshToken
          )
        );
      } catch (error) {
        if (error instanceof OAuthError) {
          return store(undefined);
        }
        throw error;
      }
    })().finally(() => {
      refreshing = undefined;
    });
    return refreshing;
  }

  /** One sign-in at a time: calls that arrive while it runs wait on the same one. */
  function startSignIn(): Promise<{ done: Promise<Credentials>; url: string }> {
    signingIn ??= beginSignIn();
    return signingIn;
  }

  async function beginSignIn(): Promise<{
    done: Promise<Credentials>;
    url: string;
  }> {
    const { promise: urlReady, resolve: haveUrl } =
      Promise.withResolvers<string>();
    const done = (async () => {
      const fresh = await signIn({
        client: options.client,
        endpoints: await getEndpoints(),
        timeoutMs: SIGN_IN_TIMEOUT_MS,
        onUrl: (url) => {
          haveUrl(url);
          options.openBrowser(url);
        },
      });
      await store(fresh);
      return fresh;
    })().finally(() => {
      signingIn = undefined;
    });
    // Callers that stop waiting still leave the sign-in running; its failure is reported to them.
    done.catch(ignore);
    // If sign-in fails before it has a URL, surface that failure instead of waiting forever.
    const url = await Promise.race([urlReady, done.then(() => "")]);
    return { done, url };
  }

  async function signedIn(): Promise<string> {
    const pending = await startSignIn();
    const waited = await Promise.race([
      pending.done.then((fresh) => fresh.accessToken),
      delay(options.callWaitMs ?? CALL_WAIT_MS),
    ]);
    if (typeof waited === "string") {
      return waited;
    }
    throw new SignInRequiredError(
      `Sign in with boat to continue. A sign-in page opened in the browser; if it did not, open ${pending.url} . Then try again.`
    );
  }

  return {
    async get() {
      const saved = await current();
      if (saved && !expiring(saved)) {
        return saved.accessToken;
      }
      const fresh = saved ? await refresh(saved) : undefined;
      return fresh ? fresh.accessToken : signedIn();
    },
    async rejected(token) {
      const saved = await current();
      if (saved && saved.accessToken === token) {
        const fresh = await refresh(saved);
        if (fresh) {
          return fresh.accessToken;
        }
      }
      return signedIn();
    },
  };
}

/** Signs in now, outside any tool call: for the `boat-mcp login` command. */
export async function signInNow(
  options: Omit<SessionOptions, "callWaitMs">
): Promise<Credentials> {
  const fresh = await signIn({
    client: options.client,
    endpoints: await discover(options.client),
    timeoutMs: SIGN_IN_TIMEOUT_MS,
    onUrl: options.openBrowser,
  });
  await saveCredentials(
    options.file,
    accountKey(options.client.issuer, options.client.clientId),
    fresh
  );
  return fresh;
}

function ignore(): void {
  // See the call site.
}

function expiring(credentials: Credentials): boolean {
  return (
    credentials.expiresAt !== undefined &&
    credentials.expiresAt - Date.now() < EXPIRY_MARGIN_MS
  );
}

function delay(ms: number): Promise<undefined> {
  const { promise, resolve } = Promise.withResolvers<undefined>();
  setTimeout(() => resolve(undefined), ms).unref();
  return promise;
}
