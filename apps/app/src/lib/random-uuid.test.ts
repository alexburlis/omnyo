import { afterEach, describe, expect, it, vi } from "vitest";
import { createRandomUuid } from "./random-uuid";

const UUID_V4_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("createRandomUuid", () => {
  it("delegates to crypto.randomUUID when available", () => {
    const randomUUID = vi
      .fn()
      .mockReturnValue("11111111-2222-4333-8444-555555555555");

    vi.stubGlobal("crypto", {
      getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
      randomUUID,
    });

    expect(createRandomUuid()).toBe("11111111-2222-4333-8444-555555555555");
    expect(randomUUID).toHaveBeenCalledOnce();
  });

  it("falls back to getRandomValues outside secure contexts", () => {
    vi.stubGlobal("crypto", {
      getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
      randomUUID: undefined,
    });

    const first = createRandomUuid();
    const second = createRandomUuid();

    expect(first).toMatch(UUID_V4_PATTERN);
    expect(second).toMatch(UUID_V4_PATTERN);
    expect(first).not.toBe(second);
  });
});
