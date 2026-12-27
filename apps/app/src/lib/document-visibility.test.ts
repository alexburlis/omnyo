// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.removeAttribute("data-document-hidden");
});

describe("document visibility root attribute", () => {
  it("toggles data-document-hidden on documentElement across visibilitychange transitions", async () => {
    let visibilityState: DocumentVisibilityState = "visible";

    vi.spyOn(document, "visibilityState", "get").mockImplementation(
      () => visibilityState,
    );
    vi.resetModules();
    await import("./document-visibility");
    expect(document.documentElement.hasAttribute("data-document-hidden")).toBe(
      false,
    );

    visibilityState = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.documentElement.hasAttribute("data-document-hidden")).toBe(
      true,
    );

    visibilityState = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(document.documentElement.hasAttribute("data-document-hidden")).toBe(
      false,
    );
  });
});
