import "./macbook.css";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * A 14-inch MacBook Pro. The machine is a WebGL model (mac3d); the display is ordinary DOM laid over the
 * model's glass, so whatever is passed as children runs as the Mac's screen.
 */
export function MacBook({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const lid = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    let dispose: (() => void) | undefined;

    const load = () => {
      void import("./mac3d").then(({ createMac3D }) => {
        if (!live || !host.current || !canvas.current || !lid.current) return;

        dispose = createMac3D({
          host: host.current,
          canvas: canvas.current,
          lid: lid.current,
        });
      });
    };

    const timer = window.setTimeout(load, 250);

    return () => {
      live = false;
      window.clearTimeout(timer);
      dispose?.();
    };
  }, []);

  return (
    <div
      className={className ? `mac ${className}` : "mac"}
      data-anchor="mac"
      ref={host}
    >
      <div className="mac-rig">
        <canvas className="mac-gl" ref={canvas} aria-hidden="true" />
        <div className="mac-lid" ref={lid}>
          <div className="mac-screen">{children}</div>
          <i className="mac-notch" aria-hidden="true" />
          <i className="mac-glass" aria-hidden="true" />
          <i className="mac-q" data-q="0" aria-hidden="true" />
          <i className="mac-q" data-q="1" aria-hidden="true" />
          <i className="mac-q" data-q="2" aria-hidden="true" />
          <i className="mac-q" data-q="3" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
