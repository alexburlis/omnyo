import { describe, expect, it } from "vitest";
import { resolveSettings, type RawSettings } from "./configuration.js";

function settings(overrides: Partial<RawSettings> = {}): RawSettings {
  return {
    tokenId: "token-id",
    tokenSecret: "token-secret",
    appName: "omnyo-sandboxes",
    idleMinutes: 15,
    ...overrides,
  };
}

describe("idle hibernation", () => {
  it("defaults to a concrete delay and allows disabling it", () => {
    expect(resolveSettings(settings())).toMatchObject({
      ok: true,
      settings: { idleMs: 15 * 60_000 },
    });
    expect(resolveSettings(settings({ idleMinutes: 0 }))).toMatchObject({
      ok: true,
      settings: { idleMs: null },
    });
  });

  it("rejects a delay outside the supported range", () => {
    expect(resolveSettings(settings({ idleMinutes: 1.5 }))).toEqual({
      ok: false,
      message:
        "idleMinutes must be a whole number between 0 and 1440, not 1.5.",
    });
    expect(resolveSettings(settings({ idleMinutes: -1 })).ok).toBe(false);
    expect(resolveSettings(settings({ idleMinutes: 1441 })).ok).toBe(false);
    expect(resolveSettings(settings({ idleMinutes: Number.NaN })).ok).toBe(
      false,
    );
    expect(resolveSettings(settings({ idleMinutes: 1440 }))).toEqual({
      ok: true,
      settings: {
        tokenId: "token-id",
        tokenSecret: "token-secret",
        appName: "omnyo-sandboxes",
        idleMs: 1440 * 60_000,
      },
    });
  });

  it("trims valid credentials and rejects missing credentials or app names", () => {
    expect(
      resolveSettings(
        settings({
          tokenId: "  id-trimmed  ",
          tokenSecret: "  secret-trimmed  ",
          appName: "  my-app  ",
        }),
      ),
    ).toEqual({
      ok: true,
      settings: {
        tokenId: "id-trimmed",
        tokenSecret: "secret-trimmed",
        appName: "my-app",
        idleMs: 15 * 60_000,
      },
    });

    expect(resolveSettings(settings({ tokenId: undefined })).ok).toBe(false);
    expect(resolveSettings(settings({ tokenId: "   " })).ok).toBe(false);
    expect(resolveSettings(settings({ tokenSecret: undefined })).ok).toBe(
      false,
    );
    expect(resolveSettings(settings({ tokenSecret: "  " })).ok).toBe(false);
    expect(resolveSettings(settings({ appName: "   " })).ok).toBe(false);
    expect(
      resolveSettings(settings({ tokenId: "", tokenSecret: "", appName: "" })),
    ).toEqual({
      ok: false,
      message: expect.stringContaining("tokenId"),
    });
  });
});
