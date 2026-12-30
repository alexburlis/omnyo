// @vitest-environment jsdom

import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);

const sharedUiIconDir = dirname(require.resolve("@omnyo/shared-ui/icon"));

type IconModule = typeof import("@omnyo/shared-ui/icon");

type IconRegistryModule = typeof import("@omnyo/shared-ui/icon-registry");

type IconExtendedModule = typeof import("@omnyo/shared-ui/icon-extended");

async function freshIconModules(): Promise<{
  icon: IconModule;
  registry: IconRegistryModule;
}> {
  vi.resetModules();

  const [icon, registry] = await Promise.all([
    import("@omnyo/shared-ui/icon"),
    import("@omnyo/shared-ui/icon-registry"),
  ]);

  return { icon, registry };
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  cleanup();
  vi.resetModules();
});

describe("Icon core/extended split", () => {
  it("animates the busy ring using only compositor transforms on the 2s steps(24) clock", () => {
    const spinnerCss = readFileSync(
      join(sharedUiIconDir, "spinner.css"),
      "utf8",
    );

    expect(spinnerCss).toContain("--spinner-turn: 2s;");
    expect(spinnerCss).toMatch(
      /animation:\s*omnyo-spinner-turn var\(--spinner-turn\) steps\(24\) infinite;/,
    );

    const style = document.createElement("style");
    style.textContent = spinnerCss;
    document.head.append(style);

    try {
      const keyframes = Array.from(style.sheet!.cssRules).filter(
        (rule): rule is CSSKeyframesRule =>
          rule.type === CSSRule.KEYFRAMES_RULE,
      );

      expect(keyframes.map((rule) => rule.name)).toEqual([
        "omnyo-spinner-turn",
      ]);

      const animatedProperties = keyframes.flatMap((rule) =>
        Array.from(rule.cssRules).flatMap((step) =>
          Array.from((step as CSSKeyframeRule).style),
        ),
      );

      expect(new Set(animatedProperties)).toEqual(new Set(["transform"]));
    } finally {
      style.remove();
    }
  });

  it("locks .omnyo-spinner animation startTime to 0 safely when CSSAnimation is available", async () => {
    const { icon } = await freshIconModules();

    const view = render(
      <icon.Icon
        name="Spinner"
        aria-label="Working"
        className="size-4 animate-spin"
      />,
    );

    const mark = view.getByRole("img", { name: "Working" });

    class FakeCSSAnimation {
      animationName: string;
      startTime: number | null = 123;

      constructor(animationName: string) {
        this.animationName = animationName;
      }
    }

    const spinnerAnim = new FakeCSSAnimation("omnyo-spinner-turn");
    const otherAnim = new FakeCSSAnimation("other");
    const getAnimations = vi.fn(() => [spinnerAnim, otherAnim]);

    vi.stubGlobal("CSSAnimation", FakeCSSAnimation);
    Object.defineProperty(window, "CSSAnimation", {
      configurable: true,
      value: FakeCSSAnimation,
    });
    Object.defineProperty(mark, "getAnimations", {
      configurable: true,
      value: getAnimations,
    });

    try {
      const hasNativeAnimationEvent = "AnimationEvent" in window;

      if (!hasNativeAnimationEvent && "WebkitAnimation" in mark.style) {
        mark.dispatchEvent(
          new Event("webkitAnimationStart", { bubbles: true }),
        );
      } else {
        fireEvent.animationStart(mark);
      }

      expect(getAnimations).toHaveBeenCalledOnce();
      expect(spinnerAnim.startTime).toBe(0);
      expect(otherAnim.startTime).toBe(123);
    } finally {
      vi.unstubAllGlobals();
      Reflect.deleteProperty(window, "CSSAnimation");
    }
  });

  it.each(["Loading", "Spinner"])(
    "animates only busy %s icons",
    async (name) => {
      const { icon } = await freshIconModules();
      const view = render(<icon.Icon name={name} className="size-4" />);
      expect(view.container.querySelector("svg")).not.toBeNull();
      view.rerender(
        <icon.Icon
          name={name}
          aria-label="Working"
          className="size-4 animate-spin"
        />,
      );
      const mark = view.getByRole("img", { name: "Working" });
      expect(mark.getAttribute("data-icon")).toBe(name);
      expect(mark.matches(".omnyo-spinner.size-4[data-icon-root]")).toBe(true);
      view.rerender(<icon.Icon name="ChevronRight" className="animate-spin" />);
      expect(view.container.querySelector(".omnyo-spinner")).toBeNull();
    },
  );

  it("renders a core glyph synchronously before the extended registry loads", async () => {
    const { icon, registry } = await freshIconModules();
    expect(registry.getExtendedIcons()).toBeNull();

    const view = render(<icon.Icon name="ChevronRight" aria-hidden />);
    const svg = view.container.querySelector("svg[data-icon=ChevronRight]");
    expect(svg).not.toBeNull();
    expect(svg?.childElementCount).toBeGreaterThan(0);
    expect(svg?.hasAttribute("data-icon-pending")).toBe(false);
    expect(registry.getExtendedIcons()).toBeNull();
  });

  it("renders an extended glyph as a same-size placeholder, then fills it in when the registry loads", async () => {
    const { icon, registry } = await freshIconModules();

    const view = render(<icon.Icon name="Palette" aria-hidden />);
    const pending = view.container.querySelector("svg[data-icon=Palette]");
    expect(pending).not.toBeNull();
    expect(pending?.hasAttribute("data-icon-pending")).toBe(true);
    expect(pending?.childElementCount).toBe(0);
    expect(pending?.getAttribute("width")).toBe("24");
    expect(pending?.getAttribute("height")).toBe("24");

    await act(async () => {
      await vi.waitUntil(() => registry.getExtendedIcons() !== null, {
        timeout: 5000,
      });
    });

    expect(registry.getExtendedIcons()).not.toBeNull();
    await expect(icon.preloadExtendedIcons()).resolves.toBeUndefined();
    const loaded = view.container.querySelector("svg[data-icon=Palette]");
    expect(loaded?.hasAttribute("data-icon-pending")).toBe(false);
    expect(loaded?.childElementCount).toBeGreaterThan(0);
  });

  it("renders distinct built-in artwork for every navigation destination", async () => {
    const { icon } = await freshIconModules();
    await icon.preloadExtendedIcons();

    const names: IconModule["ICON_NAMES"] = Object.values(NAVIGATION_ICONS);

    const view = render(
      <>
        {names.map((name) => (
          <icon.Icon key={name} name={name} aria-hidden />
        ))}
      </>,
    );

    const artwork = names.map((name) => {
      const glyph = view.container.querySelector(`svg[data-icon="${name}"]`);
      expect(glyph?.hasAttribute("data-icon-pending"), name).toBe(false);
      expect(glyph?.childElementCount, name).toBeGreaterThan(0);

      return glyph?.innerHTML;
    });

    expect(new Set(artwork).size).toBe(names.length);
  });

  it("keeps ICON_NAMES equal to the disjoint union of the core and extended maps", async () => {
    const { icon, registry } = await freshIconModules();

    const extended: IconExtendedModule =
      await import("@omnyo/shared-ui/icon-extended");

    const extendedKeys = Object.keys(extended.EXTENDED_ICON_MAP).sort();
    expect(extendedKeys).toEqual([...registry.EXTENDED_ICON_NAMES].sort());
    expect(new Set(icon.ICON_NAMES).size).toBe(icon.ICON_NAMES.length);

    for (const name of registry.EXTENDED_ICON_NAMES) {
      expect(icon.ICON_NAMES).toContain(name);
    }

    for (const name of registry.EXTENDED_ICON_NAMES) {
      expect(extended.EXTENDED_ICON_MAP[name].length).toBeGreaterThan(0);
    }
  });

  it("keeps the extended artwork off the static import graph of the boot modules", () => {
    const iconSource = readFileSync(join(sharedUiIconDir, "icon.tsx"), "utf8");

    const registrySource = readFileSync(
      join(sharedUiIconDir, "icon-registry.ts"),
      "utf8",
    );

    expect(iconSource).not.toMatch(/from\s+["']\.\/icon-extended(?:\.js)?["']/);
    expect(iconSource).toMatch(
      /import\(\s*["']\.\/icon-extended(?:\.js)?["']\s*\)/,
    );
    expect(registrySource).not.toMatch(/@hugeicons\/core-free-icons/);
    expect(registrySource).not.toMatch(
      /from\s+["']\.\/icon-extended(?:\.js)?["']/,
    );
  });
});
