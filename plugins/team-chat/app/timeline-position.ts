import type { JsonValue } from "@omnyo/plugin-sdk";

/** The view-state slot that holds a channel timeline's reading position. */
export const TIMELINE_POSITION_SLOT = "channel-timeline";

/** Within this many pixels of the end, a reader counts as following the latest message. */
const AT_BOTTOM_PX = 2;

/**
 * Where a reader stood in a channel. The distance is measured from the end of
 * the timeline, because older pages load above and would shift a top offset.
 * `tail` is the space below the newest message when the position was saved, so
 * messages that arrived since can be subtracted on return.
 */
export interface TimelinePosition {
  [key: string]: JsonValue;
  channelId: string;
  atBottom: boolean;
  fromBottom: number;
  lastMessageId: string;
  tail: number;
}

export function isTimelinePosition(
  value: JsonValue,
): value is TimelinePosition {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const { channelId, atBottom, fromBottom, lastMessageId, tail } = value;

  return (
    typeof channelId === "string" &&
    typeof atBottom === "boolean" &&
    typeof fromBottom === "number" &&
    Number.isFinite(fromBottom) &&
    typeof lastMessageId === "string" &&
    typeof tail === "number" &&
    Number.isFinite(tail)
  );
}

interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

export function timelinePosition(
  metrics: ScrollMetrics,
  channel: { channelId: string; lastMessageId: string; tail: number },
): TimelinePosition {
  const fromBottom = Math.max(
    0,
    metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight,
  );

  return {
    channelId: channel.channelId,
    atBottom: fromBottom <= AT_BOTTOM_PX,
    fromBottom,
    lastMessageId: channel.lastMessageId,
    tail: channel.tail,
  };
}

/**
 * The scroll offset that puts a reader back where they stood. `tailNow` is the
 * space below the message that was newest when the position was saved, or null
 * when that message is not rendered; anything beyond the saved tail arrived
 * while the reader was away and sits below their position.
 */
export function restoredScrollTop(
  metrics: Pick<ScrollMetrics, "scrollHeight" | "clientHeight">,
  position: TimelinePosition,
  tailNow: number | null,
): number {
  const end = Math.max(0, metrics.scrollHeight - metrics.clientHeight);

  if (position.atBottom) return end;
  const arrived = tailNow === null ? 0 : Math.max(0, tailNow - position.tail);

  return Math.min(end, Math.max(0, end - position.fromBottom - arrived));
}

/** The view-state slot that holds a reply thread's reading position. */
export const THREAD_POSITION_SLOT = "thread-pane";

/**
 * Where a reader stood in a reply thread. A thread loads whole and grows only
 * at its end, so the offset from the top stays valid on return.
 */
export interface ThreadPosition {
  [key: string]: JsonValue;
  rootMessageId: string;
  atBottom: boolean;
  top: number;
}

export function isThreadPosition(value: JsonValue): value is ThreadPosition {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return false;
  const { rootMessageId, atBottom, top } = value;

  return (
    typeof rootMessageId === "string" &&
    typeof atBottom === "boolean" &&
    typeof top === "number" &&
    Number.isFinite(top)
  );
}

export function threadPosition(
  metrics: ScrollMetrics,
  rootMessageId: string,
): ThreadPosition {
  const fromBottom =
    metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight;

  return {
    rootMessageId,
    atBottom: fromBottom <= AT_BOTTOM_PX,
    top: Math.max(0, metrics.scrollTop),
  };
}

export function restoredThreadScrollTop(
  metrics: Pick<ScrollMetrics, "scrollHeight" | "clientHeight">,
  position: ThreadPosition,
): number {
  const end = Math.max(0, metrics.scrollHeight - metrics.clientHeight);

  return position.atBottom ? end : Math.min(end, position.top);
}

interface SavedPositions<Position> {
  read(): Position | null;
  readEntry(): Position | null;
}

/**
 * What a view that stayed on screen does when its history entry changes.
 * `apply` is a position to put back at once: the reader came back, with Back
 * or Forward, to an entry of the content on screen. `pending` waits for other
 * content to load. A new visit to the content on screen yields neither, so
 * the reader stays where they are.
 */
export function positionForEntryChange<Position>(
  slot: SavedPositions<Position>,
  onScreen: (position: Position) => boolean,
): { apply: Position | null; pending: Position | null } {
  const returned = slot.readEntry();

  if (returned !== null && onScreen(returned))
    return { apply: returned, pending: null };
  const saved = returned ?? slot.read();

  return {
    apply: null,
    pending: saved !== null && !onScreen(saved) ? saved : null,
  };
}
