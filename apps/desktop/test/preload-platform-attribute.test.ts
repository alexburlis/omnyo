// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import { applyDesktopPlatformAttribute } from "../src/desktop-platform.js";

describe("desktop platform attribute", () => {
  it.each(["macos", "linux", "windows"] as const)(
    "sets %s synchronously when the root exists",
    (platform) => {
      const page = document.implementation.createHTMLDocument();
      applyDesktopPlatformAttribute(page, platform);
      expect(page.documentElement.dataset.desktopPlatform).toBe(platform);
    },
  );

  it("observes only until the root appears", async () => {
    const page = document.implementation.createHTMLDocument();
    page.documentElement.remove();
    applyDesktopPlatformAttribute(page, "macos");

    const root = page.createElement("html");
    page.append(root);
    await Promise.resolve();
    expect(root.dataset.desktopPlatform).toBe("macos");

    const replacement = page.createElement("html");
    root.replaceWith(replacement);
    await Promise.resolve();
    expect(replacement.dataset.desktopPlatform).toBeUndefined();
  });
});
