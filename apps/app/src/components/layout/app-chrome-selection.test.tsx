// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  Sidebar,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar";
import { getSecondaryPanelChromeStackClassName } from "@/components/secondary-panel/ThreadSecondaryPanel";
import { AppPageHeader } from "./AppPageHeader";

afterEach(() => {
  cleanup();
});

function getPanel(): HTMLElement {
  const panel = document.querySelector('[data-sidebar="panel"]');

  if (!(panel instanceof HTMLElement)) {
    throw new Error("Expected a sidebar panel");
  }

  return panel;
}

describe("app chrome opts out of text selection", () => {
  it("marks the desktop sidebar panel, its trigger and the page header", () => {
    render(
      <SidebarProvider>
        <Sidebar>
          <span>New chat</span>
        </Sidebar>
        <SidebarTrigger />
        <AppPageHeader center={<p>Thread title</p>} />
      </SidebarProvider>,
    );

    expect(getPanel().classList.contains("select-none")).toBe(true);
    expect(
      screen
        .getByRole("button", { name: "Toggle Sidebar" })
        .classList.contains("select-none"),
    ).toBe(true);
    const header = document.querySelector("header");
    expect(header?.classList.contains("select-none")).toBe(true);
  });

  it("marks the compact-viewport sidebar drawer", () => {
    render(
      <CompactViewportOverrideProvider isCompactViewport>
        <SidebarProvider>
          <Sidebar>
            <span>New chat</span>
          </Sidebar>
        </SidebarProvider>
      </CompactViewportOverrideProvider>,
    );

    expect(getPanel().classList.contains("select-none")).toBe(true);
  });

  it("marks the right panel's top chrome with and without the diff toolbar", () => {
    expect(getSecondaryPanelChromeStackClassName(false)).toContain(
      "select-none",
    );
    expect(getSecondaryPanelChromeStackClassName(true)).toContain(
      "select-none",
    );
  });

  it("restores native selection on editable controls inside opted-out chrome", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../app.css"),
      "utf8",
    );

    const rule = css.match(
      /\.select-none\s+:where\(input, textarea, \[contenteditable\]:not\(\[contenteditable="false"\]\)\)\s*\{([^}]*)\}/,
    );

    expect(rule?.[1]).toContain("user-select: text;");
  });

  it("defaults app shell touch-action and coarse-pointer text selection while preserving editables and explicit opt-ins", () => {
    const css = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "../../app.css"),
      "utf8",
    );

    expect(css).toMatch(
      /:where\(html\.omnyo-app-shell-root, html\.omnyo-app-shell-root \*\) \{\s*touch-action: pan-x pan-y;/,
    );

    const coarseBlock = css.match(
      /@media \(pointer: coarse\) \{\s*html\.omnyo-app-shell-root,\s*body\.omnyo-app-shell \{([^}]*)\}([\s\S]*?)\n  \}/,
    );

    expect(coarseBlock?.[1]).toContain("-webkit-user-select: none;");
    expect(coarseBlock?.[1]).toContain("user-select: none;");
    expect(coarseBlock?.[1]).toContain("-webkit-touch-callout: none;");
    expect(coarseBlock?.[2]).toContain("user-select: text;");
    expect(coarseBlock?.[2]).toContain(
      ':where(.select-text, .select-all, [data-message-selecting-text="true"])',
    );
    expect(coarseBlock?.[2]).toContain("-webkit-touch-callout: default;");
  });
});
