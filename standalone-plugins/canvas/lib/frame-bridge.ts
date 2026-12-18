import type { IslandAccent } from "../contract";
import { themeVariables } from "./frame-document";

type FrameMessageHandler = (event: MessageEvent) => void;

const frameListeners = new Map<MessageEventSource, { handle: FrameMessageHandler }>();

let listening = false;

function handleWindowMessage(event: MessageEvent) {
  if (event.source === null) return;

  frameListeners.get(event.source)?.handle(event);
}

export function registerFrameWindow(
  win: MessageEventSource | null | undefined,
  handler: FrameMessageHandler,
): () => void {
  if (win === null || win === undefined) return () => {};

  const registration = { handle: handler };

  frameListeners.set(win, registration);

  if (!listening) {
    window.addEventListener("message", handleWindowMessage);
    listening = true;
  }

  return () => {
    if (frameListeners.get(win) === registration) frameListeners.delete(win);

    if (frameListeners.size === 0 && listening) {
      window.removeEventListener("message", handleWindowMessage);
      listening = false;
    }
  };
}

interface ThemeSnapshot {
  key: string;
  colorScheme: string;
  variables: Map<string, string>;
  accents: Map<string, string>;
}

const accentKeys = ["slate", "blue", "teal", "amber", "violet", "rose"] as const;

let cachedTheme: ThemeSnapshot | null = null;

let themeObserver: MutationObserver | null = null;

function readRootKey(root: HTMLElement): string {
  return `${root.className}\0${root.getAttribute("style") ?? ""}\0${root.getAttribute("data-theme") ?? ""}`;
}

function ensureThemeObserver(root: HTMLElement) {
  if (themeObserver !== null || typeof MutationObserver === "undefined") return;

  themeObserver = new MutationObserver(() => {
    cachedTheme = null;
  });

  themeObserver.observe(root, {
    attributes: true,
    attributeFilter: ["class", "style", "data-theme"],
  });
}

function readThemeSnapshot(): ThemeSnapshot {
  const root = document.documentElement;
  const key = readRootKey(root);

  if (cachedTheme !== null && cachedTheme.key === key) return cachedTheme;

  ensureThemeObserver(root);
  const styles = getComputedStyle(root);
  const variables = new Map<string, string>();

  for (const name of themeVariables) variables.set(name, styles.getPropertyValue(name).trim());

  const accents = new Map<string, string>();

  for (const accent of accentKeys) {
    const value = styles.getPropertyValue(`--cnv-accent-${accent}`).trim();

    if (value !== "") accents.set(accent, value);
  }

  cachedTheme = { key, colorScheme: styles.colorScheme, variables, accents };

  return cachedTheme;
}

export function themeFrameVariables(accent?: IslandAccent) {
  const snapshot = readThemeSnapshot();

  const accentValue =
    accent === undefined || accent === "neutral" ? "" : (snapshot.accents.get(accent) ?? "");

  if (accentValue === "")
    return { colorScheme: snapshot.colorScheme, variables: snapshot.variables };

  const variables = new Map(snapshot.variables);
  variables.set("--canvas-accent", accentValue);

  return { colorScheme: snapshot.colorScheme, variables };
}
