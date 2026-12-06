import { useMemo } from "react";
import { useLocation, type Location } from "react-router-dom";
import {
  isTimelineScrollSnapshot,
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

/** The chat timeline's saved reading position for the current history entry. */
export function useTimelineScrollViewState(
  threadId: string,
): TimelineScrollViewState {
  const location = useLocation();

  const slot = useViewStateSlot(
    `thread-timeline:${threadId}`,
    isTimelineScrollSnapshot,
  );

  const ownsScroll = locationOwnsTimelineScroll(location);

  return useMemo(
    () => ({
      read: () => (ownsScroll ? null : slot.read()),
      write: slot.write,
    }),
    [ownsScroll, slot],
  );
}
