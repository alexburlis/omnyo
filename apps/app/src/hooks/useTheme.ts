import { getNativeShell } from "@/lib/native-shell/native-shell";
import type { BridgeAppearancePayload } from "@omnyo/client-core/mobile-bridge";
import * as React from "react";
import { getDefaultStore } from "jotai";
import { atomWithStorage } from "jotai/utils";
import {
  DARK_COLOR_SCHEME_QUERY,
  getMediaQuerySnapshot,
  subscribeMediaQuery,
} from "@omnyo/shared-ui/hooks/use-media-query";
import { createLocalStorageEnumStorage } from "@/lib/browser-storage";

export const THEME_STORAGE_KEY = "omnyo.theme";

export type Theme = "light" | "dark";

export type ThemePreference = Theme | "system";

type ThemeListener = () => void;

const themePreferenceStorage = createLocalStorageEnumStorage<ThemePreference>(
  (value): value is ThemePreference =>
    value === "light" || value === "dark" || value === "system",
);

const themePreferenceAtom = atomWithStorage<ThemePreference>(
  THEME_STORAGE_KEY,
  "system",
  themePreferenceStorage,
  { getOnInit: true },
);

function getThemePreference(): ThemePreference {
  return getDefaultStore().get(themePreferenceAtom);
}

function applyThemeClass(theme: Theme): void {
  if (typeof document === "undefined") return;
  document.documentElement.classList.toggle("dark", theme === "dark");
  syncThemeColorMeta();
  reportNativeAppearance();
}

function syncThemeColorMeta(): void {
  const meta = document.querySelector<HTMLMetaElement>(
    'meta[name="theme-color"]',
  );

  if (!meta || !document.body) return;
  const background = window.getComputedStyle(document.body).backgroundColor;

  if (!background || background === "rgba(0, 0, 0, 0)") return;
  meta.content = background;
}

export function refreshThemeColorMeta(): void {
  syncThemeColorMeta();
  reportNativeAppearance();
}

function getSystemTheme(): Theme {
  return getMediaQuerySnapshot(DARK_COLOR_SCHEME_QUERY) ? "dark" : "light";
}

function getPreferredTheme(): Theme {
  const themePreference = getThemePreference();

  return themePreference === "system" ? getSystemTheme() : themePreference;
}

export function setPreferredTheme(themePreference: ThemePreference): void {
  getDefaultStore().set(themePreferenceAtom, themePreference);
  applyThemeClass(getPreferredTheme());
  emitTheme();
}

let currentTheme: Theme = "light";

let currentThemePreference: ThemePreference = "system";

const themeSubscribers = new Set<ThemeListener>();

const themePreferenceSubscribers = new Set<ThemeListener>();

let initialized = false;

function emitTheme() {
  const nextThemePreference = getThemePreference();
  const nextTheme = getPreferredTheme();
  applyThemeClass(nextTheme);

  const themePreferenceChanged = nextThemePreference !== currentThemePreference;
  const themeChanged = nextTheme !== currentTheme;

  currentThemePreference = nextThemePreference;
  currentTheme = nextTheme;

  if (themePreferenceChanged) {
    themePreferenceSubscribers.forEach((listener) => listener());
  }

  if (themeChanged) {
    themeSubscribers.forEach((listener) => listener());
  }
}

function ensureThemeObserver() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;
  currentThemePreference = getThemePreference();
  currentTheme = getPreferredTheme();
  applyThemeClass(currentTheme);
  getDefaultStore().sub(themePreferenceAtom, emitTheme);

  subscribeMediaQuery(DARK_COLOR_SCHEME_QUERY, emitTheme);
}

export function initializePreferredTheme(): void {
  ensureThemeObserver();
}

function subscribePreferredTheme(listener: ThemeListener): () => void {
  ensureThemeObserver();
  themeSubscribers.add(listener);

  return () => {
    themeSubscribers.delete(listener);
  };
}

const PreferredThemeOverrideContext = React.createContext<Theme | null>(null);

export const PreferredThemeOverride = PreferredThemeOverrideContext.Provider;

const ignoreThemeChanges = () => () => {};

export function usePreferredTheme(): Theme {
  const override = React.useContext(PreferredThemeOverrideContext);

  return React.useSyncExternalStore<Theme>(
    override === null ? subscribePreferredTheme : ignoreThemeChanges,
    () => {
      if (override !== null) return override;

      if (typeof window === "undefined") return "light";
      currentTheme = getPreferredTheme();

      return currentTheme;
    },
    () => override ?? "light",
  );
}

function subscribeThemePreference(listener: ThemeListener): () => void {
  ensureThemeObserver();
  themePreferenceSubscribers.add(listener);

  return () => {
    themePreferenceSubscribers.delete(listener);
  };
}

export function useThemePreference(): ThemePreference {
  return React.useSyncExternalStore(
    subscribeThemePreference,
    getThemePreference,
    () => "system",
  );
}

let lastNativeAppearance: string | undefined;

export function reportNativeAppearance(force = false): void {
  const shell = getNativeShell();

  if (
    shell?.handshake.platform !== "ios" ||
    !shell.has("appearance") ||
    !document.body
  )
    return;
  const color = window.getComputedStyle(document.body).backgroundColor;
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true });

  if (!context)
    throw new Error("The native appearance canvas could not be created");
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const pixel = context.getImageData(0, 0, 1, 1).data;

  const hex = Array.from(pixel.slice(0, 3), (channel) =>
    channel.toString(16).padStart(2, "0"),
  ).join("");

  const payload: BridgeAppearancePayload = {
    preference: getThemePreference(),
    scheme: getPreferredTheme(),
    canvas: `#${hex}`,
  };

  const signature = JSON.stringify(payload);

  if (!force && signature === lastNativeAppearance) return;
  shell.post({ type: "appearance", ...payload });
  lastNativeAppearance = signature;
}
