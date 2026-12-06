import { useMemo } from "react";
import { selectDecisionBackgroundMessages } from "./decision-background";
import type { DecisionContextSource } from "./DecisionContextPane";
import { useDecisionTimeline } from "./DecisionTimelineContext";

export function useDecisionContextSource(
  request: { askedAt: number; interactionId: string | null } | null,
  onOpenInChat?: (rowId: string) => void,
): DecisionContextSource {
  const timeline = useDecisionTimeline();
  const timelineRows = timeline?.timelineRows;
  const askedAt = request?.askedAt ?? null;
  const interactionId = request?.interactionId ?? null;

  const background = useMemo(
    () =>
      timelineRows === undefined || askedAt === null
        ? []
        : selectDecisionBackgroundMessages(timelineRows, {
            askedAt,
            ...(interactionId === null ? {} : { interactionId }),
          }),
    [askedAt, interactionId, timelineRows],
  );

  return useMemo(
    () => ({
      background,
      timeline,
      ...(onOpenInChat ? { onOpenInChat } : {}),
    }),
    [background, onOpenInChat, timeline],
  );
}
