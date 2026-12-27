import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_THEME,
  THEME_COLORS,
  THEME_INIT,
  THEME_STORAGE_KEY,
  currentTheme,
  setTheme,
  subscribeTheme,
  watchTheme,
} from "./theme";

const landingCss = readFileSync(
  new URL("../landing/landing.css", import.meta.url),
  "utf8",
);

interface Meta {
  media: string;
  content: string;
  setAttribute: (name: string, value: string) => void;
}

function fakeBrowser({
  osDark,
  stored = null,
  storageThrows = false,
  initialDark = true,
}: {
  osDark: boolean;
  stored?: string | null;
  storageThrows?: boolean;
  initialDark?: boolean;
}) {
  const classes = new Set<string>(initialDark ? ["dark"] : []);
  const values = new Map<string, string>();
  const schemeListeners = new Set<() => void>();
  const windowListeners = new Set<(event: { key: string | null }) => void>();

  if (stored !== null) values.set(THEME_STORAGE_KEY, stored);

  const metas: Meta[] = ["light", "dark"].map((scheme) => {
    const meta: Meta = {
      media: `(prefers-color-scheme: ${scheme})`,
      content: scheme === "dark" ? THEME_COLORS.dark : THEME_COLORS.light,
      setAttribute: (_name, value) => {
        meta.content = value;
      },
    };

    return meta;
  });

  const media = {
    get matches() {
      return osDark;
    },
    addEventListener: (_type: string, listener: () => void) =>
      schemeListeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) =>
      schemeListeners.delete(listener),
  };

  const guard = () => {
    if (storageThrows) throw new Error("SecurityError");
  };

  const browser = {
    classes,
    values,
    metas,
    document: {
      documentElement: {
        classList: {
          add: (name: string) => classes.add(name),
          contains: (name: string) => classes.has(name),
          toggle: (name: string, force: boolean) => {
            if (force) classes.add(name);
            else classes.delete(name);

            return force;
          },
        },
      },
      querySelectorAll: () => metas,
    },
    matchMedia: (query: string) =>
      query === "(prefers-color-scheme: dark)"
        ? media
        : { ...media, matches: false },
    localStorage: {
      getItem: (key: string) => {
        guard();

        return values.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        guard();
        values.set(key, value);
      },
      removeItem: (key: string) => {
        guard();
        values.delete(key);
      },
    },
    window: {
      addEventListener: (
        _type: string,
        listener: (event: { key: string | null }) => void,
      ) => windowListeners.add(listener),
      removeEventListener: (
        _type: string,
        listener: (event: { key: string | null }) => void,
      ) => windowListeners.delete(listener),
    },
    setOsDark: (dark: boolean) => {
      osDark = dark;

      for (const listener of schemeListeners) listener();
    },
    storageEvent: (key: string | null) => {
      for (const listener of windowListeners) listener({ key });
    },
  };

  return browser;
}

function install(browser: ReturnType<typeof fakeBrowser>) {
  vi.stubGlobal("document", browser.document);
  vi.stubGlobal("matchMedia", browser.matchMedia);
  vi.stubGlobal("localStorage", browser.localStorage);
  vi.stubGlobal("window", browser.window);

  return browser;
}

function runThemeInit(browser: ReturnType<typeof fakeBrowser>) {
  new Function("document", "matchMedia", "localStorage", THEME_INIT)(
    browser.document,
    browser.matchMedia,
    browser.localStorage,
  );

  return browser;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("THEME_INIT", () => {
  it("defaults to dark regardless of system preference when no theme was chosen", () => {
    expect(DEFAULT_THEME).toBe("dark");
    expect(
      runThemeInit(fakeBrowser({ osDark: true, initialDark: false })).classes,
    ).toEqual(new Set(["dark"]));
    expect(
      runThemeInit(fakeBrowser({ osDark: false, initialDark: false })).classes,
    ).toEqual(new Set(["dark"]));
    expect(landingCss).toMatch(/\n\.dark \{\n  color-scheme: dark;\n  --bg: /u);
  });

  it("applies a chosen theme over the default and tints the browser to match", () => {
    const dark = runThemeInit(
      fakeBrowser({ osDark: false, stored: "dark", initialDark: false }),
    );

    expect(dark.classes).toEqual(new Set(["dark"]));
    expect(dark.metas.map((meta) => meta.content)).toEqual([
      THEME_COLORS.dark,
      THEME_COLORS.dark,
    ]);

    const light = runThemeInit(
      fakeBrowser({ osDark: true, stored: "light", initialDark: true }),
    );

    expect(light.classes).toEqual(new Set());
    expect(light.metas.map((meta) => meta.content)).toEqual([
      THEME_COLORS.light,
      THEME_COLORS.light,
    ]);
  });

  it("falls back to dark when storage is blocked or holds another value", () => {
    expect(
      runThemeInit(
        fakeBrowser({ osDark: false, storageThrows: true, initialDark: false }),
      ).classes,
    ).toEqual(new Set(["dark"]));
    expect(
      runThemeInit(
        fakeBrowser({ osDark: false, stored: "sepia", initialDark: false }),
      ).classes,
    ).toEqual(new Set(["dark"]));
  });
});

describe("setTheme", () => {
  it("stores only a non-default choice and updates theme-color metas", () => {
    const browser = install(fakeBrowser({ osDark: false, initialDark: true }));
    const notified = vi.fn();
    const stop = subscribeTheme(notified);

    setTheme("light");

    expect(currentTheme()).toBe("light");
    expect(browser.values.get(THEME_STORAGE_KEY)).toBe("light");
    expect(browser.metas.map((meta) => meta.content)).toEqual([
      THEME_COLORS.light,
      THEME_COLORS.light,
    ]);

    setTheme("dark");

    expect(currentTheme()).toBe("dark");
    expect(browser.values.has(THEME_STORAGE_KEY)).toBe(false);
    expect(browser.metas.map((meta) => meta.content)).toEqual([
      THEME_COLORS.dark,
      THEME_COLORS.dark,
    ]);
    expect(notified).toHaveBeenCalledTimes(2);

    setTheme("dark");

    expect(notified).toHaveBeenCalledTimes(2);
    stop();
  });

  it("still switches the page when storage is blocked", () => {
    const browser = install(
      fakeBrowser({ osDark: false, storageThrows: true, initialDark: true }),
    );

    setTheme("light");

    expect(browser.classes).toEqual(new Set());
  });
});

describe("watchTheme", () => {
  it("stays dark regardless of system changes and honors explicit choices", () => {
    const browser = install(fakeBrowser({ osDark: false, initialDark: false }));
    const stop = watchTheme();

    expect(currentTheme()).toBe("dark");
    browser.setOsDark(true);
    browser.setOsDark(false);
    expect(currentTheme()).toBe("dark");

    setTheme("light");
    browser.setOsDark(true);
    expect(currentTheme()).toBe("light");

    stop();
    browser.values.delete(THEME_STORAGE_KEY);
    browser.storageEvent(THEME_STORAGE_KEY);
    browser.storageEvent(null);
    browser.setOsDark(true);
    expect(currentTheme()).toBe("light");
  });

  it("picks up a choice made in another tab", () => {
    const browser = install(fakeBrowser({ osDark: false, initialDark: true }));
    const stop = watchTheme();

    browser.values.set(THEME_STORAGE_KEY, "light");
    browser.storageEvent("unrelated");
    expect(currentTheme()).toBe("dark");

    browser.storageEvent(THEME_STORAGE_KEY);
    expect(currentTheme()).toBe("light");

    browser.values.clear();
    browser.storageEvent(null);
    expect(currentTheme()).toBe("dark");
    stop();
  });
});
