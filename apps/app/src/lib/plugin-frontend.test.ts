import * as reactDom from "react-dom";
import * as radixDialog from "@radix-ui/react-dialog";
import { createPluginPortal } from "./plugin-portal-retention";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import clsx from "clsx";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  createPluginFrontendPageLifecycle,
  installPluginRuntime,
  loadOneBundle,
  resolvePluginModuleUrl,
  type PluginFrontendCandidate,
} from "./plugin-frontend";
import { pluginSdkAppImplementation } from "./plugin-sdk-app-impl";

function candidate(
  pluginId: string,
  overrides: Partial<PluginFrontendCandidate["bundle"]> = {},
): PluginFrontendCandidate {
  return {
    pluginId,
    bundle: {
      jsUrl: `/api/v1/plugins/${pluginId}/assets/app.js?h=abc123`,
      cssUrl: `/api/v1/plugins/${pluginId}/assets/app.css?h=abc123`,
      jsBytes: 1_000,
      hash: "abc123",
      sdkMajor: 0,
      sdkVersion: "0.1.0",
      compatible: true,
      ...overrides,
    },
  };
}

describe("loadOneBundle", () => {
  it("contains an import failure to its own plugin", async () => {
    const good = { default: {} };

    const importModule = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/plugins/broken/")) {
        throw new Error("SyntaxError: unexpected token");
      }

      return good;
    });

    const warn = vi.fn();

    const [broken, fine] = await Promise.all(
      [candidate("broken"), candidate("fine", { cssUrl: null })].map((entry) =>
        loadOneBundle(entry, { importModule, warn }),
      ),
    );

    expect(broken).toEqual({
      pluginId: "broken",
      status: "failed",
      error: "SyntaxError: unexpected token",
      cause: expect.any(Error),
    });
    expect(fine).toEqual({
      pluginId: "fine",
      status: "loaded",
      module: good,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("[plugin:broken] frontend bundle failed to load"),
    );
  });

  it("gives stackless module fetch errors a local stack without mutating them", async () => {
    const cause = new TypeError("Failed to fetch dynamically imported module");
    cause.stack = cause.toString();

    const broken = await loadOneBundle(candidate("broken"), {
      importModule: async () => {
        throw cause;
      },
      warn: vi.fn(),
    });

    expect(broken).toEqual({
      pluginId: "broken",
      status: "failed",
      error: cause.message,
      cause: expect.any(TypeError),
    });
    expect(cause.stack).toBe(cause.toString());
    expect(broken.status === "failed" && broken.cause?.stack).toContain(
      "loadOneBundle",
    );
  });

  it("records a bundle that evaluates to a non-module as failed", async () => {
    const record = await loadOneBundle(candidate("odd", { cssUrl: null }), {
      importModule: async () => undefined,
      warn: vi.fn(),
    });

    expect(record).toMatchObject({
      status: "failed",
      error: expect.stringContaining("module namespace"),
    });
  });

  it("skips incompatible bundles with a needs-update record and a warning", async () => {
    const importModule = vi.fn();
    const warn = vi.fn();

    const record = await loadOneBundle(
      candidate("stale", {
        compatible: false,
        sdkMajor: 9,
        sdkVersion: "9.2.0",
      }),
      { importModule, warn },
    );

    expect(record).toEqual({
      pluginId: "stale",
      status: "needs-update",
      sdkMajor: 9,
      sdkVersion: "9.2.0",
    });
    expect(importModule).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("[plugin:stale]"),
    );
  });
});

describe("installPluginRuntime", () => {
  type RuntimeHost = typeof globalThis & { __omnyoPluginRuntime?: unknown };

  afterEach(() => {
    delete (globalThis as RuntimeHost).__omnyoPluginRuntime;
  });

  it("exposes the app's own runtime modules on every shim slot, exactly once", () => {
    installPluginRuntime();

    const runtime = (globalThis as RuntimeHost).__omnyoPluginRuntime as Record<
      string,
      unknown
    >;

    expect(Object.keys(runtime).sort()).toEqual([
      "classVarianceAuthority",
      "clsx",
      "jsxDevRuntime",
      "jsxRuntime",
      "nativeContextMenu",
      "nativePresentation",
      "pierreDiffs",
      "pierreDiffsReact",
      "pluginPortalRetentionContext",
      "pluginPortalVisibility",
      "pluginSdkApp",
      "questionFormHost",
      "radixAlertDialog",
      "radixContextMenu",
      "radixDialog",
      "radixDropdownMenu",
      "radixHoverCard",
      "radixMenubar",
      "radixNavigationMenu",
      "radixPopover",
      "radixSelect",
      "radixTooltip",
      "react",
      "reactDom",
      "reactDomClient",
      "sharedUiIcon",
      "sonner",
      "tailwindMerge",
      "vaul",
      "voiceInputTextarea",
      "zod",
    ]);
    expect((runtime.clsx as { default: unknown }).default).toBe(clsx);
    expect((runtime.sharedUiIcon as { Icon: unknown }).Icon).toBe(Icon);
    expect((runtime.react as { useState: unknown }).useState).toBe(
      react.useState,
    );
    expect((runtime.jsxRuntime as { jsx: unknown }).jsx).toBe(jsxRuntime.jsx);
    expect(runtime.pluginSdkApp).toBe(pluginSdkAppImplementation);
    const portalRuntime = runtime.reactDom as typeof reactDom;
    expect(Object.keys(portalRuntime).sort()).toEqual(
      Object.keys(reactDom).sort(),
    );
    expect(portalRuntime.createPortal).toBe(createPluginPortal);

    const defaultPortalRuntime = Reflect.get(
      portalRuntime,
      "default",
    ) as typeof reactDom;

    expect(defaultPortalRuntime.createPortal).toBe(createPluginPortal);
    expect(defaultPortalRuntime.flushSync).toBe(reactDom.flushSync);
    expect(portalRuntime.flushSync).toBe(reactDom.flushSync);

    const dialogRuntime = runtime.radixDialog as typeof radixDialog;

    expect(Object.keys(dialogRuntime).sort()).toEqual(
      Object.keys(radixDialog).sort(),
    );
    expect(dialogRuntime.Root).toBe(radixDialog.Root);
    expect(dialogRuntime.Content).not.toBe(radixDialog.Content);

    installPluginRuntime();
    expect((globalThis as RuntimeHost).__omnyoPluginRuntime).toBe(runtime);
  });

  it("hands plugins every @pierre/diffs/react export, with the diff components gated", async () => {
    installPluginRuntime();

    const runtime = (globalThis as RuntimeHost).__omnyoPluginRuntime as Record<
      string,
      unknown
    >;

    const pierreDiffsReact = await import("@pierre/diffs/react");
    const slot = runtime.pierreDiffsReact as Record<string, unknown>;
    expect(Object.keys(slot).sort()).toEqual(
      Object.keys(pierreDiffsReact).sort(),
    );
    expect(slot.useVirtualizer).toBe(pierreDiffsReact.useVirtualizer);
    expect(slot.WorkerPoolContext).toBe(pierreDiffsReact.WorkerPoolContext);
    expect(slot.FileDiff).not.toBe(pierreDiffsReact.FileDiff);
    expect(slot.File).not.toBe(pierreDiffsReact.File);
  });
});

describe("createPluginFrontendPageLifecycle", () => {
  function createDeps() {
    return {
      restore: vi.fn(),
      teardown: vi.fn(),
    };
  }

  it("keeps frontends mounted when the page enters the back/forward cache", () => {
    const deps = createDeps();
    const lifecycle = createPluginFrontendPageLifecycle(deps);
    lifecycle.onPageHide({ persisted: true });
    expect(deps.teardown).not.toHaveBeenCalled();

    lifecycle.onPageShow({ persisted: true });
    expect(deps.restore).toHaveBeenCalledTimes(1);
  });

  it("tears down on a real unload and delegates a later persisted restore", () => {
    const deps = createDeps();
    const lifecycle = createPluginFrontendPageLifecycle(deps);
    lifecycle.onPageHide({ persisted: false });
    expect(deps.teardown).toHaveBeenCalledTimes(1);

    lifecycle.onPageShow({ persisted: true });
    expect(deps.restore).toHaveBeenCalledTimes(1);
  });

  it("ignores the initial (non-persisted) pageshow", () => {
    const deps = createDeps();
    createPluginFrontendPageLifecycle(deps).onPageShow({ persisted: false });
    expect(deps.restore).not.toHaveBeenCalled();
  });
});

describe("resolvePluginModuleUrl", () => {
  it("resolves root-relative plugin bundle paths against the app origin", () => {
    expect(
      resolvePluginModuleUrl(
        "/api/v1/plugin-app-assets/52d702cd159eb260/app.js",
        "https://alexb.omnyo.link",
      ),
    ).toBe(
      "https://alexb.omnyo.link/api/v1/plugin-app-assets/52d702cd159eb260/app.js",
    );

    expect(
      resolvePluginModuleUrl(
        "/api/v1/plugin-app-assets/52d702cd159eb260/app.js?omnyo_retry=1",
        "https://alexb.omnyo.link",
      ),
    ).toBe(
      "https://alexb.omnyo.link/api/v1/plugin-app-assets/52d702cd159eb260/app.js?omnyo_retry=1",
    );
  });

  it("preserves already-absolute URLs unchanged", () => {
    expect(
      resolvePluginModuleUrl(
        "https://alexb.omnyo.link/api/v1/plugin-app-assets/52d702cd159eb260/app.js",
        "https://other.omnyo.link",
      ),
    ).toBe(
      "https://alexb.omnyo.link/api/v1/plugin-app-assets/52d702cd159eb260/app.js",
    );
  });

  it("falls back to the raw URL when the origin is missing or invalid", () => {
    const relativeUrl = "/api/v1/plugin-app-assets/52d702cd159eb260/app.js";

    expect(resolvePluginModuleUrl(relativeUrl, "null")).toBe(relativeUrl);
    expect(resolvePluginModuleUrl(relativeUrl, "")).toBe(relativeUrl);
    expect(resolvePluginModuleUrl(relativeUrl, "not-a-valid-origin")).toBe(
      relativeUrl,
    );
  });
});
