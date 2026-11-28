import { mkdtemp, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { OAuthClient } from "../src/auth/oauth.ts";
import { createSession } from "../src/auth/session.ts";
import { signIn } from "../src/auth/sign-in.ts";
import {
  accountKey,
  deleteCredentials,
  loadCredentials,
  saveCredentials,
} from "../src/auth/store.ts";
import { createBoatApi } from "../src/boat-api.ts";
import { operation } from "../src/capabilities/api.ts";

const ISSUER = "https://auth.example.test";
const ENDPOINTS = {
  authorization: `${ISSUER}/authorize`,
  token: `${ISSUER}/token`,
  revocation: `${ISSUER}/revoke`,
};

/** A fake authorization server: metadata, and a token endpoint that records each grant. */
function fakeServer(
  issue: (params: URLSearchParams) => Record<string, unknown>
) {
  const grants: URLSearchParams[] = [];
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = String(input);
    if (url.endsWith("/.well-known/oauth-authorization-server")) {
      return Promise.resolve(
        Response.json({
          issuer: ISSUER,
          authorization_endpoint: ENDPOINTS.authorization,
          token_endpoint: ENDPOINTS.token,
        })
      );
    }
    const params = new URLSearchParams(String(init?.body));
    grants.push(params);
    return Promise.resolve(Response.json(issue(params)));
  };
  const client: OAuthClient = {
    issuer: ISSUER,
    clientId: "app_1",
    scopes: ["sandbox.read", "exec"],
    fetch,
  };
  return { client, grants };
}

async function tempFile(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "boat-mcp-auth-"));
  return path.join(dir, "credentials.json");
}

/** Plays the browser: follows the sign-in URL's redirect back with a code. */
function approve(signInUrl: string, change: Record<string, string> = {}) {
  const url = new URL(signInUrl);
  const back = new URL(String(url.searchParams.get("redirect_uri")));
  back.searchParams.set("code", "code_1");
  back.searchParams.set("state", String(url.searchParams.get("state")));
  back.searchParams.set("iss", ISSUER);
  for (const [key, value] of Object.entries(change)) {
    back.searchParams.set(key, value);
  }
  return fetch(back);
}

describe(signIn, () => {
  it("runs PKCE through a loopback redirect and exchanges the code", async () => {
    const { client, grants } = fakeServer(() => ({
      access_token: "at_1",
      refresh_token: "rt_1",
      expires_in: 3600,
    }));
    const { promise: urlReady, resolve } = Promise.withResolvers<string>();
    const signedIn = signIn({
      client,
      endpoints: ENDPOINTS,
      onUrl: resolve,
      timeoutMs: 5000,
    });
    const url = new URL(await urlReady);
    expect({
      method: url.searchParams.get("code_challenge_method"),
      scope: url.searchParams.get("scope"),
    }).toStrictEqual({ method: "S256", scope: "sandbox.read exec" });
    expect(url.searchParams.get("redirect_uri")).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/callback$/u
    );

    const forged = await approve(url.href, { state: "wrong" });
    const page = await approve(url.href);
    expect([forged.status, page.status]).toStrictEqual([400, 200]);

    await expect(signedIn).resolves.toMatchObject({
      accessToken: "at_1",
      refreshToken: "rt_1",
    });
    expect({
      grant: grants[0]?.get("grant_type"),
      verifier: grants[0]?.get("code_verifier"),
    }).toMatchObject({
      grant: "authorization_code",
      verifier: expect.stringMatching(/^[\w-]{43}$/u),
    });
  });

  it("rejects an answer from a different issuer", async () => {
    const { client } = fakeServer(() => ({ access_token: "at_1" }));
    const { promise: urlReady, resolve } = Promise.withResolvers<string>();
    const signedIn = signIn({
      client,
      endpoints: ENDPOINTS,
      onUrl: resolve,
      timeoutMs: 5000,
    });
    // Settled into a value now, so the rejection is handled before the browser answers.
    const outcome = Promise.allSettled([signedIn]);
    await approve(await urlReady, { iss: "https://evil.example.test" });
    const [settled] = await outcome;
    expect(String((settled as PromiseRejectedResult).reason)).toContain(
      "not https://auth.example.test"
    );
  });
});

describe("credential store", () => {
  it("saves a sign-in readable only by this user, and deletes it", async () => {
    const file = await tempFile();
    const key = accountKey(ISSUER, "app_1");
    await saveCredentials(file, key, { accessToken: "at_1" });
    await expect(loadCredentials(file, key)).resolves.toStrictEqual({
      accessToken: "at_1",
    });
    const info = await stat(file);
    expect(info.mode.toString(8).slice(-3)).toBe("600");
    await deleteCredentials(file, key);
    await expect(loadCredentials(file, key)).resolves.toBeUndefined();
  });
});

describe(createSession, () => {
  it("refreshes a token that is about to expire, and saves the new one", async () => {
    const file = await tempFile();
    const { client, grants } = fakeServer(() => ({
      access_token: "at_2",
      expires_in: 3600,
    }));
    const key = accountKey(ISSUER, "app_1");
    await saveCredentials(file, key, {
      accessToken: "at_1",
      refreshToken: "rt_1",
      expiresAt: Date.now() + 1000,
    });
    const session = createSession({ client, file, openBrowser: () => {} });
    await expect(session.get()).resolves.toBe("at_2");
    expect(grants[0]?.get("refresh_token")).toBe("rt_1");
    // A server that does not rotate refresh tokens leaves the old one in place.
    await expect(loadCredentials(file, key)).resolves.toMatchObject({
      accessToken: "at_2",
      refreshToken: "rt_1",
    });
  });

  it("opens one sign-in for concurrent calls and asks to retry when the user is slow", async () => {
    const file = await tempFile();
    const { client } = fakeServer(() => ({ access_token: "at_1" }));
    const opened: string[] = [];
    const session = createSession({
      client,
      file,
      openBrowser: (url) => opened.push(url),
      callWaitMs: 50,
    });
    const results = await Promise.allSettled([session.get(), session.get()]);
    expect(opened).toHaveLength(1);
    expect(
      results.every((result) => result.status === "rejected")
    ).toBeTruthy();
    expect(String((results[0] as PromiseRejectedResult).reason)).toContain(
      opened[0]
    );

    // The sign-in keeps listening, so approving after the message still works.
    await approve(String(opened[0]));
    await expect.poll(() => session.get()).toBe("at_1");
  });
});

describe("boat API with a sign-in", () => {
  it("refreshes once when boat rejects the token, then retries", async () => {
    const sent: string[] = [];
    const api = createBoatApi({
      baseUrl: "https://boat.test/api/v1",
      userAgent: "test",
      token: {
        get: () => Promise.resolve("old"),
        rejected: () => Promise.resolve("new"),
      },
      fetch: (_url, init) => {
        const auth = String(new Headers(init?.headers).get("authorization"));
        sent.push(auth);
        return Promise.resolve(
          auth === "Bearer new"
            ? Response.json({ ok: true })
            : Response.json({}, { status: 401 })
        );
      },
    });
    const result = await api.call(operation("me"), {});
    expect(result.ok).toBeTruthy();
    expect(sent).toStrictEqual(["Bearer old", "Bearer new"]);
  });

  it("reports a missing sign-in as a result, not a crash", async () => {
    const api = createBoatApi({
      baseUrl: "https://boat.test/api/v1",
      userAgent: "test",
      token: {
        get: () => Promise.reject(new Error("Sign in with boat to continue.")),
        rejected: () => Promise.reject(new Error("unused")),
      },
    });
    const result = await api.call(operation("me"), {});
    expect(result).toMatchObject({
      ok: false,
      error: { code: "sign_in_required" },
    });
  });
});
