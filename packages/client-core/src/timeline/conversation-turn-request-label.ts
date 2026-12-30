import type { TimelineConversationTurnRequest } from "@omnyo/server-contract";

export function turnRequestLabel(
  turnRequest: TimelineConversationTurnRequest,
): string | null {
  if (turnRequest.kind === "message" && turnRequest.status === "pending")
    return "Sending";

  if (turnRequest.kind !== "steer") {
    return null;
  }

  if (turnRequest.status === "pending") return "Steer pending";

  if (turnRequest.status === "rejected") return "Steer failed";

  return "Steer";
}
