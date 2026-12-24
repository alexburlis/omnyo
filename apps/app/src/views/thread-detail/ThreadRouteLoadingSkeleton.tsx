import type { ComponentProps } from "react";
import { RouteLoadingSkeleton } from "@/components/ui/route-loading-skeleton";
import { useChatWidthClassName } from "@/lib/chat-width-preference";

export function ThreadRouteLoadingSkeleton(
  props: Omit<
    ComponentProps<typeof RouteLoadingSkeleton>,
    "maxWidthClassName" | "className" | "chat"
  >,
) {
  return (
    <RouteLoadingSkeleton
      {...props}
      className="thread-route-loading"
      maxWidthClassName={useChatWidthClassName()}
      chat
      showHeader
    />
  );
}
