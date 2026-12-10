export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface ThumbGeometry {
  size: number;
  offset: number;
}

export const MIN_THUMB = 24;

const OVERFLOW_EDGE = 1;

export function thumbGeometry(
  metrics: ScrollMetrics,
  track: number,
  minThumb = MIN_THUMB,
): ThumbGeometry | null {
  const hidden = metrics.scrollHeight - metrics.clientHeight;

  if (hidden <= OVERFLOW_EDGE || track <= 0 || metrics.scrollHeight <= 0) return null;

  const size = Math.min(
    track,
    Math.max(minThumb, (track * metrics.clientHeight) / metrics.scrollHeight),
  );

  const travel = track - size;
  const progress = Math.min(1, Math.max(0, metrics.scrollTop / hidden));

  return { size, offset: travel * progress };
}

export function dragScrollTop(
  startScrollTop: number,
  deltaY: number,
  metrics: Omit<ScrollMetrics, "scrollTop">,
  track: number,
  thumb: number,
): number {
  const hidden = metrics.scrollHeight - metrics.clientHeight;
  const travel = track - thumb;

  if (hidden <= 0 || travel <= 0) return startScrollTop;

  return Math.min(hidden, Math.max(0, startScrollTop + (deltaY * hidden) / travel));
}

export type ScrollbarPhase =
  | { kind: "hidden" }
  | { kind: "shown" }
  | { kind: "dragging"; pointerId: number; startY: number; startScrollTop: number };

export type ScrollbarEvent =
  | { type: "SCROLL" }
  | { type: "IDLE"; hovered: boolean }
  | { type: "DRAG_START"; pointerId: number; startY: number; startScrollTop: number }
  | { type: "DRAG_END"; pointerId: number };

export function transitionScrollbar(state: ScrollbarPhase, event: ScrollbarEvent): ScrollbarPhase {
  switch (event.type) {
    case "SCROLL":
      return state.kind === "dragging" ? state : { kind: "shown" };
    case "IDLE":
      return state.kind === "shown" && !event.hovered ? { kind: "hidden" } : state;
    case "DRAG_START":
      return {
        kind: "dragging",
        pointerId: event.pointerId,
        startY: event.startY,
        startScrollTop: event.startScrollTop,
      };
    case "DRAG_END":
      return state.kind === "dragging" && state.pointerId === event.pointerId
        ? { kind: "shown" }
        : state;
  }
}
