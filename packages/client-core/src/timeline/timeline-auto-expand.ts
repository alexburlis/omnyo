import {
  assertNever,
  hasTimelineExplorationIntent,
  isTimelineActivityRow,
  type ThreadTimelineViewRow,
  type TimelineViewWorkRow,
  type TimelineWorkSummaryChild,
} from "@omnyo/thread-view";
import { deferredTimelineContentItemId } from "./deferred-content.js";

function isWorkRowExpandable(row: TimelineViewWorkRow): boolean {
  switch (row.workKind) {
    case "web-search":
    case "web-fetch":
    case "approval":
      return false;
    case "image-generation":
      return row.status !== "pending" || Boolean(row.path || row.error);
    case "image-view":
      return true;
    case "question":
      return row.lifecycle === "answered" || row.lifecycle === "resolving";
    case "form":
      return (
        row.presentation.detail !== undefined &&
        row.presentation.detail.trim().length > 0
      );
    case "command":
      return !hasTimelineExplorationIntent(row);
    case "tool":
      return true;
    case "file-read":
    case "search":
      return false;
    case "plan-steps":
      return row.steps.length > 0;
    case "extension":
      return (
        row.presentation.detail !== undefined &&
        row.presentation.detail.trim().length > 0
      );
    case "file-change":
      return true;
    case "delegation":
      return (
        row.childRows === null ||
        row.childRows.length > 0 ||
        row.output.trim().length > 0
      );
    case "workflow":
      return (
        row.workflow !== null || row.summary !== null || row.error !== null
      );
    default:
      return assertNever(row);
  }
}

export function isRowExpandable(row: ThreadTimelineViewRow): boolean {
  switch (row.kind) {
    case "conversation":
      return false;
    case "system":
      return (
        !isTimelineActivityRow(row) &&
        (deferredTimelineContentItemId(row) !== null ||
          (row.detail !== null && row.detail.trim().length > 0))
      );
    case "bundle-summary":
    case "step-summary":
      return row.children.length > 0;
    case "turn":
      return true;
    case "work":
      return isWorkRowExpandable(row);
    default:
      return assertNever(row);
  }
}

export function isNonExpandableSummary(
  children: readonly TimelineWorkSummaryChild[],
): boolean {
  return (
    children.length > 0 && children.every((child) => !isRowExpandable(child))
  );
}
