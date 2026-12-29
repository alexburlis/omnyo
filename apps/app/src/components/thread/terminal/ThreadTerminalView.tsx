import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type TouchEvent as ReactTouchEvent,
} from "react";
import "@xterm/xterm/css/xterm.css";
import type {
  IDisposable,
  ITerminalAddon,
  ITheme,
  Terminal as XTermTerminal,
} from "@xterm/xterm";
import type { FitAddon } from "@xterm/addon-fit";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { useMediaQuery } from "@omnyo/shared-ui/hooks/use-media-query";
import { appToast } from "@/components/ui/app-toast";
import { WebLinkContextMenuItems } from "@/components/ui/web-link-context-menu-items";
import type {
  TerminalServerMessage,
  TerminalSession,
} from "@omnyo/server-contract";
import { useAppThemeEpoch } from "@/hooks/useAppTheme";
import { usePreferredTheme } from "@/hooks/useTheme";
import type { MarkdownPreviewLinkHandler } from "@/components/ui/markdown-link";
import {
  openUrlInExternalBrowser,
  useInAppBrowserOpener,
} from "@/lib/url-open-routing";
import { decodeBase64Bytes } from "@/lib/base64-bytes";
import { useAppNavigationHost } from "@/lib/app-navigation-host";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  anchorPointFromMouseEvent,
  selectionAnchorFromPointerRelease,
  type MessageProseSelection,
  type SelectionAnchor,
  type SelectionAnchorPoint,
} from "@/components/thread/timeline/SelectableMessageProse.js";
import { TimelineSelectionMenu } from "@/components/thread/timeline/TimelineSelectionMenu.js";
import { buildTerminalWebSocketUrl } from "./terminal-websocket-url";
import { encodeTerminalInputChunks } from "@/lib/terminal-input-encoding";
import { TerminalWebSocketTransport } from "@omnyo/client-core";
import { useAppCommandKeyDispatch } from "@/components/commands/AppCommandProvider";
import { loadTerminalCore } from "./terminal-core";
import { createTerminalAppCommandKeyHandler } from "./terminal-app-command-keys";
import { TerminalLinkOpenDialog } from "./TerminalLinkOpenDialog";
import { TerminalMobileControls } from "./TerminalMobileControls";
import {
  applyTerminalControl,
  encodeTerminalArrow,
} from "./terminal-mobile-input";
import { forwardLateImeInput } from "./terminal-late-ime-input";
import {
  type ParkedTerminalRuntime,
  parkTerminalRuntime,
  takeParkedTerminalRuntime,
} from "@/lib/terminal-runtime-cache";
import {
  createTerminalOsc8LinkHandler,
  requestTerminalLinkOpen,
  type TerminalLinkTarget,
} from "./terminal-links";

type TerminalLinkOpenMode = "default" | "external" | "in-app";

interface PendingTerminalLinkState {
  target: TerminalLinkTarget;
  openMode: TerminalLinkOpenMode;
}

export const TERMINAL_FONT_FAMILY =
  '"JetBrainsMono Nerd Font Mono", "MesloLGS NF", "Symbols Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace';

const TERMINAL_FONT_CSS_VARIABLE = "--font-terminal";

const TERMINAL_UNICODE_VERSION = "11";

export const TERMINAL_ALLOW_PROPOSED_API = true;

const TERMINAL_TOUCH_FOCUS_MAX_DURATION_MS = 700;

const TERMINAL_TOUCH_FOCUS_MOVEMENT_THRESHOLD_PX = 10;

export const TERMINAL_RESIZE_DEBOUNCE_MS = 120;

type TerminalFitScheduler = () => void;

interface ShouldFocusTerminalAfterAsyncMountArgs {
  currentFocusIsAvailable: boolean;
  hasExplicitFocusRequest: boolean;
  focusMovedDuringMount: boolean;
  isPanelOpen: boolean;
}

export function shouldFocusTerminalAfterAsyncMount({
  currentFocusIsAvailable,
  hasExplicitFocusRequest,
  focusMovedDuringMount,
  isPanelOpen,
}: ShouldFocusTerminalAfterAsyncMountArgs): boolean {
  if (!isPanelOpen) {
    return false;
  }

  if (focusMovedDuringMount && currentFocusIsAvailable) {
    return false;
  }

  return hasExplicitFocusRequest || !currentFocusIsAvailable;
}

interface WebglRendererAddon extends ITerminalAddon {
  onContextLoss: (listener: () => void) => IDisposable;
}

type TerminalAddonLoader = Pick<XTermTerminal, "loadAddon">;

interface TerminalWebglAddonModule {
  WebglAddon: new () => WebglRendererAddon;
}

type TerminalWebglAddonImporter = () => Promise<TerminalWebglAddonModule>;

export async function loadOptionalTerminalWebglAddon(
  importAddon: TerminalWebglAddonImporter,
): Promise<TerminalWebglAddonModule | null> {
  try {
    return await importAddon();
  } catch {
    return null;
  }
}

export function loadTerminalWebglRenderer(
  terminal: TerminalAddonLoader,
  createAddon: () => WebglRendererAddon,
): boolean {
  let addon: WebglRendererAddon | null = null;
  let contextLossDisposable: IDisposable | null = null;

  try {
    addon = createAddon();
    contextLossDisposable = addon.onContextLoss(() => {
      contextLossDisposable?.dispose();
      addon?.dispose();
    });
    terminal.loadAddon(addon);

    return true;
  } catch {
    contextLossDisposable?.dispose();
    addon?.dispose();

    return false;
  }
}

interface TerminalTouchPoint extends SelectionAnchorPoint {
  identifier: number;
}

interface TerminalTouchFocusGesture {
  identifier: number;
  maximumMovementPx: number;
  startedAt: number;
  startPoint: SelectionAnchorPoint;
}

interface FocusTerminalFromTouchReleaseArgs {
  changedTouches: readonly TerminalTouchPoint[];
  focus: () => void;
  gesture: TerminalTouchFocusGesture | null;
  releasedAt: number;
  remainingTouchCount: number;
}

function terminalTouchMovement(
  startPoint: SelectionAnchorPoint,
  currentPoint: SelectionAnchorPoint,
): number {
  return Math.hypot(
    currentPoint.x - startPoint.x,
    currentPoint.y - startPoint.y,
  );
}

export function startTerminalTouchFocusGesture(
  touches: readonly TerminalTouchPoint[],
  startedAt: number,
): TerminalTouchFocusGesture | null {
  const touch = touches.length === 1 ? touches[0] : undefined;

  if (touch === undefined) {
    return null;
  }

  return {
    identifier: touch.identifier,
    maximumMovementPx: 0,
    startedAt,
    startPoint: { x: touch.x, y: touch.y },
  };
}

export function updateTerminalTouchFocusGesture(
  gesture: TerminalTouchFocusGesture | null,
  touches: readonly TerminalTouchPoint[],
): TerminalTouchFocusGesture | null {
  const touch = touches.length === 1 ? touches[0] : undefined;

  if (
    gesture === null ||
    touch === undefined ||
    touch.identifier !== gesture.identifier
  ) {
    return null;
  }

  return {
    ...gesture,
    maximumMovementPx: Math.max(
      gesture.maximumMovementPx,
      terminalTouchMovement(gesture.startPoint, touch),
    ),
  };
}

export function focusTerminalFromTouchRelease({
  changedTouches,
  focus,
  gesture,
  releasedAt,
  remainingTouchCount,
}: FocusTerminalFromTouchReleaseArgs): boolean {
  if (remainingTouchCount !== 0) {
    return false;
  }

  const completedGesture = updateTerminalTouchFocusGesture(
    gesture,
    changedTouches,
  );

  if (completedGesture === null) {
    return false;
  }

  const duration = releasedAt - completedGesture.startedAt;

  if (
    duration < 0 ||
    duration >= TERMINAL_TOUCH_FOCUS_MAX_DURATION_MS ||
    completedGesture.maximumMovementPx >
      TERMINAL_TOUCH_FOCUS_MOVEMENT_THRESHOLD_PX
  ) {
    return false;
  }

  focus();

  return true;
}

function terminalTouchPoints(
  touches: ReactTouchEvent<HTMLDivElement>["touches"],
): TerminalTouchPoint[] {
  return Array.from(touches, (touch) => ({
    identifier: touch.identifier,
    x: touch.clientX,
    y: touch.clientY,
  }));
}

interface HasVisibleTerminalSizeArgs {
  containerElement: HTMLElement;
  entries?: readonly ResizeObserverEntry[];
}

function readResolvedCssColor(
  probe: HTMLElement,
  varName: string,
): string | undefined {
  const raw = getComputedStyle(document.documentElement)
    .getPropertyValue(varName)
    .trim();

  if (!raw) {
    return undefined;
  }

  probe.style.color = raw;

  return getComputedStyle(probe).color;
}

type TerminalCssVariableReader = (name: string) => string | undefined;

export function resolveTerminalFontFamily(
  get: TerminalCssVariableReader,
): string {
  const value = get(TERMINAL_FONT_CSS_VARIABLE)?.trim();

  return value || TERMINAL_FONT_FAMILY;
}

export function buildTerminalThemeFromCssColors(
  get: TerminalCssVariableReader,
): ITheme {
  return {
    background: get("--sidebar"),
    foreground: get("--foreground"),
    cursor: get("--foreground"),
    cursorAccent: get("--sidebar"),
    selectionBackground: get("--muted"),
    black: get("--ansi-0"),
    red: get("--ansi-1"),
    green: get("--ansi-2"),
    yellow: get("--ansi-3"),
    blue: get("--ansi-4"),
    magenta: get("--ansi-5"),
    cyan: get("--ansi-6"),
    white: get("--ansi-7"),
    brightBlack: get("--ansi-8"),
    brightRed: get("--ansi-9"),
    brightGreen: get("--ansi-10"),
    brightYellow: get("--ansi-11"),
    brightBlue: get("--ansi-12"),
    brightMagenta: get("--ansi-13"),
    brightCyan: get("--ansi-14"),
    brightWhite: get("--ansi-15"),
  };
}

function buildTerminalTheme(): ITheme {
  if (typeof document === "undefined") {
    return {};
  }

  const probe = document.createElement("span");
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  probe.style.pointerEvents = "none";
  document.body.appendChild(probe);
  const get = (name: string) => readResolvedCssColor(probe, name);
  const theme = buildTerminalThemeFromCssColors(get);
  probe.remove();

  return theme;
}

function readTerminalFontFamily(): string {
  if (typeof document === "undefined") {
    return TERMINAL_FONT_FAMILY;
  }

  return resolveTerminalFontFamily((name) =>
    getComputedStyle(document.documentElement).getPropertyValue(name),
  );
}

export function applyTerminalFontFamily(
  terminal: Pick<XTermTerminal, "options">,
  fontFamily: string,
  scheduleFit: TerminalFitScheduler,
): boolean {
  if (terminal.options.fontFamily === fontFamily) {
    return false;
  }

  terminal.options.fontFamily = fontFamily;
  scheduleFit();

  return true;
}

export function forceTerminalFontMeasurement(
  terminal: Pick<
    XTermTerminal,
    "options" | "clearTextureAtlas" | "refresh" | "rows"
  >,
): void {
  const fontFamily = terminal.options.fontFamily;
  terminal.options.fontFamily = `${fontFamily} `;
  terminal.options.fontFamily = fontFamily;
  terminal.clearTextureAtlas();
  terminal.refresh(0, terminal.rows - 1);
}

function fontFaceKey(fontFace: FontFace): string {
  return [
    fontFace.family,
    fontFace.style,
    fontFace.weight,
    fontFace.stretch,
    fontFace.unicodeRange,
  ].join("\u0000");
}

export function observeTerminalFontLoading(
  fontSet: Pick<
    FontFaceSet,
    "ready" | "addEventListener" | "removeEventListener"
  >,
  onFontsLoaded: () => void,
): () => void {
  let disposed = false;
  const measuredFontFaces = new Set<string>();

  const refresh = () => {
    if (!disposed) {
      onFontsLoaded();
    }
  };

  const handleLoadingDone = (event: FontFaceSetLoadEvent) => {
    let loadedNewFontFace = false;

    for (const fontFace of event.fontfaces) {
      const key = fontFaceKey(fontFace);

      if (!measuredFontFaces.has(key)) {
        measuredFontFaces.add(key);
        loadedNewFontFace = true;
      }
    }

    if (loadedNewFontFace) {
      refresh();
    }
  };

  fontSet.addEventListener("loadingdone", handleLoadingDone);
  void fontSet.ready.then(refresh);

  return () => {
    disposed = true;
    fontSet.removeEventListener("loadingdone", handleLoadingDone);
  };
}

interface ThreadTerminalViewProps {
  autoFocus: boolean;
  isPanelOpen: boolean;
  keepAlive?: boolean;
  occluded?: boolean;
  onAutoFocusHandled?: () => void;
  onOpenLink?: MarkdownPreviewLinkHandler;
  onSelectionAddToChat?: (text: string) => void;
  onSessionChange?: (session: TerminalSession) => void;
  onTitleChange?: TerminalTitleChangeHandler;
  session: TerminalSession;
}

type TerminalTitleChangeHandler = (title: string) => void;

type TerminalConnectionNotice = "reconnecting" | "reconnected";

const TERMINAL_RECONNECTING_NOTICE_DELAY_MS = 1_000;

const TERMINAL_RECONNECTED_NOTICE_DURATION_MS = 1_500;

interface WriteTerminalStatusArgs {
  terminal: XTermTerminal;
  text: string;
  onParsed?: () => void;
}

interface WriteTerminalSessionStatusNoticeArgs {
  lastNotice: TerminalSessionStatusNoticeRef;
  session: TerminalSession;
  terminal: XTermTerminal;
}

interface TerminalOutputWriteArgs {
  data: string | Uint8Array;
  isReplay: boolean;
  onParsed: () => void;
  replayWriteState: TerminalReplayWriteState;
  terminal: XTermTerminal;
}

interface ForwardTerminalDataArgs {
  data: string;
  onInput: (dataBase64: string) => void;
  replayWriteState: TerminalReplayWriteState;
  sessionStatus: TerminalSession["status"];
}

interface OpenTerminalWebLinkArgs {
  onOpenLink: MarkdownPreviewLinkHandler;
  uri: string;
}

interface TerminalContextMenuState {
  link: TerminalLinkTarget | null;
  selectionText: string;
}

interface CaptureTerminalContextMenuStateArgs {
  link: TerminalLinkTarget | null;
  terminal: Pick<XTermTerminal, "getSelection"> | null;
}

interface TerminalReplayWriteState {
  suppressedWriteCount: number;
  suppressingReply: boolean;
}

interface TerminalReplayState {
  nextSeq: number;
  version: number;
  screen: HTMLElement;
  renderSubscription: IDisposable | null;
}

type TerminalSessionStatusNotice = "exited";

type TerminalSessionStatusNoticeRef = {
  current: TerminalSessionStatusNotice | null;
};

interface HandleTerminalServerMessageArgs {
  acknowledgeOutput: (nextSeq: number) => void;
  message: TerminalServerMessage;
  onSessionChange?: (session: TerminalSession) => void;
  replay: TerminalReplayState;
  replayWriteState: TerminalReplayWriteState;
  terminal: XTermTerminal;
}

function forwardTerminalData({
  data,
  onInput,
  replayWriteState,
  sessionStatus,
}: ForwardTerminalDataArgs): void {
  if (replayWriteState.suppressingReply || sessionStatus !== "running") {
    return;
  }

  for (const dataBase64 of encodeTerminalInputChunks(data)) onInput(dataBase64);
}

function hasVisibleTerminalSize({
  containerElement,
  entries,
}: HasVisibleTerminalSizeArgs): boolean {
  const entry = entries?.[0];
  const width = entry?.contentRect.width ?? containerElement.clientWidth;
  const height = entry?.contentRect.height ?? containerElement.clientHeight;

  return width > 0 && height > 0;
}

function buildTerminalSelection({
  anchor,
  containerElement,
  text,
}: {
  anchor: SelectionAnchor | null;
  containerElement: HTMLElement;
  text: string;
}): MessageProseSelection | null {
  const trimmedText = text.trim();

  if (trimmedText.length === 0) {
    return null;
  }

  const selection: MessageProseSelection = {
    text: trimmedText,
    rect:
      anchor === null
        ? containerElement.getBoundingClientRect()
        : new DOMRect(anchor.point.x, anchor.point.y, 0, 0),
  };

  if (anchor !== null) {
    selection.anchorPoint = anchor.point;
    selection.anchorSide = anchor.side;
  }

  return selection;
}

function writeTerminalStatus({
  terminal,
  text,
  onParsed,
}: WriteTerminalStatusArgs): void {
  terminal.write(`\r\n\x1b[2m${text}\x1b[0m\r\n`, onParsed);
}

function hideTerminalReplay(replay: TerminalReplayState): void {
  replay.version += 1;
  replay.renderSubscription?.dispose();
  replay.renderSubscription = null;
  replay.screen.style.visibility = "hidden";
}

function revealTerminalReplay(
  replay: TerminalReplayState,
  terminal: XTermTerminal,
  version: number,
): void {
  if (
    version !== replay.version ||
    replay.screen.style.visibility !== "hidden"
  ) {
    return;
  }

  replay.renderSubscription?.dispose();
  replay.renderSubscription = terminal.onRender(() => {
    replay.renderSubscription?.dispose();
    replay.renderSubscription = null;

    if (version === replay.version) {
      replay.screen.style.removeProperty("visibility");
    }
  });
  terminal.refresh(0, terminal.rows - 1);
}

function observeTerminalReplayQueries(
  terminal: XTermTerminal,
  replayWriteState: TerminalReplayWriteState,
): void {
  const observeQuery = () => {
    replayWriteState.suppressingReply =
      replayWriteState.suppressedWriteCount > 0;
    queueMicrotask(() => {
      replayWriteState.suppressingReply = false;
    });

    return false;
  };

  for (const identifier of [
    { final: "c" },
    { prefix: ">", final: "c" },
    { final: "n" },
    { prefix: "?", final: "n" },
    { prefix: ">", final: "q" },
    { intermediates: "$", final: "p" },
    { prefix: "?", intermediates: "$", final: "p" },
    { final: "t" },
    { prefix: "?", final: "u" },
  ]) {
    terminal.parser.registerCsiHandler(identifier, observeQuery);
  }

  terminal.parser.registerDcsHandler(
    { intermediates: "$", final: "q" },
    observeQuery,
  );

  for (const identifier of [4, 10, 11, 12]) {
    terminal.parser.registerOscHandler(identifier, observeQuery);
  }
}

function writeTerminalSessionStatusNotice({
  lastNotice,
  session,
  terminal,
}: WriteTerminalSessionStatusNoticeArgs): void {
  switch (session.status) {
    case "exited":
      if (lastNotice.current === "exited") {
        return;
      }

      lastNotice.current = "exited";
      writeTerminalStatus({
        terminal,
        text:
          session.exitCode === null
            ? "Terminal exited"
            : `Terminal exited with code ${session.exitCode}`,
      });

      return;
    case "starting":
    case "running":
    case "disconnected":
      lastNotice.current = null;

      return;
  }
}

const ALLOWED_TERMINAL_WEB_LINK_PROTOCOLS = new Set([
  "http:",
  "https:",
  "mailto:",
]);

export function isAllowedTerminalWebLinkUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);

    return ALLOWED_TERMINAL_WEB_LINK_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function openTerminalWebLink({
  onOpenLink,
  uri,
}: OpenTerminalWebLinkArgs): void {
  if (onOpenLink({ href: uri })) {
    return;
  }

  if (!isAllowedTerminalWebLinkUri(uri)) {
    return;
  }

  openUrlInExternalBrowser(uri);
}

export function captureTerminalContextMenuState({
  link,
  terminal,
}: CaptureTerminalContextMenuStateArgs): TerminalContextMenuState {
  return {
    link,
    selectionText: terminal?.getSelection() ?? "",
  };
}

export function writeTerminalOutput({
  data,
  isReplay,
  onParsed,
  replayWriteState,
  terminal,
}: TerminalOutputWriteArgs): void {
  if (!isReplay) {
    terminal.write(data, onParsed);

    return;
  }

  replayWriteState.suppressedWriteCount += 1;
  terminal.write(data, () => {
    replayWriteState.suppressedWriteCount -= 1;
    replayWriteState.suppressingReply = false;
    onParsed();
  });
}

function handleTerminalServerMessage({
  acknowledgeOutput,
  message,
  onSessionChange,
  replay,
  replayWriteState,
  terminal,
}: HandleTerminalServerMessageArgs): void {
  switch (message.type) {
    case "attached":
      onSessionChange?.(message.session);
      replay.nextSeq = message.nextSeq;

      if (message.replayStartSeq < message.nextSeq) {
        hideTerminalReplay(replay);
      } else if (replay.screen.style.visibility === "hidden") {
        const version = replay.version;
        terminal.write("", () =>
          revealTerminalReplay(replay, terminal, version),
        );
      }

      return;
    case "pong":
      return;
    case "session-updated":
      onSessionChange?.(message.session);

      return;
    case "output": {
      const nextSeq = message.chunk.seq + 1;
      const version = replay.version;
      writeTerminalOutput({
        data: decodeBase64Bytes(message.chunk.dataBase64),
        isReplay: message.chunk.seq < replay.nextSeq,
        onParsed: () => {
          acknowledgeOutput(nextSeq);

          if (nextSeq >= replay.nextSeq) {
            revealTerminalReplay(replay, terminal, version);
          }
        },
        replayWriteState,
        terminal,
      });

      return;
    }

    case "error": {
      const version = replay.version;
      writeTerminalStatus({
        terminal,
        text: `Terminal error: ${message.message}`,
        onParsed: () => revealTerminalReplay(replay, terminal, version),
      });

      return;
    }

    case "exited": {
      const version = replay.version;
      onSessionChange?.(message.session);
      writeTerminalStatus({
        terminal,
        text:
          message.session.exitCode === null
            ? "Terminal exited"
            : `Terminal exited with code ${message.session.exitCode}`,
        onParsed: () => revealTerminalReplay(replay, terminal, version),
      });

      return;
    }
  }
}

interface TerminalRuntimeLive {
  autoFocusRef: RefObject<boolean>;
  controlActiveRef: RefObject<boolean>;
  dispatchAppCommandKeyRef: RefObject<(event: KeyboardEvent) => boolean>;
  isPanelOpenRef: RefObject<boolean>;
  lastPointerReleaseAnchorRef: RefObject<SelectionAnchor | null>;
  occludedRef: RefObject<boolean>;
  onAutoFocusHandledRef: RefObject<(() => void) | undefined>;
  onSessionChangeRef: RefObject<
    ((session: TerminalSession) => void) | undefined
  >;
  onTitleChangeRef: RefObject<TerminalTitleChangeHandler | undefined>;
  pointerIsDownRef: RefObject<boolean>;
  reportTerminalSelection: (anchor: SelectionAnchor | null) => void;
  requestOpenTerminalLink: (target: TerminalLinkTarget) => void;
  sessionRef: RefObject<TerminalSession>;
  sessionStatusRef: RefObject<TerminalSession["status"]>;
  setConnectionNotice: (notice: TerminalConnectionNotice | null) => void;
  setControlActive: (active: boolean) => void;
  setTerminalReady: (ready: boolean) => void;
  themeKey: string;
  updateHoveredTerminalLink: (target: TerminalLinkTarget | null) => void;
}

interface TerminalRuntimeParts {
  dispose: () => void;
  element: HTMLDivElement;
  fitAddon: FitAddon;
  live: RefObject<TerminalRuntimeLive>;
  terminal: XTermTerminal;
  themeKey: string;
  transport: TerminalWebSocketTransport;
  webglAddonModule: TerminalWebglAddonModule | null;
}

class TerminalRuntime implements ParkedTerminalRuntime {
  connectionNotice: TerminalConnectionNotice | null = null;
  ended = false;
  fontsLoadedWhileParked = false;
  readonly lastStatusNotice: TerminalSessionStatusNoticeRef = {
    current: null,
  };
  parked = false;
  scheduleFit: TerminalFitScheduler | null = null;
  webglAddon: WebglRendererAddon | null = null;
  webglContextLossDisposable: IDisposable | null = null;
  readonly webglAddonModule: TerminalWebglAddonModule | null;
  live: RefObject<TerminalRuntimeLive>;
  readonly dispose: () => void;
  readonly element: HTMLDivElement;
  readonly fitAddon: FitAddon;
  readonly terminal: XTermTerminal;
  themeKey: string;
  readonly transport: TerminalWebSocketTransport;

  constructor(parts: TerminalRuntimeParts) {
    this.dispose = parts.dispose;
    this.element = parts.element;
    this.fitAddon = parts.fitAddon;
    this.live = parts.live;
    this.terminal = parts.terminal;
    this.themeKey = parts.themeKey;
    this.transport = parts.transport;
    this.webglAddonModule = parts.webglAddonModule;
  }
}

function attachTerminalWebgl(runtime: TerminalRuntime): void {
  if (
    runtime.parked ||
    runtime.webglAddonModule === null ||
    runtime.webglAddon !== null
  ) {
    return;
  }

  let addon: WebglRendererAddon | null = null;
  let contextLossDisposable: IDisposable | null = null;

  try {
    addon = new runtime.webglAddonModule.WebglAddon();
    contextLossDisposable = addon.onContextLoss(() => {
      if (runtime.webglContextLossDisposable === contextLossDisposable) {
        runtime.webglContextLossDisposable = null;
      }

      if (runtime.webglAddon === addon) {
        runtime.webglAddon = null;
      }

      contextLossDisposable?.dispose();
      addon?.dispose();
    });
    runtime.terminal.loadAddon(addon);
    runtime.webglAddon = addon;
    runtime.webglContextLossDisposable = contextLossDisposable;
  } catch {
    contextLossDisposable?.dispose();
    addon?.dispose();
  }
}

function disposeTerminalWebgl(runtime: TerminalRuntime): void {
  const addon = runtime.webglAddon;
  const contextLossDisposable = runtime.webglContextLossDisposable;
  runtime.webglAddon = null;
  runtime.webglContextLossDisposable = null;

  if (addon === null && contextLossDisposable === null) {
    return;
  }

  let webglContext: WebGLRenderingContext | WebGL2RenderingContext | null =
    null;

  for (const canvas of runtime.element.querySelectorAll("canvas")) {
    try {
      const ctx = canvas.getContext("webgl2") ?? canvas.getContext("webgl");

      if (ctx !== null) {
        webglContext = ctx;
        break;
      }
    } catch {}
  }

  contextLossDisposable?.dispose();
  addon?.dispose();

  if (webglContext !== null) {
    try {
      webglContext.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {}
  }
}

function applyTerminalTheme(
  runtime: TerminalRuntime,
  themeKey: string,
  scheduleFit: TerminalFitScheduler,
): void {
  if (runtime.themeKey === themeKey) {
    return;
  }

  runtime.themeKey = themeKey;
  applyTerminalFontFamily(
    runtime.terminal,
    readTerminalFontFamily(),
    scheduleFit,
  );
  runtime.terminal.options.theme = buildTerminalTheme();
}

function takeParkedThreadTerminalRuntime(
  terminalId: string,
): TerminalRuntime | null {
  const parked = takeParkedTerminalRuntime(terminalId);

  if (parked instanceof TerminalRuntime) {
    return parked;
  }

  parked?.dispose();

  return null;
}

const TERMINAL_ENDED_ERROR_CODES = new Set([
  "terminal_exited",
  "terminal_not_found",
  "terminal_not_running",
]);

function isTerminalEndedMessage(message: TerminalServerMessage): boolean {
  return (
    message.type === "exited" ||
    (message.type === "error" && TERMINAL_ENDED_ERROR_CODES.has(message.code))
  );
}

interface MountThreadTerminalOptions {
  container: HTMLDivElement;
  keepAlive: boolean;
  liveRef: RefObject<TerminalRuntimeLive>;
  runtimeRef: RefObject<TerminalRuntime | null>;
  scheduleFitRef: RefObject<TerminalFitScheduler | null>;
  sessionId: string;
  syncVisibilityRef: RefObject<(() => void) | null>;
  terminalRef: RefObject<XTermTerminal | null>;
}

function mountThreadTerminal({
  container,
  keepAlive,
  liveRef,
  runtimeRef,
  scheduleFitRef,
  sessionId,
  syncVisibilityRef,
  terminalRef,
}: MountThreadTerminalOptions): () => void {
  const activeElementAtMount = document.activeElement;
  const paneElement = container.closest<HTMLElement>("[data-split-pane-id]");

  let disposed = false;
  let attached: TerminalRuntime | null = null;
  let resizeAnimationFrame: number | null = null;
  let resizeDebounceTimeout: number | null = null;
  let hasFittedWithVisibleSize = false;
  let lastReportedVisible: boolean | null = null;
  let resizeObserver: ResizeObserver | null = null;
  let paneVisibilityObserver: MutationObserver | null = null;

  const clearScheduledFit = () => {
    if (resizeAnimationFrame !== null) {
      window.cancelAnimationFrame(resizeAnimationFrame);
      resizeAnimationFrame = null;
    }

    if (resizeDebounceTimeout !== null) {
      window.clearTimeout(resizeDebounceTimeout);
      resizeDebounceTimeout = null;
    }
  };

  const isTerminalVisible = () => {
    const occluded =
      liveRef.current.occludedRef.current ||
      paneElement?.dataset.hiddenByMaximize === "true";

    return document.visibilityState === "visible" && !occluded;
  };

  const reportVisibility = () => {
    const visible = isTerminalVisible();
    const becameVisible = lastReportedVisible === false && visible;
    lastReportedVisible = visible;
    attached?.transport.setVisible(visible);

    if (attached !== null && !attached.parked) {
      if (visible) {
        attachTerminalWebgl(attached);

        if (becameVisible) {
          clearScheduledFit();

          if (hasVisibleTerminalSize({ containerElement: container })) {
            hasFittedWithVisibleSize = true;
            attached.fitAddon.fit();
            attached.transport.sendResize(
              attached.terminal.cols,
              attached.terminal.rows,
            );
          }
        }
      } else {
        clearScheduledFit();
        disposeTerminalWebgl(attached);
      }
    }
  };

  syncVisibilityRef.current = reportVisibility;

  const attachRuntime = (runtime: TerminalRuntime) => {
    const live = liveRef.current;
    attached = runtime;
    runtime.live = liveRef;
    runtime.parked = false;
    hasFittedWithVisibleSize = false;
    lastReportedVisible = null;
    container.appendChild(runtime.element);
    terminalRef.current = runtime.terminal;
    runtimeRef.current = runtime;
    live.setConnectionNotice(runtime.connectionNotice);

    const fitTerminal = () => {
      clearScheduledFit();

      if (!hasVisibleTerminalSize({ containerElement: container })) {
        return;
      }

      hasFittedWithVisibleSize = true;
      runtime.fitAddon.fit();
      runtime.transport.sendResize(
        runtime.terminal.cols,
        runtime.terminal.rows,
      );
    };

    const scheduleFit: TerminalFitScheduler = () => {
      if (resizeDebounceTimeout !== null) {
        window.clearTimeout(resizeDebounceTimeout);
        resizeDebounceTimeout = null;
      }

      if (resizeAnimationFrame !== null) {
        return;
      }

      resizeAnimationFrame = window.requestAnimationFrame(() => {
        resizeAnimationFrame = null;
        fitTerminal();
      });
    };

    const scheduleDebouncedFit: TerminalFitScheduler = () => {
      if (resizeDebounceTimeout !== null) {
        window.clearTimeout(resizeDebounceTimeout);
      }

      resizeDebounceTimeout = window.setTimeout(() => {
        resizeDebounceTimeout = null;
        fitTerminal();
      }, TERMINAL_RESIZE_DEBOUNCE_MS);
    };

    fitTerminal();
    runtime.scheduleFit = scheduleFit;
    applyTerminalTheme(runtime, live.themeKey, scheduleFit);

    if (runtime.fontsLoadedWhileParked) {
      runtime.fontsLoadedWhileParked = false;
      forceTerminalFontMeasurement(runtime.terminal);
      scheduleFit();
    }

    scheduleFitRef.current = scheduleFit;
    const currentActiveElement = document.activeElement;

    if (
      shouldFocusTerminalAfterAsyncMount({
        currentFocusIsAvailable:
          currentActiveElement !== null &&
          currentActiveElement !== document.body &&
          currentActiveElement.isConnected,
        hasExplicitFocusRequest: live.autoFocusRef.current,
        focusMovedDuringMount: currentActiveElement !== activeElementAtMount,
        isPanelOpen: live.isPanelOpenRef.current,
      })
    ) {
      runtime.terminal.focus();
      live.onAutoFocusHandledRef.current?.();
    }

    reportVisibility();
    document.addEventListener("visibilitychange", reportVisibility);

    if (typeof MutationObserver !== "undefined" && paneElement !== null) {
      paneVisibilityObserver = new MutationObserver(reportVisibility);
      paneVisibilityObserver.observe(paneElement, {
        attributes: true,
        attributeFilter: ["data-hidden-by-maximize"],
      });
    }

    live.setTerminalReady(true);

    resizeObserver = new ResizeObserver((entries) => {
      if (!hasVisibleTerminalSize({ containerElement: container, entries })) {
        return;
      }

      if (!isTerminalVisible()) {
        return;
      }

      if (!hasFittedWithVisibleSize) {
        scheduleFit();

        return;
      }

      scheduleDebouncedFit();
    });
    resizeObserver.observe(container);
  };

  async function mountTerminal(
    containerElement: HTMLDivElement,
  ): Promise<void> {
    const requiredModulesPromise = loadTerminalCore();

    const webglAddonModulePromise = loadOptionalTerminalWebglAddon(
      () => import("@xterm/addon-webgl"),
    );

    const [
      { Terminal },
      { FitAddon: LoadedFitAddon },
      { WebLinksAddon },
      { Unicode11Addon },
    ] = await requiredModulesPromise;

    const webglAddonModule = await webglAddonModulePromise;

    if (disposed) {
      return;
    }

    let runtimeDisposed = false;

    const replayWriteState: TerminalReplayWriteState = {
      suppressedWriteCount: 0,
      suppressingReply: false,
    };

    let connectionNoticeTimeout: ReturnType<typeof setTimeout> | null = null;
    let selectionAnimationFrame: number | null = null;
    const live = () => runtime.live.current;

    const showConnectionNotice = (notice: TerminalConnectionNotice | null) => {
      runtime.connectionNotice = notice;

      if (!runtime.parked) {
        live().setConnectionNotice(notice);
      }
    };

    const osc8LinkHandler = createTerminalOsc8LinkHandler({
      onActivate: (target) => live().requestOpenTerminalLink(target),
      onHover: (target) => {
        if (!runtime.parked) {
          live().updateHoveredTerminalLink(target);
        }
      },
    });

    const element = document.createElement("div");
    element.style.width = "100%";
    element.style.height = "100%";
    const themeKey = liveRef.current.themeKey;

    const terminal = new Terminal({
      allowProposedApi: TERMINAL_ALLOW_PROPOSED_API,
      convertEol: true,
      cursorBlink: true,
      fontFamily: readTerminalFontFamily(),
      fontSize: 12,
      linkHandler: osc8LinkHandler,
      scrollback: 2_500,
      theme: buildTerminalTheme(),
    });

    terminal.attachCustomKeyEventHandler(
      createTerminalAppCommandKeyHandler((event) =>
        live().dispatchAppCommandKeyRef.current(event),
      ),
    );
    const fitAddon = new LoadedFitAddon();
    terminal.loadAddon(fitAddon);
    terminal.loadAddon(new Unicode11Addon());
    terminal.unicode.activeVersion = TERMINAL_UNICODE_VERSION;
    terminal.loadAddon(
      new WebLinksAddon(
        (event, uri) => {
          if (event.button !== 0) {
            return;
          }

          live().requestOpenTerminalLink({ source: "detected-url", uri });
        },
        {
          hover: (_event, uri) => {
            live().updateHoveredTerminalLink({ source: "detected-url", uri });
          },
          leave: () => {
            live().updateHoveredTerminalLink(null);
          },
        },
      ),
    );

    containerElement.appendChild(element);
    terminal.open(element);
    const screen = element.querySelector<HTMLElement>(".xterm-screen");

    if (screen === null) {
      throw new Error("Terminal screen is unavailable");
    }

    const replay: TerminalReplayState = {
      nextSeq: 0,
      version: 0,
      screen,
      renderSubscription: null,
    };

    observeTerminalReplayQueries(terminal, replayWriteState);
    const lateImeInputDisposable = forwardLateImeInput(terminal);

    let reconnecting = false;
    let reconnectingNoticeVisible = false;

    const clearConnectionNoticeTimeout = () => {
      if (connectionNoticeTimeout !== null) {
        clearTimeout(connectionNoticeTimeout);
        connectionNoticeTimeout = null;
      }
    };

    const transport = new TerminalWebSocketTransport({
      onConnectionState: (state) => {
        if (runtimeDisposed) {
          return;
        }

        if (state === "reconnecting") {
          if (reconnecting) {
            return;
          }

          reconnecting = true;
          clearConnectionNoticeTimeout();
          showConnectionNotice(null);
          connectionNoticeTimeout = setTimeout(() => {
            connectionNoticeTimeout = null;
            reconnectingNoticeVisible = true;
            showConnectionNotice("reconnecting");
          }, TERMINAL_RECONNECTING_NOTICE_DELAY_MS);

          return;
        }

        reconnecting = false;
        clearConnectionNoticeTimeout();

        if (state === "attached" && reconnectingNoticeVisible) {
          showConnectionNotice("reconnected");
          connectionNoticeTimeout = setTimeout(() => {
            connectionNoticeTimeout = null;
            showConnectionNotice(null);
          }, TERMINAL_RECONNECTED_NOTICE_DURATION_MS);
        } else {
          showConnectionNotice(null);
        }

        reconnectingNoticeVisible = false;
      },
      onInputOverflow: (maxBytes) => {
        writeTerminalStatus({
          terminal,
          text: `Terminal input queue is full (${maxBytes} bytes); input was not sent`,
        });
      },
      onInvalidMessage: () => {
        writeTerminalStatus({
          terminal,
          text: "Terminal received an invalid server message",
        });
      },
      onMessage: (message) => {
        if (isTerminalEndedMessage(message)) {
          runtime.ended = true;
        }

        handleTerminalServerMessage({
          acknowledgeOutput: (nextSeq) => transport.acknowledgeOutput(nextSeq),
          message,
          onSessionChange: live().onSessionChangeRef.current,
          replay,
          replayWriteState,
          terminal,
        });
      },
      onSequenceGap: () => {
        hideTerminalReplay(replay);
        writeTerminalOutput({
          terminal,
          data: "\x1bc\r\n\x1b[2mSome terminal output was unavailable after reconnect\x1b[0m\r\n",
          isReplay: true,
          onParsed: () => undefined,
          replayWriteState,
        });
      },
      shouldReconnect: () =>
        !runtimeDisposed && live().sessionStatusRef.current === "running",
      url: buildTerminalWebSocketUrl({ terminalId: sessionId }),
    });

    const fontSet = document.fonts;

    const stopObservingFonts =
      fontSet === undefined
        ? () => undefined
        : observeTerminalFontLoading(fontSet, () => {
            if (runtime.scheduleFit === null) {
              runtime.fontsLoadedWhileParked = true;

              return;
            }

            forceTerminalFontMeasurement(terminal);
            runtime.scheduleFit();
          });

    const runtime = new TerminalRuntime({
      dispose: () => {
        if (runtimeDisposed) {
          return;
        }

        runtimeDisposed = true;
        stopObservingFonts();
        clearConnectionNoticeTimeout();

        if (selectionAnimationFrame !== null) {
          window.cancelAnimationFrame(selectionAnimationFrame);
          selectionAnimationFrame = null;
        }

        disposeTerminalWebgl(runtime);
        replay.renderSubscription?.dispose();
        lateImeInputDisposable.dispose();
        transport.dispose();
        terminal.dispose();
        element.remove();
      },
      element,
      fitAddon,
      live: liveRef,
      terminal,
      themeKey,
      transport,
      webglAddonModule,
    });

    writeTerminalSessionStatusNotice({
      lastNotice: runtime.lastStatusNotice,
      session: liveRef.current.sessionRef.current,
      terminal,
    });

    terminal.onData((data) => {
      const current = live();

      if (current.controlActiveRef.current) {
        data = applyTerminalControl(data);
        current.controlActiveRef.current = false;
        current.setControlActive(false);
      }

      forwardTerminalData({
        data,
        onInput: (dataBase64) => transport.sendInput(dataBase64),
        replayWriteState,
        sessionStatus: current.sessionStatusRef.current,
      });
    });

    terminal.onTitleChange((title) => {
      if (replayWriteState.suppressedWriteCount > 0) {
        return;
      }

      const current = live();

      if (current.sessionStatusRef.current !== "running") {
        return;
      }

      current.onTitleChangeRef.current?.(title);
    });

    terminal.onSelectionChange(() => {
      if (
        runtime.parked ||
        live().pointerIsDownRef.current ||
        selectionAnimationFrame !== null
      ) {
        return;
      }

      selectionAnimationFrame = window.requestAnimationFrame(() => {
        selectionAnimationFrame = null;
        const current = live();
        current.reportTerminalSelection(
          current.lastPointerReleaseAnchorRef.current,
        );
      });
    });

    attachRuntime(runtime);
    transport.start();
  }

  const reused = keepAlive ? takeParkedThreadTerminalRuntime(sessionId) : null;
  let pendingAttachFrame: number | null = null;

  if (reused !== null) {
    pendingAttachFrame = window.requestAnimationFrame(() => {
      pendingAttachFrame = null;
      attachRuntime(reused);
      reused.terminal.refresh(0, reused.terminal.rows - 1);
      reused.transport.start();
    });
  } else {
    void mountTerminal(container).catch((error) => {
      if (!disposed) {
        container.textContent =
          error instanceof Error ? error.message : String(error);
      }
    });
  }

  return () => {
    const live = liveRef.current;
    disposed = true;
    live.controlActiveRef.current = false;
    live.setControlActive(false);
    live.setTerminalReady(false);

    clearScheduledFit();

    live.setConnectionNotice(null);
    resizeObserver?.disconnect();
    paneVisibilityObserver?.disconnect();
    paneVisibilityObserver = null;
    document.removeEventListener("visibilitychange", reportVisibility);
    syncVisibilityRef.current = null;
    terminalRef.current = null;
    runtimeRef.current = null;
    scheduleFitRef.current = null;

    const keepRuntime = (runtime: TerminalRuntime) =>
      keepAlive &&
      !runtime.ended &&
      live.sessionStatusRef.current === "running";

    if (pendingAttachFrame !== null && reused !== null) {
      window.cancelAnimationFrame(pendingAttachFrame);
      pendingAttachFrame = null;

      if (keepRuntime(reused)) {
        parkTerminalRuntime(sessionId, reused);
      } else {
        reused.dispose();
      }

      return;
    }

    const runtime = attached;
    attached = null;

    if (runtime === null) {
      return;
    }

    runtime.scheduleFit = null;

    if (keepRuntime(runtime)) {
      runtime.parked = true;
      disposeTerminalWebgl(runtime);
      runtime.element.remove();
      runtime.transport.suspend();
      parkTerminalRuntime(sessionId, runtime);

      return;
    }

    runtime.dispose();
  };
}

export function ThreadTerminalView({
  autoFocus,
  isPanelOpen,
  keepAlive = false,
  occluded = false,
  onAutoFocusHandled,
  onOpenLink,
  onSelectionAddToChat,
  onSessionChange,
  onTitleChange,
  session,
}: ThreadTerminalViewProps) {
  const isTouchDevice = useMediaQuery("(pointer: coarse)");
  const [controlActive, setControlActive] = useState(false);
  const controlActiveRef = useRef(false);

  const changeControlActive = (active: boolean) => {
    controlActiveRef.current = active;
    setControlActive(active);
  };

  const [terminalReady, setTerminalReady] = useState(false);

  const [activeSelection, setActiveSelection] =
    useState<MessageProseSelection | null>(null);

  const [, setHoveredTerminalLink] = useState<TerminalLinkTarget | null>(null);

  const [pendingTerminalLink, setPendingTerminalLink] =
    useState<PendingTerminalLinkState | null>(null);

  const [connectionNotice, setConnectionNotice] =
    useState<TerminalConnectionNotice | null>(null);

  const [contextMenuState, setContextMenuState] =
    useState<TerminalContextMenuState>({
      link: null,
      selectionText: "",
    });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<XTermTerminal | null>(null);
  const hoveredTerminalLinkRef = useRef<TerminalLinkTarget | null>(null);
  const pointerIsDownRef = useRef(false);
  const pointerStartPointRef = useRef<SelectionAnchorPoint | null>(null);
  const touchFocusGestureRef = useRef<TerminalTouchFocusGesture | null>(null);
  const lastPointerReleaseAnchorRef = useRef<SelectionAnchor | null>(null);

  const onSessionChangeRef = useRef<
    ((session: TerminalSession) => void) | undefined
  >(onSessionChange);

  const onTitleChangeRef = useRef<TerminalTitleChangeHandler | undefined>(
    onTitleChange,
  );

  const onAutoFocusHandledRef = useRef<(() => void) | undefined>(
    onAutoFocusHandled,
  );

  const autoFocusRef = useRef(autoFocus);
  const isPanelOpenRef = useRef(isPanelOpen);
  const occludedRef = useRef(occluded);
  const syncVisibilityRef = useRef<(() => void) | null>(null);
  const sessionStatusRef = useRef<TerminalSession["status"]>(session.status);
  const sessionRef = useRef(session);
  const runtimeRef = useRef<TerminalRuntime | null>(null);
  const scheduleFitRef = useRef<TerminalFitScheduler | null>(null);
  const preferredTheme = usePreferredTheme();
  const appThemeEpoch = useAppThemeEpoch();
  const themeKey = `${preferredTheme}:${appThemeEpoch}`;
  const appNavigation = useAppNavigationHost();
  const dispatchAppCommandKey = useAppCommandKeyDispatch();
  const dispatchAppCommandKeyRef = useRef(dispatchAppCommandKey);
  useLayoutEffect(() => {
    dispatchAppCommandKeyRef.current = dispatchAppCommandKey;
  }, [dispatchAppCommandKey]);

  const handleOpenLinkByPreference = useCallback<MarkdownPreviewLinkHandler>(
    ({ href }) => appNavigation.openUrl({ url: href }),
    [appNavigation],
  );

  const effectiveOnOpenLink = onOpenLink ?? handleOpenLinkByPreference;
  const onOpenLinkRef = useRef<MarkdownPreviewLinkHandler>(effectiveOnOpenLink);

  autoFocusRef.current = autoFocus;
  isPanelOpenRef.current = isPanelOpen;
  occludedRef.current = occluded;
  sessionStatusRef.current = session.status;
  sessionRef.current = session;
  onAutoFocusHandledRef.current = onAutoFocusHandled;
  onOpenLinkRef.current = effectiveOnOpenLink;
  onSessionChangeRef.current = onSessionChange;
  onTitleChangeRef.current = onTitleChange;

  const reportTerminalSelection = useCallback(
    (anchor: SelectionAnchor | null) => {
      const terminal = terminalRef.current;
      const container = containerRef.current;

      if (!terminal || !container) {
        setActiveSelection(null);

        return;
      }

      setActiveSelection(
        buildTerminalSelection({
          anchor,
          containerElement: container,
          text: terminal.getSelection(),
        }),
      );
    },
    [],
  );

  const clearTerminalSelection = useCallback(() => {
    terminalRef.current?.clearSelection();
    setActiveSelection(null);
  }, []);

  const updateHoveredTerminalLink = useCallback(
    (target: TerminalLinkTarget | null) => {
      hoveredTerminalLinkRef.current = target;
      setHoveredTerminalLink(target);
    },
    [],
  );

  const openInAppBrowser = useInAppBrowserOpener();
  const openInAppBrowserRef = useRef(openInAppBrowser);
  openInAppBrowserRef.current = openInAppBrowser;

  const openTerminalLink = useCallback(
    (uri: string, openMode: TerminalLinkOpenMode = "default") => {
      if (openMode === "external") {
        openUrlInExternalBrowser(uri);

        return;
      }

      if (openMode === "in-app") {
        const opener = openInAppBrowserRef.current;

        if (opener) {
          opener(uri);
        } else {
          openUrlInExternalBrowser(uri);
        }

        return;
      }

      openTerminalWebLink({
        onOpenLink: onOpenLinkRef.current,
        uri,
      });
    },
    [],
  );

  const confirmTerminalLinkOpen = useCallback(
    (pending: PendingTerminalLinkState) => {
      setPendingTerminalLink(null);
      openTerminalLink(pending.target.uri, pending.openMode);
    },
    [openTerminalLink],
  );

  const requestOpenTerminalLinkWithMode = useCallback(
    (
      target: TerminalLinkTarget,
      openMode: TerminalLinkOpenMode = "default",
    ) => {
      requestTerminalLinkOpen({
        openLink: (uri) => openTerminalLink(uri, openMode),
        requestConfirmation: (confirmedTarget) =>
          setPendingTerminalLink({ target: confirmedTarget, openMode }),
        target,
      });
    },
    [openTerminalLink],
  );

  const requestOpenTerminalLink = useCallback(
    (target: TerminalLinkTarget) => {
      requestOpenTerminalLinkWithMode(target, "default");
    },
    [requestOpenTerminalLinkWithMode],
  );

  const captureTerminalContextMenu = useCallback(() => {
    setContextMenuState(
      captureTerminalContextMenuState({
        link: hoveredTerminalLinkRef.current,
        terminal: terminalRef.current,
      }),
    );
  }, []);

  const copyTerminalContextValue = useCallback(
    (text: string, successMessage: string) => {
      void copyToClipboardWithToast(text, {
        successMessage,
        errorMessage: "Failed to copy",
      });
    },
    [],
  );

  const handleSelectionAddToChat = useCallback(
    (text: string) => {
      onSelectionAddToChat?.(text);
      clearTerminalSelection();
    },
    [clearTerminalSelection, onSelectionAddToChat],
  );

  const handleTerminalPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      pointerIsDownRef.current = true;
      pointerStartPointRef.current = anchorPointFromMouseEvent(event);
    },
    [],
  );

  const handleTerminalPointerRelease = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      const anchor = selectionAnchorFromPointerRelease(
        pointerStartPointRef.current,
        { clientX: event.clientX, clientY: event.clientY },
      );

      lastPointerReleaseAnchorRef.current = anchor;
      pointerIsDownRef.current = false;
      pointerStartPointRef.current = null;
      window.requestAnimationFrame(() => {
        reportTerminalSelection(anchor);
      });
    },
    [reportTerminalSelection],
  );

  const handleTerminalPointerCancel = useCallback(() => {
    pointerIsDownRef.current = false;
    pointerStartPointRef.current = null;
    window.requestAnimationFrame(() => {
      reportTerminalSelection(lastPointerReleaseAnchorRef.current);
    });
  }, [reportTerminalSelection]);

  const handleTerminalTouchStart = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      touchFocusGestureRef.current = startTerminalTouchFocusGesture(
        terminalTouchPoints(event.touches),
        event.timeStamp,
      );
    },
    [],
  );

  const handleTerminalTouchMove = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      touchFocusGestureRef.current = updateTerminalTouchFocusGesture(
        touchFocusGestureRef.current,
        terminalTouchPoints(event.touches),
      );
    },
    [],
  );

  const handleTerminalTouchEnd = useCallback(
    (event: ReactTouchEvent<HTMLDivElement>) => {
      const gesture = touchFocusGestureRef.current;
      touchFocusGestureRef.current = null;
      focusTerminalFromTouchRelease({
        changedTouches: terminalTouchPoints(event.changedTouches),
        focus: () => terminalRef.current?.focus(),
        gesture,
        releasedAt: event.timeStamp,
        remainingTouchCount: event.touches.length,
      });
    },
    [],
  );

  const handleTerminalTouchCancel = useCallback(() => {
    touchFocusGestureRef.current = null;
  }, []);

  const live: TerminalRuntimeLive = {
    autoFocusRef,
    controlActiveRef,
    dispatchAppCommandKeyRef,
    isPanelOpenRef,
    lastPointerReleaseAnchorRef,
    occludedRef,
    onAutoFocusHandledRef,
    onSessionChangeRef,
    onTitleChangeRef,
    pointerIsDownRef,
    reportTerminalSelection,
    requestOpenTerminalLink,
    sessionRef,
    sessionStatusRef,
    setConnectionNotice,
    setControlActive,
    setTerminalReady,
    themeKey,
    updateHoveredTerminalLink,
  };

  const liveRef = useRef(live);
  useLayoutEffect(() => {
    liveRef.current = live;
  });

  useEffect(() => {
    touchFocusGestureRef.current = null;
    setActiveSelection(null);
    updateHoveredTerminalLink(null);
    setPendingTerminalLink(null);
    setContextMenuState({ link: null, selectionText: "" });
  }, [session.id, updateHoveredTerminalLink]);

  useEffect(() => {
    const container = containerRef.current;

    if (!container) {
      return;
    }

    return mountThreadTerminal({
      container,
      keepAlive,
      liveRef,
      runtimeRef,
      scheduleFitRef,
      sessionId: session.id,
      syncVisibilityRef,
      terminalRef,
    });
  }, [keepAlive, session.id, session.threadId]);

  useEffect(() => {
    syncVisibilityRef.current?.();
  }, [occluded]);

  useEffect(() => {
    if (!isPanelOpen || !autoFocus) {
      return;
    }

    const terminal = terminalRef.current;

    if (terminal !== null) {
      terminal.focus();
      onAutoFocusHandledRef.current?.();
    }

    scheduleFitRef.current?.();
  }, [autoFocus, isPanelOpen]);

  useEffect(() => {
    const runtime = runtimeRef.current;

    if (!runtime) {
      return;
    }

    writeTerminalSessionStatusNotice({
      lastNotice: runtime.lastStatusNotice,
      session,
      terminal: runtime.terminal,
    });
  }, [session]);

  useEffect(() => {
    const runtime = runtimeRef.current;

    if (runtime) {
      applyTerminalTheme(runtime, themeKey, () => scheduleFitRef.current?.());
    }
  }, [themeKey]);

  const connectionNoticeText =
    session.status === "disconnected"
      ? "Terminal disconnected"
      : connectionNotice === "reconnecting"
        ? "Reconnecting…"
        : connectionNotice === "reconnected"
          ? "Reconnected"
          : null;

  const contextMenuLink = contextMenuState.link;
  const contextMenuSelectionText = contextMenuState.selectionText;

  const pasteClipboardIntoTerminal = useCallback(() => {
    const terminal = terminalRef.current;

    if (!terminal) return;

    if (!navigator.clipboard?.readText) {
      appToast.error(
        "Clipboard unavailable. Use your keyboard’s Paste action.",
      );

      return;
    }

    void navigator.clipboard
      .readText()
      .then((text) => {
        if (terminalRef.current !== terminal) return;
        changeControlActive(false);
        terminal.paste(text);
      })
      .catch(() => {
        appToast.error(
          "Clipboard unavailable. Use your keyboard’s Paste action.",
        );
      });
  }, []);

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-web-interface-refresh-blocked=""
    >
      <ContextMenu
        onOpenChange={(open) => {
          if (!open) {
            setContextMenuState({ link: null, selectionText: "" });
          }
        }}
      >
        <ContextMenuTrigger asChild>
          <div
            className="relative min-h-0 w-full flex-1 overflow-hidden bg-sidebar p-2"
            onContextMenuCapture={captureTerminalContextMenu}
            onPointerDown={handleTerminalPointerDown}
            onPointerUp={handleTerminalPointerRelease}
            onPointerCancel={handleTerminalPointerCancel}
            onTouchStart={handleTerminalTouchStart}
            onTouchMove={handleTerminalTouchMove}
            onTouchEnd={handleTerminalTouchEnd}
            onTouchCancel={handleTerminalTouchCancel}
          >
            <div
              ref={containerRef}
              className="h-full min-h-0 w-full overflow-hidden"
            />
            <span className="sr-only">
              Terminal active. Use the panel toggle shortcut or click outside
              the terminal to move keyboard focus back to the app.
            </span>
            {connectionNoticeText !== null ? (
              <div
                role="status"
                className="pointer-events-none absolute top-2 right-2 rounded-md border border-border bg-popover px-2 py-1 text-xs text-muted-foreground shadow-sm animate-in fade-in-0 duration-(--motion-duration-base) ease-out"
              >
                {connectionNoticeText}
              </div>
            ) : null}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent aria-label="Terminal actions" size="default">
          {contextMenuLink !== null ? (
            <>
              <WebLinkContextMenuItems
                url={contextMenuLink.uri}
                onOpenExternal={() =>
                  requestOpenTerminalLinkWithMode(contextMenuLink, "external")
                }
                onOpenInAppBrowser={
                  openInAppBrowser !== null
                    ? () =>
                        requestOpenTerminalLinkWithMode(
                          contextMenuLink,
                          "in-app",
                        )
                    : null
                }
                onCopyUrl={() =>
                  copyTerminalContextValue(contextMenuLink.uri, "Link copied")
                }
              />
              <ContextMenuSeparator />
            </>
          ) : null}
          {contextMenuSelectionText.length > 0 ? (
            <ContextMenuItem
              onSelect={() =>
                copyTerminalContextValue(
                  contextMenuSelectionText,
                  "Selection copied",
                )
              }
            >
              <Icon name="Copy" className="size-4" />
              Copy
            </ContextMenuItem>
          ) : null}
          {session.status === "running" ? (
            <ContextMenuItem onSelect={pasteClipboardIntoTerminal}>
              <Icon name="FileText" className="size-4" />
              Paste
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            onSelect={() => {
              const terminal = terminalRef.current;

              if (!terminal) return;
              terminal.selectAll();
              reportTerminalSelection(null);
            }}
          >
            <Icon name="AlignLeft" className="size-4" />
            Select all
          </ContextMenuItem>
        </ContextMenuContent>
        <TimelineSelectionMenu
          selection={activeSelection}
          onAddToChat={
            onSelectionAddToChat === undefined
              ? undefined
              : handleSelectionAddToChat
          }
          onDismiss={clearTerminalSelection}
        />
        <TerminalLinkOpenDialog
          target={pendingTerminalLink?.target ?? null}
          onConfirm={() => {
            if (pendingTerminalLink !== null) {
              confirmTerminalLinkOpen(pendingTerminalLink);
            }
          }}
          onOpenChange={(open) => {
            if (!open) {
              setPendingTerminalLink(null);
            }
          }}
        />
      </ContextMenu>
      {isTouchDevice ? (
        <TerminalMobileControls
          controlActive={controlActive}
          disabled={!terminalReady || session.status !== "running"}
          onControlChange={(active) => {
            changeControlActive(active);

            if (active) terminalRef.current?.focus();
          }}
          onArrow={(key) => {
            const terminal = terminalRef.current;

            if (!terminal) return;
            changeControlActive(false);
            terminal.input(
              encodeTerminalArrow(
                key,
                terminal.modes.applicationCursorKeysMode,
              ),
            );
          }}
          onInput={(data) => {
            changeControlActive(false);
            terminalRef.current?.input(data);
          }}
          onKeyboardToggle={() => {
            const terminal = terminalRef.current;

            if (!terminal) return;

            if (document.activeElement === terminal.textarea) terminal.blur();
            else terminal.focus();
          }}
          onPaste={pasteClipboardIntoTerminal}
        />
      ) : null}
    </div>
  );
}
