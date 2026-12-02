import { memo, useCallback, useEffect, useRef, useState } from "react";
import type { IslandAccent } from "../contract";
import { registerFrameWindow, themeFrameVariables } from "../lib/frame-bridge";
import {
  frameDocument,
  frameHeightMessage,
  frameNavigationMessage,
  framePanMessage,
  frameRenderMessage,
  frameWheelMessage,
} from "../lib/frame-document";

export const HtmlFrame = memo(function HtmlFrame({
  html,
  title,
  accent,
  canvasNavigation,
  active = true,
  data = null,
  onHeight,
  onDocument,
}: {
  html: string;
  title: string;
  accent?: IslandAccent;
  canvasNavigation: boolean;
  active?: boolean;
  data?: string | null;
  onHeight?(): void;
  onDocument?(): void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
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

  const [height, setHeight] = useState(160);
  const [loaded, setLoaded] = useState<{ source: string; generation: number } | null>(null);
  const source = loaded?.source ?? null;

  useEffect(() => {
    const theme = themeFrameVariables(accent);

    const next = frameDocument(html, theme.variables, theme.colorScheme, canvasNavigation, data);

    setLoaded((current) =>
      current?.source === next
        ? current
        : { source: next, generation: (current?.generation ?? 0) + 1 },
    );
  }, [html, accent, canvasNavigation, data]);

  useEffect(() => {
    if (loaded !== null) documentListener.current?.();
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

    receiveRef.current = (event: MessageEvent) => {
      const targetFrame = frame.current;

      if (targetFrame === null) return;

      const navigation = frameNavigationMessage.safeParse(event.data);

      if (navigation.success) {
        targetFrame.dispatchEvent(
          new CustomEvent("canvas-navigate", {
            bubbles: true,
            detail: navigation.data.canvasFrameNavigate,
          }),
        );

        return;
      }

      const render = frameRenderMessage.safeParse(event.data);

      if (render.success) {
        targetFrame.dataset.frameReport = JSON.stringify(render.data.canvasFrameReport);
        targetFrame.dispatchEvent(new CustomEvent("canvas-frame-report", { bubbles: true }));
      }

      const result = frameHeightMessage.safeParse(event.data);

      if (result.success) {
        setHeight(Math.max(40, Math.ceil(result.data.canvasFrameHeight)));
        heightListener.current?.();

        return;
      }

      if (!canvasNavigation) return;
      const pan = framePanMessage.safeParse(event.data);

      if (pan.success) {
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

        return;
      }

      const wheel = frameWheelMessage.safeParse(event.data);

      if (!wheel.success || targetFrame.clientWidth === 0 || targetFrame.clientHeight === 0) return;

      const rect = targetFrame.getBoundingClientRect();
      const input = wheel.data.canvasFrameWheel;
      const board = targetFrame.closest(".cnv-board")?.getBoundingClientRect();

      const geometry = [
        window.screenX,
        window.screenY,
        window.innerWidth,
        window.innerHeight,
        window.outerWidth,
        window.outerHeight,
        window.devicePixelRatio,
        board?.left ?? 0,
        board?.top ?? 0,
      ];

      let anchor = wheelAnchor.current;

      if (
        anchor === null ||
        anchor.pointerRevision !== input.pointerRevision ||
        geometry.some((value, index) => value !== anchor?.geometry[index])
      ) {
        anchor = {
          geometry,
          pointerRevision: input.pointerRevision,
          clientX: rect.left + (input.clientX * rect.width) / targetFrame.clientWidth,
          clientY: rect.top + (input.clientY * rect.height) / targetFrame.clientHeight,
        };
        wheelAnchor.current = anchor;
      }

      targetFrame.dispatchEvent(
        new WheelEvent("wheel", {
          ...input,
          bubbles: true,
          cancelable: true,
          clientX: anchor.clientX,
          clientY: anchor.clientY,
        }),
      );
    };

    syncWindowListener();

    return () => {
      stopPanRef.current();
      unregisterRef.current();
      unregisterRef.current = () => {};
    };
  }, [canvasNavigation, loaded?.generation, source, syncWindowListener]);

  if (source === null)
    return (
      <div className="cnv-frame-placeholder" aria-busy={active || undefined} style={{ height }} />
    );

  return (
    <iframe
      key={loaded?.generation}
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
