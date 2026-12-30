import { Icon, lockSpinnerPhase, type IconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { ThreadListIndicatorKind } from "@omnyo/client-core";
import { threadIndicatorLabel } from "@/lib/thread-indicator-label";
import type {
  PluginComposerThreadRowStatus,
  PluginThreadStatusGlyphProps,
} from "@omnyo/plugin-sdk";
import { pluginIconName } from "@/components/plugin/PluginIcon";
import {
  SIDEBAR_STATUS_ICON_CLASS,
  SIDEBAR_SUCCESS_STATUS_COLOR_CLASS,
} from "@omnyo/shared-ui/sidebar-row-classes";

const WAITING_ICONS = {
  "waiting-for-input": "CircleQuestion",
  "input-welcome": "MessageQuestion",
  "callback-waiting": "CircleDashed",
  "dependency-failed": "CircleAlert",
  external: "Sent",
} satisfies Partial<Record<ThreadListIndicatorKind, IconName>>;

function subagentCountLabel(count: number): string {
  return count === 1 ? "1 subagent" : `${count} subagents`;
}

function WorkingThreadIndicator({
  label,
  size,
  subagents,
}: {
  label: string | null;
  size: "default" | "compact";
  subagents: number;
}) {
  const sizeClass = size === "compact" ? "size-3.5" : SIDEBAR_STATUS_ICON_CLASS;

  const count = subagents > 0 ? subagentCountLabel(subagents) : null;

  return (
    <span
      role="img"
      className={cn(
        "pointer-events-none relative inline-flex shrink-0 items-center justify-center",
        count && "text-timeline-accent",
        sizeClass,
      )}
      aria-label={[label, count].filter(Boolean).join(" · ") || undefined}
    >
      <span
        className="omnyo-spinner absolute inset-0"
        aria-hidden
        onAnimationStart={lockSpinnerPhase}
      />
      {count && (
        <span
          className={cn(
            "text-2xs font-semibold leading-none",
            subagents < 10 ? "tabular-nums" : "tracking-tighter",
          )}
        >
          {subagents}
        </span>
      )}
    </span>
  );
}

function PluginThreadRowStatusIndicator({
  status,
  size,
  subagents,
}: {
  status: PluginComposerThreadRowStatus;
  size: "default" | "compact";
  subagents: number;
}) {
  const iconSizeClass =
    size === "compact" ? "size-3.5" : SIDEBAR_STATUS_ICON_CLASS;

  if (status.tone === "running") {
    return (
      <WorkingThreadIndicator
        label={status.label}
        size={size}
        subagents={subagents}
      />
    );
  }

  return (
    <Icon
      name={pluginIconName(status.icon)}
      className={cn(
        "pointer-events-none shrink-0",
        iconSizeClass,
        status.tone === "success"
          ? SIDEBAR_SUCCESS_STATUS_COLOR_CLASS
          : status.tone === "error"
            ? "text-destructive-text"
            : "text-muted-foreground",
      )}
      aria-label={status.label}
    />
  );
}

interface ThreadStatusResolution {
  accessibleLabel: string | null;
  indicatorKind: ThreadListIndicatorKind | "archived";
  rowStatusIsVisible: boolean;
}

export function resolveThreadStatus(
  indicator: ThreadListIndicatorKind,
  rowStatus: PluginComposerThreadRowStatus | null = null,
  archived = false,
): ThreadStatusResolution {
  const indicatorKind = archived ? "archived" : indicator;

  const rowStatusIsVisible =
    !archived &&
    rowStatus !== null &&
    indicatorKind !== "runtime" &&
    indicatorKind !== "unread-error" &&
    indicatorKind !== "waiting-for-input" &&
    indicatorKind !== "input-welcome" &&
    indicatorKind !== "callback-waiting" &&
    indicatorKind !== "dependency-failed" &&
    indicatorKind !== "external";

  return {
    accessibleLabel: rowStatusIsVisible
      ? rowStatus.label
      : indicatorKind === "archived"
        ? "Archived thread"
        : threadIndicatorLabel(indicatorKind),
    indicatorKind,
    rowStatusIsVisible,
  };
}

export function ThreadStatusGlyph({
  indicator,
  archived = false,
  rowStatus = null,
  hideIdleDraftLabel = false,
  size = "default",
  experimental_subagents: subagents = 0,
}: PluginThreadStatusGlyphProps) {
  const iconSizeClass =
    size === "compact" ? "size-3.5" : SIDEBAR_STATUS_ICON_CLASS;

  const { indicatorKind: kind, rowStatusIsVisible } = resolveThreadStatus(
    indicator,
    rowStatus,
    archived,
  );

  if (rowStatusIsVisible && rowStatus) {
    return (
      <PluginThreadRowStatusIndicator
        status={rowStatus}
        size={size}
        subagents={subagents}
      />
    );
  }

  switch (kind) {
    case "archived":
      return (
        <Icon
          name="Archive"
          className={iconSizeClass}
          aria-label="Archived thread"
        />
      );
    case "unread-error":
      return (
        <Icon
          name="CircleX"
          className={cn("text-destructive-text", iconSizeClass)}
          aria-label={threadIndicatorLabel(kind) ?? undefined}
        />
      );
    case "waiting-for-input":
    case "input-welcome":
    case "callback-waiting":
    case "dependency-failed":
    case "external":
      return (
        <Icon
          name={WAITING_ICONS[kind]}
          className={cn("text-subtle-foreground", iconSizeClass)}
          aria-label={threadIndicatorLabel(kind) ?? undefined}
        />
      );
    case "working-draft":
    case "runtime":
      return (
        <WorkingThreadIndicator
          label={threadIndicatorLabel(kind)}
          size={size}
          subagents={subagents}
        />
      );
    case "draft":
      return (
        <Icon
          name="Edit"
          className={cn(
            "pointer-events-none shrink-0 text-muted-foreground",
            iconSizeClass,
          )}
          {...(hideIdleDraftLabel
            ? { "aria-hidden": true }
            : { "aria-label": threadIndicatorLabel(kind) ?? undefined })}
        />
      );
    case "ready-to-archive":
      return (
        <Icon
          name="Archive"
          className={cn(SIDEBAR_SUCCESS_STATUS_COLOR_CLASS, iconSizeClass)}
          aria-label={threadIndicatorLabel(kind) ?? undefined}
        />
      );
    case "open":
      return (
        <Icon
          name="CircleCheck"
          className={cn(SIDEBAR_SUCCESS_STATUS_COLOR_CLASS, iconSizeClass)}
          aria-label={threadIndicatorLabel(kind) ?? undefined}
        />
      );
  }
}
