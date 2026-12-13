import { describe, expect, it, vi } from "vitest";
import { createProfileStore } from "../profiles/profile-store";
import { createMemorySecureStorage } from "../profiles/secure-storage";
import { endBotAccess, sessionCookieSpec } from "./cookie-store";

const session = {
  cookie: {
    name: "__Secure-bb-connect.desktop_session",
    value: "abc.def",
    domain: ".example.test",
    expiresAt: Date.UTC(2026, 7, 18, 11),
  },
};

describe("sessionCookieSpec", () => {
  it("marks the cookie Secure only for https servers", () => {
    expect(sessionCookieSpec(session, "https://bee.example.test")).toEqual({
      name: "__Secure-bb-connect.desktop_session",
      value: "abc.def",
      domain: ".example.test",
      path: "/",
      secure: true,
      httpOnly: true,
      expires: "2026-08-18T11:00:00.000+00:00",
    });
    expect(
      sessionCookieSpec(
        { cookie: { ...session.cookie, domain: "127.0.0.1" } },
        "http://127.0.0.1:42998",
      ),
    ).toMatchObject({ secure: false, domain: "127.0.0.1" });
  });

  it("rejects a cookie domain the server host does not domain-match", () => {
    const rogue = "https://bee.example.test.evil.example";

    for (const domain of [
      "bee.example.test",
      ".example.test",
      "example.test",
    ]) {
      expect(() =>
        sessionCookieSpec({ cookie: { ...session.cookie, domain } }, rogue),
      ).toThrow(/does not match bee\.example\.test\.evil\.example/u);
    }

    expect(() =>
      sessionCookieSpec(
        { cookie: { ...session.cookie, domain: "ant.example.test" } },
        "https://bee.example.test",
      ),
    ).toThrow(/does not match/u);
    expect(() =>
      sessionCookieSpec(
        { cookie: { ...session.cookie, domain: "ee.example.test" } },
        "https://bee.example.test",
      ),
    ).toThrow(/does not match/u);
  });

  it("accepts the host itself and any parent domain", () => {
    for (const domain of [
      "bee.example.test",
      ".bee.example.test",
      ".example.test",
      "example.test",
      "Example.Test",
    ]) {
      expect(
        sessionCookieSpec(
          { cookie: { ...session.cookie, domain } },
          "https://bee.example.test",
        ),
      ).toMatchObject({ domain });
    }
  });
});

describe("bot access on profile transitions", () => {
  it.each(["ios", "android"])(
    "clears only bot access on %s and cancels pending requests on the departing server",
    async (platform) => {
      const ios = platform === "ios";

      const jars = [
        new Set(["omnyo_local_session"]),
        new Set(["omnyo_local_session"]),
      ];

      const request = vi.fn<typeof fetch>(async () =>
        Response.json({
          account: "Owner",
          installation: "Home",
          adminRoute: null,
          status: "idle",
          current: null,
          requests: [],
          sessions: [],
        }),
      );

      const host = "https://laptop.example.test";

      const cookies = {
        get: async (_url: string, webKit = false) =>
          Object.fromEntries(
            [...jars[Number(webKit)]!].map((name) => [
              name,
              { name, value: "fixture" },
            ]),
          ),
        clearByName: async (_url: string, name: string, webKit = false) =>
          jars[Number(webKit)]!.delete(name),
        setFromResponse: async (url: string, header: string) => {
          expect([host, "https://relay.example.test"]).toContain(url);
          expect(header).toContain("omnyo_bot_access=; Path=/; Max-Age=0;");

          return jars[0]!.delete("omnyo_bot_access");
        },
      };

      const unavailable = vi.fn();

      const profiles = createProfileStore({
        storage: createMemorySecureStorage(),
        beforeDeactivate: async (profile) => {
          if (
            (await endBotAccess(cookies, profile.serverUrl, ios, request)) ===
            "local-only"
          ) {
            unavailable();
          }
        },
      });

      const first = await profiles.addProfile({
        mode: "direct",
        label: "A",
        serverUrl: host,
      });

      const second = await profiles.addProfile({
        mode: "connect",
        label: "B",
        credential: "old",
        handle: "relay",
        serverUrl: "https://relay.example.test",
      });

      const grant = () => {
        jars[0]!.add("omnyo_bot_access");

        if (ios) jars[1]!.add("omnyo_bot_access");
      };

      grant();
      await profiles.updateProfile(first.id, { label: "New name" });
      await profiles.setActiveProfile(first.id);
      expect(request).not.toHaveBeenCalled();
      await profiles.setActiveProfile(second.id);
      expect(request).toHaveBeenCalledExactlyOnceWith(
        `${host}/api/v1/system/bot-access`,
        expect.objectContaining({
          body: '{"action":"logout"}',
          credentials: "include",
        }),
      );
      expect(jars).toEqual([
        new Set(["omnyo_local_session"]),
        new Set(["omnyo_local_session"]),
      ]);
      expect(unavailable).not.toHaveBeenCalled();
      await profiles.updateProfile(second.id, { credential: "new" });
      expect(request).toHaveBeenCalledTimes(1);

      grant();
      request.mockRejectedValueOnce(new TypeError("offline"));
      await profiles.updateProfile(second.id, { credential: "next" });
      expect(unavailable).toHaveBeenCalledOnce();
      expect(jars).toEqual([
        new Set(["omnyo_local_session"]),
        new Set(["omnyo_local_session"]),
      ]);
      grant();
      await profiles.removeProfile(second.id);
      expect(request).toHaveBeenCalledTimes(3);
      expect(profiles.getSnapshot().activeProfileId).toBe(first.id);
    },
  );
});
