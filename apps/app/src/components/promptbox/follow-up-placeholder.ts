import type {
  ThreadRuntimeDisplayStatus,
  ThreadWorkSummary,
} from "@omnyo/domain";
import { assertNever } from "@omnyo/domain/core-ui";

export function getFollowUpPromptPlaceholder(
  displayStatus: ThreadRuntimeDisplayStatus,
): string {
  switch (displayStatus) {
    case "provisioning":
      return "Setting up workspace...";
    case "starting":
      return "Starting thread...";
    case "stopping":
      return "Queue a message to run after the stop";
    case "waiting-for-host":
      return "Queue a message for when the host reconnects";
    case "error":
      return "Retry by sending a follow-up message";
    case "pending":
    case "idle":
    case "active":
      return "Ask for a follow-up";
    default:
      return assertNever(displayStatus);
  }
}

export function getCompactFollowUpPromptPlaceholder(
  displayStatus: ThreadRuntimeDisplayStatus,
): string {
  switch (displayStatus) {
    case "provisioning":
      return "Setting up...";
    case "starting":
      return "Starting...";
    case "stopping":
      return "Queue for after the stop";
    case "waiting-for-host":
      return "Queue for when the host is back";
    case "error":
      return "Send a follow-up";
    case "pending":
    case "idle":
    case "active":
      return "Ask a follow-up";
    default:
      return assertNever(displayStatus);
  }
}

export function shouldOfferMobileArchive(
  work: ThreadWorkSummary | null | undefined,
): work is ThreadWorkSummary {
  return (
    work?.primary.label === "ready-to-archive" &&
    work.archive.recommended &&
    work.archive.eligible
  );
}
