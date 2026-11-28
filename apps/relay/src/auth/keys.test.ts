import { describe, expect, it } from "vitest";
import { deriveRelayKey, deriveRelayKeys, RELAY_KEY_BYTES } from "./keys.js";

const ROOT = "keys-root-material-for-tests-only-0123456789abcd";

const EXPECTED_BETTER_AUTH_SECRET =
  "DAbHZZovpdeFdCF_UXxrRE3b9ZVwaXJyQ87_X9i17rY";

describe("relay keys", () => {
  it("derives a stable 32-byte Better Auth secret matching the pinned HKDF vector", () => {
    const first = deriveRelayKeys(ROOT);
    const second = deriveRelayKeys(ROOT);

    expect(deriveRelayKey(ROOT, "betterAuth")).toHaveLength(RELAY_KEY_BYTES);
    expect(first.betterAuthSecret).toBe(EXPECTED_BETTER_AUTH_SECRET);
    expect(first.betterAuthSecret).toBe(second.betterAuthSecret);
    expect(first.betterAuthSecret).not.toBe(ROOT);
    expect(
      deriveRelayKey(`${ROOT}x`, "betterAuth").equals(
        deriveRelayKey(ROOT, "betterAuth"),
      ),
    ).toBe(false);
  });

  it("refuses an empty root secret", () => {
    expect(() => deriveRelayKeys("")).toThrow("BETTER_AUTH_SECRET");
  });
});
