import { useMemo, useState } from "react";
import type { TimelineRow } from "@omnyo/server-contract";
import { useLocation, type Location } from "react-router-dom";
import {
  BOTTOM_SCROLL_SNAPSHOT,
  isTimelineScrollSnapshot,
  type TimelineScrollSnapshot,
  type TimelineScrollViewState,
} from "@/components/ui/bottom-anchored-scroll-snapshot";
import { useViewStateSlot } from "@/lib/view-state/use-view-state-slot";
import { readSearchMessageTarget } from "./useScrollToSearchedMessage.js";

/**
 * A hash (an anchor or a message link) or a search result names its own
 * scroll target, and its owner scrolls there; a saved position must not
 * compete with it.
 */
export function locationOwnsTimelineScroll(
  location: Pick<Location, "hash" | "state">,
): boolean {
  return (
    location.hash.length > 1 || readSearchMessageTarget(location.state) !== null
  );
}

interface OpeningTimeline {
  unreadSince: number | null;
  rows: readonly TimelineRow[];
  pending: boolean;
}

function unreadPosition(
  cutoff: number | null,
  timeline: OpeningTimeline | undefined,
): TimelineScrollSnapshot | null {
  if (cutoff === null || !timeline) return null;

  if (timeline.pending) return BOTTOM_SCROLL_SNAPSHOT;

  for (let index = timeline.rows.length - 1; index >= 0; index -= 1) {
    const row = timeline.rows[index];

    if (
      row?.kind === "conversation" &&
      row.role === "assistant" &&
      Math.max(row.startedAt, row.createdAt) > cutoff
    ) {
      return {
        kind: "anchor",
        rowId: row.id,
        descendantIndex: null,
        offset: 0,
      };
    }
  }

  return BOTTOM_SCROLL_SNAPSHOT;
}

/** The chat timeline's saved reading position for the current history entry. */
export function useTimelineScrollViewState(
  threadId: string,
  timeline?: OpeningTimeline,
): TimelineScrollViewState {
  const location = useLocation();

  const slot = useViewStateSlot(
    `thread-timeline:${threadId}`,
    isTimelineScrollSnapshot,
  );

  const ownsScroll = locationOwnsTimelineScroll(location);

  /** Keep the opening cutoff across read acknowledgements and pick a reply only once per visit. */
  const capture = (cutoff: number | null) => ({
    slot,
    cutoff,
    waiting: cutoff !== null && timeline?.pending === true,
    position: unreadPosition(cutoff, timeline),
  });

  const cutoff = ownsScroll ? null : (timeline?.unreadSince ?? null);
  const [opening, setOpening] = useState(() => capture(cutoff));

  if (opening.slot !== slot) setOpening(capture(cutoff));
  else if (opening.waiting && !timeline?.pending)
    setOpening(capture(opening.cutoff));

  const { position } = opening;

  return useMemo(
    () => ({
      read: () => (ownsScroll ? null : (position ?? slot.read())),
      write: slot.write,
    }),
    [ownsScroll, position, slot],
  );
}
