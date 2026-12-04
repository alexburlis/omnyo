import type { ExperimentalVisibleAppContext, experimental_AppContext } from "@omnyo/plugin-sdk/app";
import {
  MAX_RECENT_CLIENT_ERRORS,
  type BugContextSnapshot,
  type BugContextView,
  type ClientErrorEntry,
} from "./contract.ts";
import { scrubText } from "./scrub.ts";

export interface ContextChip {
  label: string;
  value: string;
}

export interface NormalizedRoute {
  routePath: string;
  routePattern: string;
}

export interface DetectedAppearance {
  colorScheme: "dark" | "light";
  themeClass: string | null;
}

export interface ClientErrorBufferHandle {
  read: () => readonly ClientErrorEntry[];
  dispose: () => void;
}

const UUID_SEGMENT_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const ID_PREFIX_SEGMENT_PATTERN =
  /^(?:thr|proj|env|host|msg|turn|run|job|batch|sec|grp)_[A-Za-z0-9_-]{3,}$/u;

const LONG_OPAQUE_SEGMENT_PATTERN = /^[a-f0-9]{16,}$/iu;

const PARAMETERIZED_PARENTS = new Map<string, string>([
  ["threads", ":threadId"],
  ["projects", ":projectId"],
  ["environments", ":environmentId"],
  ["hosts", ":hostId"],
  ["plugins", ":pluginId"],
  ["sessions", ":sessionId"],
]);

export function normalizeRoutePath(rawPathname: string): NormalizedRoute {
  const withoutHash = rawPathname.split("#", 1)[0] ?? "/";
  const withoutQuery = withoutHash.split("?", 1)[0] ?? "/";

  const cleanedPath = scrubText(
    withoutQuery.startsWith("/") ? withoutQuery : `/${withoutQuery}`,
    undefined,
    240,
  );

  const segments = cleanedPath.split("/").filter((part) => part.length > 0);
  const patternSegments: string[] = [];

  for (let index = 0; index < segments.length; index += 1) {
    const segment = segments[index];

    if (segment === undefined) continue;

    const prev = index > 0 ? segments[index - 1] : undefined;
    const paramToken = prev !== undefined ? PARAMETERIZED_PARENTS.get(prev) : undefined;

    if (paramToken !== undefined) {
      patternSegments.push(paramToken);
    } else if (
      UUID_SEGMENT_PATTERN.test(segment) ||
      ID_PREFIX_SEGMENT_PATTERN.test(segment) ||
      LONG_OPAQUE_SEGMENT_PATTERN.test(segment)
    ) {
      patternSegments.push(":id");
    } else {
      patternSegments.push(segment);
    }
  }

  return {
    routePath: cleanedPath === "" ? "/" : cleanedPath,
    routePattern: patternSegments.length === 0 ? "/" : `/${patternSegments.join("/")}`,
  };
}

export function extractQueryKeys(search: string): string[] {
  if (search.trim() === "") return [];

  const params = new URLSearchParams(search);
  const keys = new Set<string>();

  for (const key of params.keys()) {
    const cleanKey = key.trim().slice(0, 60);

    if (cleanKey !== "") {
      keys.add(cleanKey);
    }

    if (keys.size >= 20) break;
  }

  return [...keys];
}

export function inferViewFromRoute(routePath: string): BugContextView {
  if (routePath === "/" || routePath === "/compose") return "compose";

  if (routePath.startsWith("/threads/")) return "thread";

  if (routePath.startsWith("/settings")) return "settings";

  if (routePath.startsWith("/archive")) return "archive";

  if (routePath.startsWith("/tools")) return "tools";

  if (routePath.startsWith("/plugins/")) return "plugin";

  return "other";
}

function summarizeUserAgent(userAgent: string): string {
  const cleaned = scrubText(userAgent, undefined, 160).replace(/\s+/gu, " ").trim();

  return cleaned === "" ? "browser" : cleaned;
}

function detectSurface(win: Window): "desktop" | "web" {
  if ("omnyoDesktop" in win) return "desktop";

  if (/Electron/iu.test(win.navigator.userAgent)) return "desktop";

  return "web";
}

function detectAppearance(doc: Document): DetectedAppearance {
  const root = doc.documentElement;
  const classList = [...root.classList];
  const dataTheme = root.getAttribute("data-theme")?.trim() ?? "";

  const isLight =
    classList.includes("light") ||
    dataTheme.toLowerCase() === "light" ||
    (!classList.includes("dark") && root.style.colorScheme.toLowerCase() === "light");

  const themeToken =
    classList.find(
      (name) =>
        name !== "dark" &&
        name !== "light" &&
        (name.startsWith("theme-") || name.includes("theme")),
    ) ?? (dataTheme !== "" ? dataTheme.slice(0, 80) : null);

  return {
    colorScheme: isLight ? "light" : "dark",
    themeClass: themeToken,
  };
}

function isSidebarVisible(doc: Document): boolean {
  const sidebar = doc.querySelector('[data-sidebar="sidebar"]');

  if (!(sidebar instanceof HTMLElement)) return false;

  const rect = sidebar.getBoundingClientRect();

  return rect.width > 0 && rect.height > 0;
}

export function installClientErrorBuffer(
  targetWindow: Window = window,
  onChange?: () => void,
): ClientErrorBufferHandle {
  const buffer: ClientErrorEntry[] = [];

  const push = (entry: ClientErrorEntry) => {
    buffer.push(entry);

    if (buffer.length > MAX_RECENT_CLIENT_ERRORS) {
      buffer.splice(0, buffer.length - MAX_RECENT_CLIENT_ERRORS);
    }

    onChange?.();
  };

  const onError = (event: ErrorEvent) => {
    const rawName = event.error instanceof Error ? event.error.name : "ErrorEvent";

    const rawMessage = event.error instanceof Error ? event.error.message : event.message;

    push({
      kind: "error",
      name: scrubText(rawName || "Error", undefined, 80),
      message: scrubText(rawMessage || "Uncaught script error", undefined, 300),
      at: new Date().toISOString(),
    });
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    const rawName = reason instanceof Error ? reason.name : "UnhandledRejection";

    const rawMessage = reason instanceof Error ? reason.message : String(reason);

    push({
      kind: "unhandledrejection",
      name: scrubText(rawName || "UnhandledRejection", undefined, 80),
      message: scrubText(rawMessage || "Unhandled promise rejection", undefined, 300),
      at: new Date().toISOString(),
    });
  };

  targetWindow.addEventListener("error", onError);
  targetWindow.addEventListener("unhandledrejection", onRejection);

  return {
    read: () => [...buffer],
    dispose: () => {
      targetWindow.removeEventListener("error", onError);
      targetWindow.removeEventListener("unhandledrejection", onRejection);
    },
  };
}

export interface CaptureCurrentContextArgs {
  visibleContext?: ExperimentalVisibleAppContext | null;
  appContext?: experimental_AppContext | null;
  recentErrors: readonly ClientErrorEntry[];
  doc?: Document;
  win?: Window;
}

export function captureCurrentContext(args: CaptureCurrentContextArgs): BugContextSnapshot {
  const win = args.win ?? window;
  const doc = args.doc ?? document;
  const { routePath, routePattern } = normalizeRoutePath(win.location.pathname);
  const queryKeys = extractQueryKeys(win.location.search);
  const view = args.visibleContext?.view ?? inferViewFromRoute(routePath);

  const projectId = args.visibleContext?.projectId ?? args.appContext?.projectId ?? null;

  const threadId = args.visibleContext?.threadId ?? args.appContext?.threadId ?? null;

  const width = Math.max(1, Math.round(win.innerWidth || 1280));
  const height = Math.max(1, Math.round(win.innerHeight || 800));
  const rawDpr = win.devicePixelRatio;
  const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(8, rawDpr) : 1;

  const webRelease =
    doc.querySelector('meta[name="omnyo-web-release"]')?.getAttribute("content")?.trim() || null;

  const sourceRevision =
    doc.querySelector('meta[name="omnyo-web-source"]')?.getAttribute("content")?.trim() || null;

  // Omit visibleContext.panel.label so open file names or thread titles are never attached.
  const panel =
    args.visibleContext?.panel !== null && args.visibleContext?.panel !== undefined
      ? {
          kind: args.visibleContext.panel.kind,
          hasResource: args.visibleContext.panel.resourceId !== null,
        }
      : null;

  return {
    capturedAt: new Date().toISOString(),
    routePath,
    routePattern,
    queryKeys,
    view,
    projectId,
    threadId,
    panel,
    surface: detectSurface(win),
    viewport: {
      width,
      height,
      dpr,
      isCompact: width < 768,
    },
    appearance: detectAppearance(doc),
    layout: {
      splitPaneCount: doc.querySelectorAll("[data-thread-window]").length,
      openDialogCount: doc.querySelectorAll('[role="dialog"]').length,
      sidebarVisible: isSidebarVisible(doc),
    },
    clientRelease: {
      webRelease: webRelease === null ? null : webRelease.slice(0, 80),
      sourceRevision: sourceRevision === null ? null : sourceRevision.slice(0, 80),
      userAgentSummary: summarizeUserAgent(win.navigator.userAgent),
    },
    recentErrors: [...args.recentErrors].slice(-MAX_RECENT_CLIENT_ERRORS),
  };
}

const VIEW_LABELS: Record<BugContextView, string> = {
  compose: "New chat",
  thread: "Chat",
  settings: "Settings",
  archive: "Archive",
  tools: "Tools",
  plugin: "Plugin",
  other: "Workspace",
};

export function summarizeContextChips(context: BugContextSnapshot): ContextChip[] {
  const chips: ContextChip[] = [
    { label: "View", value: VIEW_LABELS[context.view] },
    { label: "Route", value: context.routePattern },
    {
      label: "Viewport",
      value: `${context.viewport.width}×${context.viewport.height}`,
    },
    {
      label: "Theme",
      value: context.appearance.colorScheme === "dark" ? "Dark" : "Light",
    },
  ];

  if (context.panel !== null) {
    chips.push({ label: "Panel", value: context.panel.kind });
  }

  if (context.layout.splitPaneCount > 1) {
    chips.push({
      label: "Splits",
      value: String(context.layout.splitPaneCount),
    });
  }

  if (context.recentErrors.length > 0) {
    chips.push({
      label: "Errors",
      value: `${context.recentErrors.length} recent`,
    });
  }

  return chips;
}
