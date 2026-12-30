import { useLayoutEffect, useRef } from "react";
import type {
  Page,
  Match,
  PdfResponse,
  Tile,
  PdfRequest,
} from "./pdf-protocol";
import { visibleTile, boxes, hit } from "./pdf-geometry";

let nextRenderId = 0;

interface Props {
  worker: Worker;
  info: Page;
  zoom: number;
  matches: Match[];
  current?: Match;
  selection: Match | null;
  onSelect: (match: Match | null) => void;
}

export function PdfPage({
  worker,
  info,
  zoom,
  matches,
  current,
  selection,
  onSelect,
}: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const anchor = useRef(-1);

  useLayoutEffect(() => {
    const surface = canvas.current!;

    return () => {
      // INVARIANT: Drop the backing store on removal, even when the detached element survives until GC.
      surface.width = 0;
      surface.height = 0;
    };
  }, []);

  useLayoutEffect(() => {
    const area = scroller.current!;
    const paper = sheet.current!;
    const surface = canvas.current!;
    let active = 0;
    let disposed = false;
    let pending: Tile | undefined;
    let previous = "";
    let frame = 0;

    function draw(tile: Tile) {
      active = ++nextRenderId;
      worker.postMessage({
        type: "render",
        id: active,
        tile,
      } satisfies PdfRequest);
    }

    const receive = ({ data }: MessageEvent<PdfResponse>) => {
      if (data.type !== "render") return;

      try {
        if (disposed || data.id !== active) return;
        active = 0;

        if (pending) {
          draw(pending);
          pending = undefined;

          return;
        }

        const { x, y, width, height, w, h } = data.tile;

        if (surface.width !== w) surface.width = w;

        if (surface.height !== h) surface.height = h;
        surface
          .getContext("2d")
          ?.putImageData(
            new ImageData(new Uint8ClampedArray(data.pixels), w, h),
            0,
            0,
          );
        Object.assign(surface.style, {
          left: (x / width) * 100 + "%",
          top: (y / height) * 100 + "%",
          width: (w / width) * 100 + "%",
          height: (h / height) * 100 + "%",
        });
        surface.dataset.page = String(info.page);
        surface.dataset.turn = String(info.rotation);
      } finally {
        // INVARIANT: putImageData has synchronously copied the worker's single-use buffer.
        const { pixels } = data;

        if ("transfer" in pixels && typeof pixels.transfer === "function")
          pixels.transfer(0);
      }
    };

    function update() {
      if (disposed || !area.clientWidth || !area.clientHeight) return;

      const factor =
        zoom ||
        Math.min(
          (area.clientWidth - 24) / info.width,
          (area.clientHeight - 24) / info.height,
        );

      const width = Math.max(1, Math.round(info.width * factor));
      const height = Math.max(1, Math.round(info.height * factor));
      paper.style.width = width + "px";
      paper.style.height = height + "px";
      const tile = visibleTile(info, width, height, area, paper);
      const key = JSON.stringify(tile);

      if (key === previous) return;
      previous = key;

      if (active) pending = tile;
      else draw(tile);
    }

    function schedule() {
      if (disposed) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    }

    worker.addEventListener("message", receive);
    area.addEventListener("scroll", schedule);
    const observer = new ResizeObserver(schedule);
    observer.observe(area);
    update();

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      worker.removeEventListener("message", receive);
      area.removeEventListener("scroll", schedule);
      observer.disconnect();
    };
  }, [info, zoom, worker]);

  useLayoutEffect(() => {
    const el = sheet.current?.querySelector('[data-pdf-mark="active"]');

    if (el) el.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current, info, zoom]);

  function position(e: React.PointerEvent) {
    const bounds = sheet.current!.getBoundingClientRect();

    return hit(
      info.glyphs,
      (e.clientX - bounds.left) / bounds.width,
      (e.clientY - bounds.top) / bounds.height,
      bounds.width,
      bounds.height,
    );
  }

  function mark(range: Match, mode: "active" | "result" | "selection") {
    return boxes(info.glyphs, range, info.width, info.height).map(
      ({ x, y, right, bottom }, i) => (
        <span
          key={mode + "-" + range.start + "-" + i}
          data-pdf-mark={mode}
          className="pointer-events-none absolute"
          style={{
            left: x * 100 + "%",
            top: y * 100 + "%",
            width: (right - x) * 100 + "%",
            height: (bottom - y) * 100 + "%",
            backgroundColor:
              mode === "selection"
                ? "#3489ff59"
                : mode === "active"
                  ? "#fb8b2480"
                  : "#ffe13170",
          }}
        />
      ),
    );
  }

  return (
    <div
      ref={scroller}
      className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/50 p-3"
      data-pdf-scroll=""
    >
      <div
        ref={sheet}
        className="relative mx-auto cursor-text overflow-hidden bg-white text-black shadow-sm select-none"
        data-pdf-sheet=""
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          anchor.current = position(e);
          onSelect(null);

          if (anchor.current >= 0)
            e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (
            anchor.current < 0 ||
            !e.currentTarget.hasPointerCapture(e.pointerId)
          )
            return;
          const index = position(e);

          if (index >= 0)
            onSelect({
              page: info.page,
              start: Math.min(anchor.current, index),
              end: Math.max(anchor.current, index) + 1,
            });
        }}
        onLostPointerCapture={() => {
          anchor.current = -1;
        }}
        onDoubleClick={(e) => {
          const bounds = sheet.current!.getBoundingClientRect();

          const i = hit(
            info.glyphs,
            (e.clientX - bounds.left) / bounds.width,
            (e.clientY - bounds.top) / bounds.height,
            bounds.width,
            bounds.height,
          );

          if (i < 0) return;
          let start = i;
          let end = i + 1;

          while (start > 0 && info.glyphs[start - 1]?.text.trim()) start--;

          while (info.glyphs[end]?.text.trim()) end++;
          onSelect({ page: info.page, start, end });
        }}
      >
        <canvas
          className="absolute max-w-none"
          ref={canvas}
          aria-label={"Page " + info.page}
        />
        <span className="sr-only">
          {info.glyphs.map((g) => g.text).join("")}
        </span>
        {matches.map((m) => mark(m, m === current ? "active" : "result"))}
        {selection && mark(selection, "selection")}
      </div>
    </div>
  );
}
