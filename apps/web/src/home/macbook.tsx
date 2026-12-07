import "./macbook.css";

import { useEffect, useRef, type ReactNode } from "react";

let model: Promise<typeof import("./mac3d")> | undefined;

/** Fetches the model once. The first call is made as this module loads in a browser, so the download overlaps hydration. */
const loadModel = () => (model ??= import("./mac3d"));

if (typeof window !== "undefined") void loadModel().catch(() => {});

/**
 * A 14-inch MacBook Pro. The machine is a WebGL model (mac3d); the display is ordinary DOM laid over the
 * model's glass, so whatever is passed as children runs as the Mac's screen. Without WebGL the lid is drawn flat.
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

    const flat = () => {
      if (live && host.current) host.current.dataset.flat = "";
    };

    loadModel()
      .then(({ createMac3D }) => {
        if (!live || !host.current || !canvas.current || !lid.current) return;

        dispose = createMac3D({
          host: host.current,
          canvas: canvas.current,
          lid: lid.current,
        });
      })
      .catch(flat);

    return () => {
      live = false;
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
