import { createHash } from "node:crypto";
import { MOBILE_AUTH_CALLBACK_URI } from "@omnyo/connect-client";
import { describe, expect, it, vi } from "vitest";
import {
  createPkceRequest,
  encodeBase64Url,
  runMobileConnectSignIn,
} from "./mobile-auth";

describe("mobile connect PKCE auth", () => {
  it("encodes base64url without padding and builds an S256 PKCE request", async () => {
    expect(encodeBase64Url(new Uint8Array([0xfb, 0xff, 0xbf]))).toBe("-_-_");

    const cryptoDeps = {
      randomBytes: (count: number) =>
        new Uint8Array(Array.from({ length: count }, (_, i) => (i + 1) & 0xff)),
      sha256: (value: string) =>
        new Uint8Array(createHash("sha256").update(value, "utf8").digest()),
    };

    const pkce = await createPkceRequest(cryptoDeps);
    expect(pkce.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(pkce.state).toMatch(/^[A-Za-z0-9_-]{32}$/u);
    expect(pkce.codeChallenge).toBe(
      createHash("sha256").update(pkce.codeVerifier).digest("base64url"),
    );
  });

  it("rejects unsupported relay apex URLs before opening a browser", async () => {
    const openAuthSession = vi.fn();

    await expect(
      runMobileConnectSignIn({
        apexUrl: "https://evil.example.com",
        openAuthSession,
        crypto: {
          randomBytes: (count) => new Uint8Array(count),
          sha256: () => new Uint8Array(32),
        },
      }),
    ).rejects.toThrow("only supported on omnyo.link");
    expect(openAuthSession).not.toHaveBeenCalled();
  });

  it("completes browser sign-in and exchanges the authorization code", async () => {
    const expectedSession = {
      sessionId: "ms_1",
      sessionToken: "omnyoms_secret",
      expiresAt: Date.UTC(2027, 0, 1),
      user: {
        id: "u_1",
        name: "Alex",
        email: "alex@example.com",
        githubLogin: "alex",
      },
    };

    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(expectedSession), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const openAuthSession = vi.fn(
      async (startUrl: string, redirect: string) => {
        expect(redirect).toBe(MOBILE_AUTH_CALLBACK_URI);
        const url = new URL(startUrl);
        expect(url.origin).toBe("https://omnyo.link");
        expect(url.pathname).toBe("/mobile/sign-in");
        const state = url.searchParams.get("state")!;
        expect(url.searchParams.get("code_challenge")).toMatch(
          /^[A-Za-z0-9_-]{43}$/u,
        );

        return {
          type: "success" as const,
          url: `${MOBILE_AUTH_CALLBACK_URI}?code=pkce_code_1&state=${state}`,
        };
      },
    );

    const result = await runMobileConnectSignIn({
      apexUrl: "https://omnyo.link",
      deviceName: "iPhone 16",
      openAuthSession,
      crypto: {
        randomBytes: (count) => new Uint8Array(count).fill(7),
        sha256: (value) =>
          new Uint8Array(createHash("sha256").update(value, "utf8").digest()),
      },
      fetchImpl,
    });

    expect(result).toEqual({
      status: "signed-in",
      apexUrl: "https://omnyo.link",
      session: expectedSession,
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
  });

  it("returns cancelled when dismissed and throws on state mismatch", async () => {
    const cryptoDeps = {
      randomBytes: (count: number) => new Uint8Array(count).fill(3),
      sha256: (value: string) =>
        new Uint8Array(createHash("sha256").update(value, "utf8").digest()),
    };

    expect(
      await runMobileConnectSignIn({
        apexUrl: "https://omnyo.link",
        openAuthSession: async () => ({ type: "cancel" }),
        crypto: cryptoDeps,
      }),
    ).toEqual({ status: "cancelled" });

    await expect(
      runMobileConnectSignIn({
        apexUrl: "https://omnyo.link",
        openAuthSession: async () => ({
          type: "success",
          url: `${MOBILE_AUTH_CALLBACK_URI}?code=pkce_code_1&state=wrong_state`,
        }),
        crypto: cryptoDeps,
      }),
    ).rejects.toThrow("state did not match");
  });
});
