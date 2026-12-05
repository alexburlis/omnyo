import type { WorkItem } from "../../shared/work-contract";
import { formatRelativeTime } from "../activity/time";
import { WORK_COPY, checksFailedLabel } from "./copy";
import type { WorkGlyphName } from "./icons";

export interface WorkChip {
  label: string;
  tone: "neutral" | "attention" | "success" | "error";
  glyph: WorkGlyphName;
  pulse: boolean;
}

function chip(
  label: string,
  glyph: WorkGlyphName,
  tone: WorkChip["tone"] = "neutral",
  pulse = false,
): WorkChip {
  return { label, glyph, tone, pulse };
}

function aged(label: string, at: string | null, now: number): string {
  const age = at ? formatRelativeTime(at, now) : "";

  return age ? `${label} · ${age}` : label;
}

export function workCardChips(item: WorkItem, now: number): WorkChip[] {
  const pr = item.pullRequest;

  if (pr?.access === "not_approved")
    return [
      chip(`PR #${pr.number}`, "pr"),
      chip(WORK_COPY.repositoryNotConnected, "alert"),
    ];

  switch (item.stage) {
    case "in_progress":
      if (item.chats.running)
        return [chip(WORK_COPY.chatRunning, "progress", "success", true)];

      if (item.chats.unknown) return [chip(WORK_COPY.chatUnknown, "alert")];

      if (pr?.state === "draft")
        return [chip(`Draft PR #${pr.number}`, "draft")];

      return item.branch
        ? [chip(aged(item.branch.name, item.branch.seenAt, now), "branch")]
        : [];
    case "in_review": {
      if (!pr) return [];
      const chips = [chip(`PR #${pr.number}`, "pr")];

      if (pr.fetchError)
        chips.push(chip(WORK_COPY.prUnavailable, "alert", "attention"));
      else if (pr.checks.state === "passing")
        chips.push(chip(WORK_COPY.checks, "check", "success"));
      else if (pr.checks.state === "failing")
        chips.push(
          chip(
            pr.checks.failed === null
              ? WORK_COPY.checksFailed
              : checksFailedLabel(pr.checks.failed),
            "alert",
            "error",
          ),
        );
      else if (pr.checks.state === "pending")
        chips.push(chip(WORK_COPY.checksRunning, "progress"));

      return chips;
    }

    case "merged": {
      const merged = pr?.state === "merged";

      const chips = [
        chip(
          merged
            ? aged(pr.baseRef ?? "Merged", pr.mergedAt, now)
            : WORK_COPY.markedDone,
          "merge",
        ),
      ];

      if (item.deploy.state === "no_source")
        chips.push(chip(WORK_COPY.noDeploySignal, "alert"));
      else if (item.deploy.state === "unavailable")
        chips.push(chip(WORK_COPY.deployUnavailable, "alert", "attention"));
      else if (item.deploy.state === "not_released")
        chips.push(chip(WORK_COPY.notReleased, "live"));

      return chips;
    }

    case "live":
      return [
        chip(
          aged(
            item.deploy.label ?? item.deploy.environment ?? "Live",
            item.deploy.liveAt,
            now,
          ),
          "check",
          "success",
        ),
      ];
    case "backlog":
    case "todo":
      return pr ? [chip(`PR #${pr.number}`, "pr")] : [];
  }
}
