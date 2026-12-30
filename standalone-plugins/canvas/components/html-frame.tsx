import { memo, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { IslandAccent } from "../contract";
import {
  FrameSelectionBoard,
  setFrameSelection,
  subscribeFrameSelection,
} from "../lib/frame-selection";
import { registerFrameWindow, themeFrameVariables } from "../lib/frame-bridge";
import {
  frameDocument,
  frameHeightMessage,
  frameNavigationMessage,
  framePanMessage,
  frameRenderMessage,
  frameSelectionMessage,
  frameValuesMessage,
  frameWheelMessage,
} from "../lib/frame-document";

function buildFrameSource(
  html: string,
  accent: IslandAccent | undefined,
  canvasNavigation: boolean,
  data: string | null,
): string {
  const theme = themeFrameVariables(accent);

  return frameDocument(html, theme.variables, theme.colorScheme, canvasNavigation, data);
}

export const HtmlFrame = memo(function HtmlFrame({
  html,
  title,
  accent,
  canvasNavigation,
  active = true,
  data = null,
  initialHeight,
  onHeight,
  onDocument,
}: {
  html: string;
  title: string;
  accent?: IslandAccent;
  canvasNavigation: boolean;
  active?: boolean;
  data?: string | null;
  initialHeight?: number;
  onHeight?(): void;
  onDocument?(): void;
}) {
  const board = useContext(FrameSelectionBoard);
  const frame = useRef<HTMLIFrameElement>(null);
  const previousValues = useRef<ReadonlyMap<string, string> | null>(null);
  const heightListener = useRef(onHeight);
  heightListener.current = onHeight;
  const documentListener = useRef(onDocument);
  documentListener.current = onDocument;

  const wheelAnchor = useRef<{
    geometry: readonly number[];
    pointerRevision: number;
    clientX: number;
    clientY: number;
  } | null>(null);

  const [height, setHeight] = useState(() => Math.max(40, Math.round(initialHeight ?? 160)));

  const lastBuiltInputsRef = useRef({ html, accent, canvasNavigation, data });

  const [loaded, setLoaded] = useState<{ source: string; generation: number }>(() => ({
    source: buildFrameSource(html, accent, canvasNavigation, data),
    generation: 1,
  }));

  const source = loaded.source;

  useEffect(() => {
    const previous = lastBuiltInputsRef.current;

    if (
      Object.is(previous.html, html) &&
      Object.is(previous.accent, accent) &&
      Object.is(previous.canvasNavigation, canvasNavigation) &&
      Object.is(previous.data, data)
    ) {
      return;
    }

    lastBuiltInputsRef.current = { html, accent, canvasNavigation, data };
    const next = buildFrameSource(html, accent, canvasNavigation, data);

    setLoaded((current) =>
      current.source === next ? current : { source: next, generation: current.generation + 1 },
    );
  }, [html, accent, canvasNavigation, data]);

  useEffect(() => {
    documentListener.current?.();
  }, [loaded]);

  const receiveRef = useRef<(event: MessageEvent) => void>(() => {});
  const unregisterRef = useRef<() => void>(() => {});
  const stopPanRef = useRef<() => void>(() => {});

  const syncWindowListener = useCallback(() => {
    unregisterRef.current();
    unregisterRef.current = registerFrameWindow(frame.current?.contentWindow, (event) =>
      receiveRef.current(event),
    );
  }, []);

  useEffect(() => {
    wheelAnchor.current = null;
    stopPanRef.current = () => {};

    const subscriptions = new Map<string, () => void>();
    let valuesReported = false;

    receiveRef.current = (event: MessageEvent) => {
      const targetFrame = frame.current;
      const payload = event.data;

      if (targetFrame === null || payload === null || !(payload instanceof Object)) return;

      if ("canvasFrameClick" in payload) {
        if (
          payload.canvasFrameClick === true &&
          document.activeElement === targetFrame &&
          navigator.userActivation?.isActive !== false
        )
          targetFrame.dispatchEvent(new Event("canvas-frame-click", { bubbles: true }));

        return;
      }

      if ("canvasFrameEngaged" in payload) {
        if (payload.canvasFrameEngaged === true)
          targetFrame.dispatchEvent(new Event("canvas-frame-engaged", { bubbles: true }));

        return;
      }

      if ("canvasFrameValues" in payload) {
        if (valuesReported) return;
        const parsed = frameValuesMessage.safeParse(payload);

        if (!parsed.success) return;
        valuesReported = true;
        const current = new Map(parsed.data.canvasFrameValues);
        const before = previousValues.current;
        previousValues.current = current;

        if (before !== null) {
          const changed = [...current].flatMap(([key, value]) =>
            before.has(key) && before.get(key) !== value ? [key] : [],
          );

          if (changed.length > 0)
            targetFrame.contentWindow?.postMessage({ canvasChangedValues: changed }, "*");
        }

        return;
      }

      if ("canvasFrameSelection" in payload) {
        if (board === undefined) return;
        const parsed = frameSelectionMessage.safeParse(payload);

        if (!parsed.success) return;
        const selection = parsed.data.canvasFrameSelection;

        if (selection.type === "set") {
          setFrameSelection(board, selection.channel, selection.value);

          return;
        }

        const previous = subscriptions.get(selection.channel);

        if (previous === undefined && subscriptions.size >= 32) return;
        previous?.();
        subscriptions.set(
          selection.channel,
          subscribeFrameSelection(board, selection.channel, (value) => {
            targetFrame.contentWindow?.postMessage(
              { canvasSelection: { channel: selection.channel, value } },
              "*",
            );
          }),
        );

        return;
      }

      if ("canvasFrameWheel" in payload) {
        if (!canvasNavigation || targetFrame.clientWidth === 0 || targetFrame.clientHeight === 0)
          return;
        const wheel = frameWheelMessage.safeParse(payload);

        if (!wheel.success) return;

        const input = wheel.data.canvasFrameWheel;
        let anchor = wheelAnchor.current;

        const winGeometry = [
          window.screenX,
          window.screenY,
          window.innerWidth,
          window.innerHeight,
          window.outerWidth,
          window.outerHeight,
          window.devicePixelRatio,
        ];

        const windowUnchanged =
          anchor !== null &&
          anchor.pointerRevision === input.pointerRevision &&
          winGeometry.every((value, index) => value === anchor?.geometry[index]);

        if (!windowUnchanged || anchor === null) {
          const rect = targetFrame.getBoundingClientRect();
          const board = targetFrame.closest(".cnv-board")?.getBoundingClientRect();

          const fullGeometry = [...winGeometry, board?.left ?? 0, board?.top ?? 0];

          anchor = {
            geometry: fullGeometry,
            pointerRevision: input.pointerRevision,
            clientX: rect.left + (input.clientX * rect.width) / targetFrame.clientWidth,
            clientY: rect.top + (input.clientY * rect.height) / targetFrame.clientHeight,
          };
          wheelAnchor.current = anchor;
        }

        const synthetic = new WheelEvent("wheel", {
          deltaX: input.deltaX,
          deltaY: input.deltaY,
          deltaMode: input.deltaMode,
          ctrlKey: input.ctrlKey,
          metaKey: input.metaKey,
          shiftKey: input.shiftKey,
          bubbles: true,
          cancelable: true,
          clientX: anchor.clientX,
          clientY: anchor.clientY,
        });

        if (input.wheelDeltaX !== undefined) {
          Object.defineProperty(synthetic, "wheelDeltaX", { value: input.wheelDeltaX });
        }

        if (input.wheelDeltaY !== undefined) {
          Object.defineProperty(synthetic, "wheelDeltaY", { value: input.wheelDeltaY });
        }

        targetFrame.dispatchEvent(synthetic);

        return;
      }

      if ("canvasFrameHeight" in payload || "canvasFrameReport" in payload) {
        if ("canvasFrameReport" in payload) {
          const render = frameRenderMessage.safeParse(payload);

          if (render.success) {
            targetFrame.dataset.frameReport = JSON.stringify(render.data.canvasFrameReport);
            targetFrame.dispatchEvent(new CustomEvent("canvas-frame-report", { bubbles: true }));
          }
        }

        if ("canvasFrameHeight" in payload) {
          const result = frameHeightMessage.safeParse(payload);

          if (result.success) {
            const nextHeight = Math.max(40, Math.ceil(result.data.canvasFrameHeight));
            setHeight((prev) => (prev === nextHeight ? prev : nextHeight));
            heightListener.current?.();
          }
        }

        return;
      }

      if ("canvasFrameNavigate" in payload) {
        const navigation = frameNavigationMessage.safeParse(payload);

        if (navigation.success) {
          targetFrame.dispatchEvent(
            new CustomEvent("canvas-navigate", {
              bubbles: true,
              detail: navigation.data.canvasFrameNavigate,
            }),
          );
        }

        return;
      }

      if (canvasNavigation && "canvasFramePan" in payload) {
        const pan = framePanMessage.safeParse(payload);

        if (!pan.success) return;

        stopPanRef.current();
        const target = targetFrame;
        const rect = target.getBoundingClientRect();

        if (target.clientWidth === 0 || target.clientHeight === 0) return;
        let x = rect.left + (pan.data.canvasFramePan.clientX * rect.width) / target.clientWidth;
        let y = rect.top + (pan.data.canvasFramePan.clientY * rect.height) / target.clientHeight;
        const overlay = document.createElement("div");
        overlay.style.cssText =
          "position:fixed;inset:0;z-index:2147483647;cursor:grabbing;touch-action:none";

        function move(nextEvent: PointerEvent) {
          if ((nextEvent.buttons & 4) === 0) {
            stopPanRef.current();

            return;
          }

          nextEvent.preventDefault();
          target.dispatchEvent(
            new CustomEvent("canvas-frame-pan", {
              bubbles: true,
              detail: { deltaX: nextEvent.clientX - x, deltaY: nextEvent.clientY - y },
            }),
          );
          x = nextEvent.clientX;
          y = nextEvent.clientY;
        }

        const cleanupPan = () => {
          overlay.remove();
          window.removeEventListener("blur", cleanupPan);
        };

        stopPanRef.current = cleanupPan;
        overlay.addEventListener("pointermove", move);
        overlay.addEventListener("pointerup", cleanupPan);
        overlay.addEventListener("pointercancel", cleanupPan);
        overlay.addEventListener("auxclick", (auxEvent) => auxEvent.preventDefault());
        window.addEventListener("blur", cleanupPan);
        document.body.append(overlay);
      }
    };

    syncWindowListener();

    return () => {
      stopPanRef.current();
      unregisterRef.current();
      unregisterRef.current = () => {};

      for (const unsubscribe of subscriptions.values()) unsubscribe();
    };
  }, [board, canvasNavigation, loaded.generation, source, syncWindowListener]);

  useEffect(() => {
    const targetFrame = frame.current;

    if (targetFrame === null) return;

    const syncVisibility = () => {
      if (document.visibilityState === "hidden") {
        targetFrame.removeAttribute("srcdoc");
      } else if (targetFrame.getAttribute("srcdoc") === null) {
        targetFrame.setAttribute("srcdoc", source);
      }
    };

    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);

    return () => {
      document.removeEventListener("visibilitychange", syncVisibility);
      targetFrame.removeAttribute("srcdoc");
    };
  }, [source]);

  if (!active && !loaded.source)
    return (
      <div className="cnv-frame-placeholder" aria-busy={active || undefined} style={{ height }} />
    );

  return (
    <iframe
      key={loaded.generation}
      ref={frame}
      className="cnv-frame"
      title={title}
      sandbox="allow-scripts"
      srcDoc={source}
      style={{ height }}
      onLoad={syncWindowListener}
    />
  );
});
