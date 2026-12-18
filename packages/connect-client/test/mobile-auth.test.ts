import { describe, expect, it, vi } from "vitest";
import { ConnectListError } from "../src/errors.js";
import {
  MOBILE_SESSION_HEADER,
  buildMobileSignInUrl,
  exchangeMobileAuthCode,
  fetchDesktopSessionWithAccountSession,
  listAccountServersForSession,
  parseMobileSignInCallback,
  signOutMobileAuthSession,
} from "../src/mobile-auth.js";

describe("connect-client mobile auth", () => {
  it("builds the mobile sign-in URL with PKCE challenge and state", () => {
    expect(
      buildMobileSignInUrl({
        apexUrl: "https://omnyo.link/extra",
        codeChallenge: "challenge_43_chars",
        state: "state_token_16chars",
      }),
    ).toBe(
      "https://omnyo.link/mobile/sign-in?code_challenge=challenge_43_chars&state=state_token_16chars",
    );
  });

  it("parses valid omnyo://connect-auth/callback URLs and rejects invalid callbacks", () => {
    expect(
      parseMobileSignInCallback(
        "omnyo://connect-auth/callback?code=auth_123&state=expected_state",
        "expected_state",
      ),
    ).toEqual({ ok: true, code: "auth_123" });

    expect(
      parseMobileSignInCallback(
        "https://omnyo.link/callback?code=auth_123&state=expected_state",
        "expected_state",
      ),
    ).toEqual({ ok: false, reason: "invalid_url" });

    expect(
      parseMobileSignInCallback(
        "omnyo://other-host/callback?code=auth_123&state=expected_state",
        "expected_state",
      ),
    ).toEqual({ ok: false, reason: "invalid_url" });

    expect(
      parseMobileSignInCallback(
        "omnyo://connect-auth/callback?code=auth_123&state=wrong_state",
        "expected_state",
      ),
    ).toEqual({ ok: false, reason: "state_mismatch" });

    expect(
      parseMobileSignInCallback(
        "omnyo://connect-auth/callback?state=expected_state",
        "expected_state",
      ),
    ).toEqual({ ok: false, reason: "missing_code" });
  });

  it("exchanges an authorization code for a durable mobile account session", async () => {
    const payload = {
      sessionId: "ms_1",
      sessionToken: "omnyoms_token_1",
      expiresAt: Date.UTC(2027, 0, 1),
      user: {
        id: "u_1",
        name: "Owner",
        email: "owner@example.com",
        githubLogin: "owner",
      },
    };

    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );

    const session = await exchangeMobileAuthCode(
      {
        apexUrl: "https://omnyo.link",
        code: "code_1",
        codeVerifier: "verifier_1",
        deviceName: "iPhone",
      },
      fetchImpl,
    );

    expect(session).toEqual(payload);
    expect(fetchImpl).toHaveBeenCalledExactlyOnceWith(
      "https://omnyo.link/api/connect/mobile-auth/exchange",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: "code_1",
          codeVerifier: "verifier_1",
          deviceName: "iPhone",
        }),
        redirect: "error",
      },
    );

    const failFetch = vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 401,
        }),
    );

    await expect(
      exchangeMobileAuthCode(
        { apexUrl: "https://omnyo.link", code: "bad", codeVerifier: "v" },
        failFetch,
      ),
    ).rejects.toMatchObject({
      name: ConnectListError.name,
      code: "unauthorized",
      status: 401,
    });
  });

  it("lists account servers, mints desktop sessions, and signs out using x-omnyo-connect-session", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            servers: [
              { handle: "home", name: "Home Mac", live: true },
              { handle: "team", name: "Team Box", live: false, role: "member" },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            cookie: {
              name: "__Host-omnyo_desktop_session",
              value: "signed",
              domain: ".omnyo.link",
              expiresAt: Date.UTC(2027, 0, 1),
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    const servers = await listAccountServersForSession(
      { apexUrl: "https://omnyo.link", sessionToken: "omnyoms_abc" },
      fetchImpl,
    );

    expect(servers).toEqual([
      {
        handle: "home",
        name: "Home Mac",
        live: true,
        url: "https://home.omnyo.link",
      },
      {
        handle: "team",
        name: "Team Box",
        live: false,
        role: "member",
        url: "https://team.omnyo.link",
      },
    ]);
    expect(fetchImpl.mock.calls[0]).toEqual([
      "https://omnyo.link/api/connect/servers",
      {
        headers: { [MOBILE_SESSION_HEADER]: "omnyoms_abc" },
        redirect: "error",
      },
    ]);

    const cookie = await fetchDesktopSessionWithAccountSession(
      {
        serverUrl: "https://home.omnyo.link/threads",
        sessionToken: "omnyoms_abc",
      },
      fetchImpl,
    );

    expect(cookie.cookie.value).toBe("signed");
    expect(fetchImpl.mock.calls[1]).toEqual([
      "https://home.omnyo.link/api/connect/desktop-session",
      {
        method: "POST",
        headers: { [MOBILE_SESSION_HEADER]: "omnyoms_abc" },
        redirect: "error",
      },
    ]);

    await signOutMobileAuthSession(
      { apexUrl: "https://omnyo.link", sessionToken: "omnyoms_abc" },
      fetchImpl,
    );
    expect(fetchImpl.mock.calls[2]).toEqual([
      "https://omnyo.link/api/connect/mobile-auth/sign-out",
      {
        method: "POST",
        headers: { [MOBILE_SESSION_HEADER]: "omnyoms_abc" },
        redirect: "error",
      },
    ]);
  });
});
