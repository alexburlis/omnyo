// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Button } from "@omnyo/shared-ui/button";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const behavior = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "platform-behavior.css"),
  "utf8",
);

let sheet: HTMLStyleElement;

let fixture: HTMLDivElement;

function styleOf(id: string): CSSStyleDeclaration {
  const element = fixture.querySelector("#" + id);

  if (!element) throw new Error("Missing platform behavior fixture: " + id);

  return getComputedStyle(element);
}

beforeEach(() => {
  sheet = document.createElement("style");
  sheet.textContent =
    ".cursor-grab { cursor: grab; } .cursor-pointer { cursor: pointer; }\n" +
    behavior;
  document.head.append(sheet);

  fixture = document.createElement("div");
  fixture.innerHTML = `
    <header class="omnyo-window-drag">
      <button id="button">Open</button>
      <button id="grip" class="cursor-grab">Move</button>
      <input id="input" />
    </header>
    <div id="role" role="button" class="cursor-pointer">Open</div>
    <a id="link" href="/docs">Docs</a>
    <div data-sidebar="sidebar">
      <a id="row" href="/threads/1">Chat</a>
    </div>
    <img id="image" alt="" />
  `;
  document.body.append(fixture);
});

afterEach(() => {
  delete document.documentElement.dataset.desktopPlatform;
  delete document.documentElement.dataset.nativePlatform;
  sheet.remove();
  fixture.remove();
});

describe("desktop platform behavior", () => {
  it("applies native cursors and keeps chrome out of text selection", () => {
    document.documentElement.dataset.desktopPlatform = "macos";

    expect(styleOf("button").cursor).toBe("default");
    expect(styleOf("role").cursor).toBe("default");
    expect(styleOf("link").cursor).toBe("pointer");
    expect(styleOf("row").cursor).toBe("default");
    expect(styleOf("grip").cursor).toBe("grab");
    expect(styleOf("button").userSelect).toBe("none");
    expect(styleOf("input").userSelect).toBe("text");
  });

  it("keeps the pointer on the shared Button link variant", () => {
    document.documentElement.dataset.desktopPlatform = "macos";
    const view = render(<Button variant="link">Link-styled action</Button>);

    try {
      expect(
        getComputedStyle(
          view.getByRole("button", { name: "Link-styled action" }),
        ).cursor,
      ).toBe("pointer");
    } finally {
      view.unmount();
    }
  });

  it("scopes drag declarations to desktop chrome", () => {
    expect(behavior).toMatch(
      /html\[data-desktop-platform\] :is\(img, svg\)[^{]+\{\s*-webkit-user-drag: none;/,
    );
    expect(behavior).toMatch(
      /html\[data-desktop-platform\]\s*:is\(\.omnyo-window-drag, \[data-sidebar-header-slot\]\)[^{]+\{\s*-webkit-app-region: no-drag;\s*app-region: no-drag;/,
    );
  });

  it("leaves the web cursor and selection behavior in place", () => {
    expect(styleOf("role").cursor).toBe("pointer");
    expect(styleOf("grip").cursor).toBe("grab");
    expect(styleOf("button").userSelect).not.toBe("none");
  });

  it("keeps chrome out of text selection on native mobile platforms while keeping inputs selectable", () => {
    document.documentElement.dataset.nativePlatform = "ios";

    expect(styleOf("button").userSelect).toBe("none");
    expect(getComputedStyle(fixture.querySelector("header")!).userSelect).toBe(
      "none",
    );
    expect(
      getComputedStyle(fixture.querySelector('[data-sidebar="sidebar"]')!)
        .userSelect,
    ).toBe("none");
    expect(styleOf("input").userSelect).toBe("text");
  });
});

it("keeps section navigation and open menus out of macOS sidebar hover suppression", () => {
  const hoverRule = behavior.match(
    /html\[data-desktop-platform="macos"\]\s*\.omnyo-sidebar-interactive-row:hover:not\(\s*\[data-section-nav\],\s*:has\(\[data-state="open"\]\)\s*\)\s*\{([^}]+)\}/,
  );

  expect(hoverRule?.[1]).toContain("background-color: transparent");
  expect(hoverRule?.[1]).toContain("color: inherit");
  expect(hoverRule?.[1]).not.toContain("background-image");
  expect(behavior).not.toMatch(
    /html\[data-desktop-platform="(?:windows|linux)"\][^{]+omnyo-sidebar-interactive-row/,
  );
});

it("preserves neutral and emphasized selection while removing working paint", () => {
  const appCss = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "app.css"),
    "utf8",
  );

  expect(appCss).not.toContain(".omnyo-sidebar-working-row {");
  expect(appCss).not.toMatch(/timeline-accent\) 22%/);
  expect(appCss).toContain("var(--sidebar-selected)");
  expect(appCss).toMatch(
    /html\[data-window-focused="true"\]\s*\[data-sidebar="content"\]:focus-within\s*\.omnyo-sidebar-selected-row/,
  );
  expect(appCss).toContain("--timeline-accent: currentColor");
  expect(appCss).toContain("var(--system-selection-foreground)");
});
