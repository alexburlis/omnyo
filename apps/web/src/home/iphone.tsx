import "./iphone.css";

import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import {
  IPHONE_GL_PAD,
  createIPhoneBodyRenderer,
  createIPhoneReflectionRenderer,
} from "./iphone-model";

const BODY_SILVER = 0.44;

const REFLECT_STRENGTH = 0.42;

const SIGNAL_BARS = [0, 1, 2, 3] as const;

const STROKE = {
  fill: "none",
  stroke: "currentColor",
  strokeLinecap: "round",
  strokeLinejoin: "round",
  strokeWidth: 2,
} as const;

const GL_CANVAS_STYLE = {
  inset: `${-IPHONE_GL_PAD}px`,
  width: `calc(100% + ${IPHONE_GL_PAD * 2}px)`,
  height: `calc(100% + ${IPHONE_GL_PAD * 2}px)`,
} as const;

function StatusBar() {
  return (
    <div className="iphone-status" aria-hidden="true">
      <span className="iphone-time">9:41</span>
      <span className="iphone-signals">
        <svg viewBox="0 0 18 12" className="iphone-bars">
          {SIGNAL_BARS.map((bar) => (
            <rect
              key={bar}
              fill="currentColor"
              height={4 + bar * 2.6}
              rx="1"
              width="3.2"
              x={bar * 4.8}
              y={12 - 4 - bar * 2.6}
            />
          ))}
        </svg>
        <svg viewBox="0 0 17 12" className="iphone-wifi">
          <path
            {...STROKE}
            d="M1.7 4.5a9.8 9.8 0 0 1 13.6 0M4.3 7.1a6.1 6.1 0 0 1 8.4 0"
            strokeWidth="2.1"
          />
          <circle cx="8.5" cy="10.1" fill="currentColor" r="1.7" />
        </svg>
        <svg viewBox="0 0 28 13" className="iphone-battery">
          <rect
            fill="none"
            height="12"
            rx="3.8"
            stroke="currentColor"
            strokeOpacity="0.4"
            width="24"
            x="0.5"
            y="0.5"
          />
          <rect
            fill="currentColor"
            height="8"
            rx="2.2"
            width="17"
            x="2.5"
            y="2.5"
          />
          <path
            d="M26.4 4.4v4.2a2.2 2.2 0 0 0 0-4.2Z"
            fill="currentColor"
            fillOpacity="0.45"
          />
        </svg>
      </span>
    </div>
  );
}

/**
 * Glassy UI's 6.3-inch titanium iPhone Pro chassis for narrow/mobile viewports,
 * wrapping live screen content under an iOS status bar, Dynamic Island and studio glass sheen.
 */
export function IPhone({ children }: { children: ReactNode }) {
  const frameRef = useRef<HTMLDivElement>(null);
  const bodyCanvasRef = useRef<HTMLCanvasElement>(null);
  const reflectCanvasRef = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const frame = frameRef.current;
    const bodyCanvas = bodyCanvasRef.current;
    const reflectCanvas = reflectCanvasRef.current;

    if (!frame || !bodyCanvas || !reflectCanvas) return;

    let bodyRenderer = createIPhoneBodyRenderer(bodyCanvas);
    let reflectRenderer = createIPhoneReflectionRenderer(reflectCanvas);

    if (bodyRenderer) frame.dataset.iphoneGl = "";

    if (reflectRenderer) frame.dataset.iphoneReflect = "";

    const draw = () => {
      const width = frame.clientWidth;
      const height = frame.clientHeight;

      if (width <= 0 || height <= 0) return;

      frame.style.setProperty("--ip-w", `${width}px`);

      bodyRenderer?.draw({
        width,
        height,
        pad: IPHONE_GL_PAD,
        silver: BODY_SILVER,
      });

      reflectRenderer?.draw({
        width,
        height,
        strength: REFLECT_STRENGTH,
      });
    };

    const loseBody = (event: Event) => {
      event.preventDefault();
      bodyRenderer = null;
      delete frame.dataset.iphoneGl;
    };

    const loseReflection = (event: Event) => {
      event.preventDefault();
      reflectRenderer = null;
      delete frame.dataset.iphoneReflect;
    };

    const restoreBody = () => {
      bodyRenderer = createIPhoneBodyRenderer(bodyCanvas);

      if (bodyRenderer) frame.dataset.iphoneGl = "";
      draw();
    };

    const restoreReflection = () => {
      reflectRenderer = createIPhoneReflectionRenderer(reflectCanvas);

      if (reflectRenderer) frame.dataset.iphoneReflect = "";
      draw();
    };

    bodyCanvas.addEventListener("webglcontextlost", loseBody);
    bodyCanvas.addEventListener("webglcontextrestored", restoreBody);
    reflectCanvas.addEventListener("webglcontextlost", loseReflection);
    reflectCanvas.addEventListener("webglcontextrestored", restoreReflection);
    draw();

    const observer = new ResizeObserver(draw);

    observer.observe(frame);

    return () => {
      observer.disconnect();
      bodyCanvas.removeEventListener("webglcontextlost", loseBody);
      bodyCanvas.removeEventListener("webglcontextrestored", restoreBody);
      reflectCanvas.removeEventListener("webglcontextlost", loseReflection);
      reflectCanvas.removeEventListener(
        "webglcontextrestored",
        restoreReflection,
      );
      delete frame.dataset.iphoneGl;
      delete frame.dataset.iphoneReflect;
      bodyRenderer?.destroy();
      reflectRenderer?.destroy();
    };
  }, []);

  useEffect(() => {
    const frame = frameRef.current;

    if (!frame) return;

    const refresh = () => {
      const width = frame.clientWidth;

      if (width > 0) frame.style.setProperty("--ip-w", `${width}px`);
    };

    refresh();
  }, []);

  return (
    <div className="iphone-frame" ref={frameRef}>
      <span className="iphone-halo" aria-hidden="true" />
      <canvas
        className="iphone-gl"
        ref={bodyCanvasRef}
        style={GL_CANVAS_STYLE}
        aria-hidden="true"
      />
      <span className="iphone-keys" aria-hidden="true" />
      <div className="iphone-shell">
        <div className="iphone-bezel">
          <div className="iphone-screen">
            {children}
            <StatusBar />
            <span className="iphone-island" aria-hidden="true">
              <i className="iphone-lens" />
            </span>
            <span className="iphone-home" aria-hidden="true" />
          </div>
        </div>
        <canvas
          className="iphone-reflect"
          ref={reflectCanvasRef}
          width={256}
          height={256}
          aria-hidden="true"
        />
      </div>
      <i className="mac-q" data-q="0" aria-hidden="true" />
      <i className="mac-q" data-q="1" aria-hidden="true" />
      <i className="mac-q" data-q="2" aria-hidden="true" />
      <i className="mac-q" data-q="3" aria-hidden="true" />
    </div>
  );
}
