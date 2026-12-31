/// <reference types="vitest/jsdom" />

import { installTestPluginRuntime } from "@omnyo/plugin-sdk/testing/app";
import type { RenderOptions } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, vi } from "vitest";

/**
 * The host app mounts one TooltipProvider at its root (apps/app/src/App.tsx)
 * and every Tasks surface renders beneath it, so Tasks tooltips do not mount
 * their own provider. Give every test render, including the SDK's renderSlot,
 * the same ancestor.
 */
vi.mock("@testing-library/react", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@testing-library/react")>();

  const { createElement } = await import("react");
  const { TooltipProvider } = await import("@/components/ui/tooltip");

  function render(ui: ReactNode, options?: RenderOptions) {
    const Inner = options?.wrapper as
      | ComponentType<{ children: ReactNode }>
      | undefined;

    return actual.render(ui, {
      ...options,
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(
          TooltipProvider,
          null,
          Inner ? createElement(Inner, null, children) : children,
        ),
    });
  }

  return { ...actual, render: render as typeof actual.render };
});

if (typeof window !== "undefined") {
  if (typeof jsdom !== "undefined") {
    for (const key of ["localStorage", "sessionStorage"] as const) {
      Object.defineProperty(window, key, {
        configurable: true,
        get: () => jsdom.window[key],
      });
    }
  }

  installTestPluginRuntime();
  const { configure } = await import("@testing-library/react");
  configure({ asyncUtilTimeout: 8_000 });
}

if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: () => {},
  });
}

if (typeof window !== "undefined" && !window.matchMedia) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as unknown as MediaQueryList,
  });
}

beforeEach(() => {
  if (typeof window !== "undefined") window.localStorage.clear();
});
