import { describe, expect, it } from "vitest";
import { createMemorySecureStorage } from "../profiles/secure-storage";
import { createSessionCache, type StoredSession } from "./session-cache";

const sampleSession: StoredSession = {
  serverUrl: "https://bee.omnyo.link",
  credential: "omc_secret",
  session: {
    cookie: {
      domain: "bee.omnyo.link",
      expiresAt: 1_800_000_000_000,
      name: "__Host-omnyo-gate",
      value: "cookie-value",
    },
  },
};

describe("createSessionCache", () => {
  it("reads, writes, and clears canonical connect session entries", async () => {
    const storage = createMemorySecureStorage();
    const cache = createSessionCache(storage);

    expect(await cache.read("p1")).toBeNull();

    await cache.write("p1", sampleSession);
    expect(storage.entries.has("omnyo.connectSession.p1")).toBe(true);
    expect(await cache.read("p1")).toEqual(sampleSession);

    await cache.clear("p1");
    expect(storage.entries.has("omnyo.connectSession.p1")).toBe(false);
    expect(await cache.read("p1")).toBeNull();
  });

  it("preserves corrupt stored sessions instead of silently discarding them", async () => {
    const storage = createMemorySecureStorage({
      "omnyo.connectSession.p1": "{invalid",
    });

    const cache = createSessionCache(storage);
    await expect(cache.read("p1")).rejects.toThrow(/Saved session is invalid/u);
    expect(storage.entries.get("omnyo.connectSession.p1")).toBe("{invalid");
  });
});
