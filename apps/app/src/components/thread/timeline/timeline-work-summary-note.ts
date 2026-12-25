import {
  analyzeWorkFailureRecovery,
  isBenignNonZeroCommandExit,
  type ThreadTimelineViewRow,
  type TimelineWorkSummaryChild,
  type WorkFailureStep,
} from "@omnyo/thread-view";

export interface TimelineWorkSummaryNote {
  text: string;
  tone: "negative" | "meta";
}

export function isFailedTimelineWork(
  row: ThreadTimelineViewRow | TimelineWorkSummaryChild,
): boolean {
  if (row.kind !== "work") return false;

  if (row.workKind === "command") {
    const benign =
      row.status !== "interrupted" &&
      row.approvalStatus !== "denied" &&
      isBenignNonZeroCommandExit(row.command, row.exitCode, row.output);

    if (benign) return false;

    return (
      row.status === "error" ||
      (row.status === "completed" &&
        row.exitCode !== null &&
        row.exitCode !== 0)
    );
  }

  return row.status === "error";
}

export function timelineRowToWorkFailureSteps(
  rows: readonly (ThreadTimelineViewRow | TimelineWorkSummaryChild)[],
): WorkFailureStep[] {
  const steps: WorkFailureStep[] = [];

  for (const row of rows) {
    if (row.kind === "bundle-summary" || row.kind === "step-summary") {
      steps.push(...timelineRowToWorkFailureSteps(row.children));
      continue;
    }

    if (row.kind === "turn") {
      if (row.children !== null && row.children.length > 0) {
        steps.push(...timelineRowToWorkFailureSteps(row.children));
      } else if (row.status === "error") {
        steps.push({
          category: "error",
          failed: true,
          interrupted: false,
          succeeded: false,
        });
      }

      continue;
    }

    if (row.kind === "system") {
      if (row.systemKind === "error") {
        steps.push({
          category: "error",
          failed: true,
          interrupted: false,
          succeeded: false,
        });
      }

      continue;
    }

    if (row.kind !== "work") continue;

    if (row.workKind === "command") {
      const benign =
        row.status !== "interrupted" &&
        row.approvalStatus !== "denied" &&
        isBenignNonZeroCommandExit(row.command, row.exitCode, row.output);

      const failed = isFailedTimelineWork(row);

      steps.push({
        category: "command",
        failed,
        interrupted: row.status === "interrupted",
        succeeded: !failed && (row.status === "completed" || benign),
        command: row.command,
      });
      continue;
    }

    switch (row.workKind) {
      case "file-read":
      case "search":
      case "image-view":
      case "web-search":
      case "web-fetch":
        steps.push({
          category: "exploration",
          failed: row.status === "error",
          interrupted: row.status === "interrupted",
          succeeded: row.status === "completed",
        });
        break;
      case "file-change":
        steps.push({
          category: "file-change",
          failed: row.status === "error",
          interrupted: row.status === "interrupted",
          succeeded: row.status === "completed",
        });
        break;
      case "tool":
      case "extension":
      case "delegation":
      case "workflow":
      case "image-generation":
        steps.push({
          category: "tool",
          failed: row.status === "error",
          interrupted: row.status === "interrupted",
          succeeded: row.status === "completed",
          toolName: "toolName" in row ? row.toolName : undefined,
        });
        break;
      case "plan-steps":
      case "approval":
      case "question":
      case "form":
        break;
    }
  }

  return steps;
}

export function timelineWorkSummaryNote(
  children: readonly TimelineWorkSummaryChild[],
): TimelineWorkSummaryNote | null {
  const { unrecoveredCount, recoveredWorkCount, interruptedCount } =
    analyzeWorkFailureRecovery(timelineRowToWorkFailureSteps(children));

  if (unrecoveredCount > 0) {
    const parts = [
      `${unrecoveredCount} failed`,
      interruptedCount > 0 ? `${interruptedCount} interrupted` : null,
    ].filter((part): part is string => part !== null);

    return { text: parts.join(", "), tone: "negative" };
  }

  if (recoveredWorkCount > 0) {
    const parts = [
      `${recoveredWorkCount} failed, then passed`,
      interruptedCount > 0 ? `${interruptedCount} interrupted` : null,
    ].filter((part): part is string => part !== null);

    return { text: parts.join(", "), tone: "meta" };
  }

  if (interruptedCount > 0) {
    return { text: `${interruptedCount} interrupted`, tone: "meta" };
  }

  return null;
}
