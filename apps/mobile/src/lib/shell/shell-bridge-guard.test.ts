import { describe, expect, it } from "vitest";
import { isShellNavigation } from "../shell";

describe("shell bridge message origin guard", () => {
  it("accepts only URLs matching the active profile server origin and prefix", () => {
    const serverUrl = "https://bee.omnyo.link/omnyo";

    expect(
      isShellNavigation(
        "https://bee.omnyo.link/omnyo/threads/thr_1",
        serverUrl,
      ),
    ).toBe(true);
    expect(
      isShellNavigation(
        "https://attacker.example/omnyo/threads/thr_1",
        serverUrl,
      ),
    ).toBe(false);
    expect(
      isShellNavigation("http://bee.omnyo.link/omnyo/threads/thr_1", serverUrl),
    ).toBe(false);
    expect(isShellNavigation("https://bee.omnyo.link/other", serverUrl)).toBe(
      false,
    );
    expect(isShellNavigation("about:blank", serverUrl)).toBe(false);
    expect(isShellNavigation("", serverUrl)).toBe(false);
  });
});
