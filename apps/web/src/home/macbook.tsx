import "./macbook.css";

import { useEffect, useRef, type ReactNode } from "react";

import { MAC } from "./mac3d/dimensions";

const percent = (part: number, whole: number) => `${(100 * part) / whole}%`;

const topCorners = (radius: number, width: number, height: number) => {
  const x = percent(radius, width);
  const y = percent(radius, height);

  return `${x} ${x} 0 0 / ${y} ${y} 0 0`;
};

const side = (MAC.width - MAC.screenWidth) / 2;

const lidStyle = {
  aspectRatio: `${MAC.width} / ${MAC.lidHeight}`,
  borderRadius: topCorners(MAC.corner, MAC.width, MAC.lidHeight),
};

const island = { width: 11.6, height: 6.2, top: 1.7 };

const panelStyle = {
  "--island-width": percent(island.width, MAC.screenWidth),
  "--island-height": percent(island.height, MAC.screenHeight),
  "--island-position": percent(island.top, MAC.screenHeight - island.height),
  "--lens-center": percent(island.top + island.height / 2, MAC.screenHeight),
  top: percent(MAC.screenTop, MAC.lidHeight),
  left: percent(side, MAC.width),
  width: percent(MAC.screenWidth, MAC.width),
  height: percent(MAC.screenHeight, MAC.lidHeight),
  borderRadius: topCorners(
    MAC.corner - side,
    MAC.screenWidth,
    MAC.screenHeight,
  ),
};

let model: Promise<typeof import("./mac3d")> | undefined;

/** Fetches the model once. The first call is made as this module loads in a browser, so the download overlaps hydration. */
const loadModel = () => (model ??= import("./mac3d"));

if (typeof window !== "undefined") void loadModel().catch(() => {});

/**
 * A 16-inch MacBook Pro. The machine is a WebGL model (mac3d); the display is ordinary DOM laid over the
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
        <div className="mac-lid" ref={lid} style={lidStyle}>
          <div className="mac-panel" style={panelStyle}>
            <div className="mac-screen">{children}</div>
          </div>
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
