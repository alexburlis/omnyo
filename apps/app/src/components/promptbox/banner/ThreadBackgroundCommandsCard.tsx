import { useRef, useState } from "react";
import { NavLink } from "react-router-dom";
import type { ComposerChildThread } from "../child-thread-activity";
import type { ComposerActivity } from "../composer-activity";
import { useInterfaceOption } from "@/lib/interface-detail";
import { ThreadTitle } from "@/components/thread/ThreadTitleMentions";
import { isBackgroundAgentTaskType } from "@omnyo/domain";
import type { TimelineWorkflowWorkRow } from "@omnyo/server-contract";
import { useResizeObserver } from "usehooks-ts";
import { AnimatedDisclosureBody } from "@/components/promptbox/banner/AnimatedBody";
import {
  PROMPT_STACK_CARD_HEADER_BUTTON_CLASS,
  PROMPT_STACK_CARD_ROW_HEIGHT,
  PromptStackCard,
} from "@/components/promptbox/banner/PromptStackCard";
import { LiveDurationText } from "@/components/thread/timeline/LiveDurationText";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  activityIconClass,
  activityMetaClass,
  activityRowClass,
  activityTextClass,
} from "@omnyo/shared-ui/activity-row-styles";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { getStaggerItemProps } from "@omnyo/shared-ui/motion";
import {
  PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
  useDisclosureFocusHandoff,
} from "@omnyo/shared-ui/prompt-stack-disclosure";
import {
  PromptStackTrailing,
  useOwnerRevealedIds,
} from "@/components/promptbox/banner/prompt-stack-header";
import { useRegisterComposerStripItem } from "@/components/promptbox/chrome/composer-chrome-registry";
import { ComposerStripButton } from "@/components/promptbox/chrome/ComposerStripRow";

const BODY_ID = "thread-background-commands-card-body";

const TOGGLE_ID = "thread-background-commands-card-toggle";

const COMPACT_PROMPT_SHELL_MAX_WIDTH_REM = 34;

const DEFAULT_ROOT_FONT_SIZE_PX = 16;

function isCompactPromptShellWidth(width: number): boolean {
  const parsedRootFontSize =
    typeof window === "undefined"
      ? Number.NaN
      : Number.parseFloat(
          window.getComputedStyle(document.documentElement).fontSize,
        );

  const rootFontSize = Number.isFinite(parsedRootFontSize)
    ? parsedRootFontSize
    : DEFAULT_ROOT_FONT_SIZE_PX;

  return width <= COMPACT_PROMPT_SHELL_MAX_WIDTH_REM * rootFontSize;
}

interface BackgroundActivityDisplay {
  icon: "Terminal" | "UserRoundPlus";
  label: string;
}

function backgroundActivityDisplay(
  row: TimelineWorkflowWorkRow,
): BackgroundActivityDisplay {
  if (isBackgroundAgentTaskType(row.taskType)) {
    return { icon: "UserRoundPlus", label: "Background agent" };
  }

  return { icon: "Terminal", label: "Background command" };
}

function backgroundActivityModel(row: TimelineWorkflowWorkRow): string | null {
  return isBackgroundAgentTaskType(row.taskType) ? row.model : null;
}

function backgroundActivityAriaLabel(
  row: TimelineWorkflowWorkRow,
  label = backgroundActivityDisplay(row).label,
): string {
  const model = backgroundActivityModel(row);

  return model
    ? `${label}: ${row.description} · Model ${model}`
    : `${label}: ${row.description}`;
}

function childStatus(child: ComposerChildThread) {
  if (child.hasPendingInteraction) return "Needs input";

  if (child.paused) return child.paused;

  if (child.displayStatus === "waiting-for-host") return "Waiting for host";

  if (
    child.displayStatus === "starting" ||
    child.displayStatus === "provisioning"
  )
    return "Starting";

  return "Running";
}

function countLabel(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function summarizeBackgroundActivity(
  rows: readonly TimelineWorkflowWorkRow[],
  children: readonly ComposerChildThread[],
  hasForeground: boolean,
) {
  const agents = rows.filter((row) =>
    isBackgroundAgentTaskType(row.taskType),
  ).length;

  const commands = rows.length - agents;
  const first = rows[0];

  if (children.length === 0 && first) {
    const kind = commands === 0 ? "agent" : agents === 0 ? "command" : null;

    return {
      groupLabel: kind ? `Background ${kind}s` : "Background activity",
      label: kind
        ? `Running ${countLabel(rows.length, `background ${kind}`)}`
        : `Running ${rows.length} background activities`,
      icon: backgroundActivityDisplay(first).icon,
      state: "active",
    } as const;
  }

  const counts = {
    "Needs input": 0,
    "Waiting for host": 0,
    Waiting: 0,
    Blocked: 0,
    Starting: 0,
    Running: 0,
  };

  for (const child of children) counts[childStatus(child)]++;
  const pending = counts["Needs input"];
  const waiting = counts["Waiting for host"];
  const parts: string[] = [];

  if (pending)
    parts.push(
      `${countLabel(pending, "child thread")} ${pending === 1 ? "needs" : "need"} input`,
    );

  if (counts.Blocked)
    parts.push(countLabel(counts.Blocked, "agent") + " blocked");

  if (counts.Waiting)
    parts.push(countLabel(counts.Waiting, "agent") + " waiting");

  if (counts.Running)
    parts.push(
      `${hasForeground ? "" : "Running "}${countLabel(counts.Running, "child thread")}`,
    );

  if (counts.Starting)
    parts.push(`Starting ${countLabel(counts.Starting, "child thread")}`);

  if (waiting)
    parts.push(`${countLabel(waiting, "child thread")} waiting for host`);

  if (commands) parts.push(countLabel(commands, "command"));

  if (agents) parts.push(countLabel(agents, "agent"));

  return {
    groupLabel: "Background activity",
    label: parts.join(" · "),
    icon: pending ? "CircleQuestion" : "UserRound",
    state:
      pending ||
      counts.Blocked ||
      (waiting + counts.Waiting === children.length && !rows.length)
        ? "pending"
        : "active",
  } as const;
}

function ChildThreadLink({ child }: { child: ComposerChildThread }) {
  const status = childStatus(child);

  const progress = child.progress;

  return (
    <NavLink
      to={child.href}
      className="flex min-h-6 min-w-0 items-center gap-2 px-3 py-0.5 text-xs text-foreground underline-offset-2 hover:underline"
    >
      <Icon
        name={child.hasPendingInteraction ? "CircleQuestion" : "UserRound"}
        className="size-3.5 shrink-0 text-subtle-foreground"
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1">
        <ThreadTitle title={child.title} tooltip className="block truncate" />
        {progress && (
          <span
            className="block truncate text-muted-foreground"
            title={progress}
          >
            {progress}
          </span>
        )}
      </span>
      {status === "Running" ? null : (
        <span className="shrink-0 text-muted-foreground">{status}</span>
      )}
    </NavLink>
  );
}

function BackgroundActivitySummary({
  row,
  showDuration,
}: {
  row: TimelineWorkflowWorkRow;
  showDuration: boolean;
}) {
  const display = backgroundActivityDisplay(row);
  const model = backgroundActivityModel(row);

  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
      <span
        className={cn(
          "shrink-0 whitespace-nowrap",
          activityTextClass("active"),
        )}
      >
        {display.label}
      </span>
      <span
        className="min-w-0 truncate text-muted-foreground"
        title={row.description}
      >
        {row.description}
      </span>
      {model ? (
        <span
          className={cn(
            "shrink-0 whitespace-nowrap font-mono text-2xs",
            activityMetaClass("active"),
          )}
          title={`Model: ${model}`}
        >
          {model}
        </span>
      ) : null}
      {showDuration ? (
        <span
          className={cn("shrink-0 tabular-nums", activityMetaClass("active"))}
        >
          <LiveDurationText startedAt={row.startedAt} />
        </span>
      ) : null}
    </span>
  );
}

interface ThreadBackgroundCommandsCardProps {
  commands: TimelineWorkflowWorkRow[];
  childThreads?: readonly ComposerChildThread[];
  foregroundActivity?: ComposerActivity | null;
  isExpanded: boolean;
  onToggle: () => void;
}

export function ThreadBackgroundCommandsCard(
  props: ThreadBackgroundCommandsCardProps,
) {
  if (!props.commands.length && !props.childThreads?.length) return null;

  return <BackgroundCommandsCard {...props} />;
}

function BackgroundCommandsCard({
  commands,
  childThreads = [],
  foregroundActivity = null,
  isExpanded,
  onToggle,
}: ThreadBackgroundCommandsCardProps) {
  const isCompactViewport = useIsCompactViewport();
  const showWorkingTime = useInterfaceOption("workingTime");
  const cardRef = useRef<HTMLElement>(null!);
  const [isCompactCard, setIsCompactCard] = useState<boolean | null>(null);
  const focus = useDisclosureFocusHandoff(isExpanded, onToggle);

  const revealedIds = useOwnerRevealedIds(
    isExpanded,
    commands.map((row) => row.id),
  );

  useResizeObserver({
    ref: cardRef,
    box: "border-box",
    onResize: ({ width }) => {
      if (width === undefined) return;
      const nextIsCompact = isCompactPromptShellWidth(width);
      setIsCompactCard((previous) =>
        previous === nextIsCompact ? previous : nextIsCompact,
      );
    },
  });

  const primary = commands[0];
  const useCompactSummary = isCompactCard ?? isCompactViewport;

  const summarize =
    !showWorkingTime ||
    !primary ||
    childThreads.length > 0 ||
    useCompactSummary;

  const canExpand = summarize || commands.length > 1;
  const expandedRows = summarize ? commands : commands.slice(1);

  const { groupLabel, label, icon, state } = summarizeBackgroundActivity(
    commands,
    childThreads,
    foregroundActivity !== null,
  );

  const onlyChild =
    childThreads.length === 1 && !commands.length && !foregroundActivity
      ? childThreads[0]
      : null;

  const resume = childThreads.some(
    (child) => child.resumes && childStatus(child) === "Running",
  ) ? (
    <span className="block px-3 text-xs text-muted-foreground">
      This chat will resume automatically.
    </span>
  ) : null;

  const drawerRows = (
    <div
      className={cn(
        "flex flex-col gap-0.5 pb-0.5 pt-1.5",
        childThreads.length > 0 &&
          "max-h-40 overflow-y-auto overscroll-contain",
      )}
    >
      {foregroundActivity ? (
        <div className="flex min-w-0 items-start gap-2 px-3 py-0.5 text-xs">
          <span className="min-w-0 flex-1 wrap-anywhere">
            {foregroundActivity.detail}
          </span>
          {showWorkingTime && foregroundActivity.startedAt !== null ? (
            <span className="shrink-0 tabular-nums text-subtle-foreground">
              <LiveDurationText startedAt={foregroundActivity.startedAt} />
            </span>
          ) : null}
        </div>
      ) : null}
      {childThreads.map((child) => (
        <ChildThreadLink key={child.id} child={child} />
      ))}
      {resume}
      {commands.map((row, index) => {
        const display = backgroundActivityDisplay(row);
        const model = backgroundActivityModel(row);

        const stagger = getStaggerItemProps(
          index,
          commands.length,
          revealedIds?.has(row.id) ?? false,
        );

        return (
          <div
            key={row.id}
            className={cn(
              "flex min-h-6 min-w-0 gap-2 px-3 py-0.5 text-xs",
              useCompactSummary ? "items-start" : "items-center",
              stagger.className,
            )}
            style={stagger.style}
          >
            <span className="flex h-[1lh] shrink-0 items-center">
              <Icon
                name={display.icon}
                className="size-3.5 text-subtle-foreground"
                aria-hidden="true"
              />
            </span>
            <span
              className={cn(
                "min-w-0 flex-1 text-foreground",
                useCompactSummary ? "line-clamp-2 break-words" : "truncate",
              )}
              title={row.description}
            >
              {row.description}
            </span>
            {model ? (
              <span
                className="shrink-0 whitespace-nowrap font-mono text-2xs text-subtle-foreground"
                title={`Model: ${model}`}
              >
                {model}
              </span>
            ) : null}
            {showWorkingTime ? (
              <span className="shrink-0 whitespace-nowrap tabular-nums text-subtle-foreground">
                <LiveDurationText startedAt={row.startedAt} />
              </span>
            ) : null}
          </div>
        );
      })}
    </div>
  );

  const registered = useRegisterComposerStripItem({
    id: "background-activity",
    category: "live",
    priority: 35,
    drawerGroup: "live",
    tone: state === "pending" ? "warning" : "active",
    badgeCount: commands.length + childThreads.length,
    version: `${showWorkingTime}:${childThreads.map((c) => [c.id, c.title, c.progress, c.resumes].join(":")).join("|")}:${state}:${label}:${commands.length}:${childThreads.length}:${foregroundActivity?.label ?? ""}`,
    renderStrip: ({ drawerOpen, toggleDrawer }) => (
      <ComposerStripButton
        drawerOpen={drawerOpen}
        onClick={() => toggleDrawer("live")}
      >
        <Icon
          name={icon}
          className={activityIconClass(state, "size-3.5 shrink-0")}
          aria-hidden="true"
        />
        <span className="min-w-0 truncate text-foreground" title={label}>
          {label}
          {onlyChild ? (
            <span className="font-normal text-muted-foreground">
              {" · "}
              <ThreadTitle title={onlyChild.title} inline tooltip />
              {onlyChild.progress ? " · " + onlyChild.progress : null}
            </span>
          ) : null}
        </span>
      </ComposerStripButton>
    ),
    renderDrawerSection: () => (
      <div className="space-y-1 text-xs">
        <div className="font-medium text-foreground">{groupLabel}</div>
        {drawerRows}
      </div>
    ),
  });

  if (registered) return null;

  return (
    <PromptStackCard
      rootRef={cardRef}
      ariaLabel={groupLabel}
      className="composer-background-activity overflow-hidden"
      style={{ minHeight: PROMPT_STACK_CARD_ROW_HEIGHT }}
    >
      {canExpand ? (
        <button
          type="button"
          id={TOGGLE_ID}
          aria-expanded={isExpanded}
          aria-controls={BODY_ID}
          aria-label={
            summarize
              ? undefined
              : backgroundActivityAriaLabel(primary, groupLabel)
          }
          ref={focus.triggerRef}
          onClick={focus.onTriggerClick}
          className={activityRowClass(
            state,
            cn(
              PROMPT_STACK_CARD_HEADER_BUTTON_CLASS,
              PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
            ),
          )}
        >
          <Icon
            name={icon}
            className={activityIconClass(state, "size-3.5 shrink-0")}
            aria-hidden="true"
          />
          {summarize ? (
            <>
              {foregroundActivity ? (
                <span
                  className="min-w-0 flex-1 truncate text-left font-medium"
                  title={foregroundActivity.detail}
                >
                  {foregroundActivity.label}
                </span>
              ) : null}
              <span
                className={cn(
                  "min-w-0 truncate text-left",
                  foregroundActivity
                    ? "max-w-[60%] shrink-0 text-muted-foreground"
                    : "flex-1 font-medium",
                )}
                title={label}
              >
                {label}
                {onlyChild && isExpanded ? (
                  <span className="font-normal text-muted-foreground">
                    {" · "}
                    <ThreadTitle title={onlyChild.title} inline tooltip />
                  </span>
                ) : null}
              </span>
              <PromptStackTrailing isExpanded={isExpanded} />
            </>
          ) : (
            <>
              <BackgroundActivitySummary row={primary} showDuration={false} />
              <PromptStackTrailing
                isExpanded={isExpanded}
                moreCount={expandedRows.length}
              />
            </>
          )}
        </button>
      ) : (
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <div
              className={activityRowClass(
                "active",
                "flex min-h-8 w-full min-w-0 cursor-default items-center gap-1.5 rounded-none px-3.5 py-1.5 text-xs text-foreground",
              )}
              aria-label={backgroundActivityAriaLabel(primary)}
            >
              <Icon
                name={icon}
                className={activityIconClass("active", "size-3.5 shrink-0")}
                aria-hidden="true"
              />
              <BackgroundActivitySummary row={primary} showDuration />
            </div>
          </ContextMenuTrigger>
          <ContextMenuContent
            size="compact"
            aria-label={truncateMenuLabel(
              backgroundActivityDisplay(primary).label,
            )}
          >
            <ContextMenuItem
              onSelect={() => {
                void copyToClipboardWithToast(primary.description, {
                  successMessage: "Copied description",
                });
              }}
            >
              <Icon name="Copy" aria-hidden="true" />
              Copy description
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      )}
      {!isExpanded && onlyChild && (
        <>
          <ChildThreadLink child={onlyChild} />
          {resume}
        </>
      )}
      {canExpand ? (
        <AnimatedDisclosureBody
          id={BODY_ID}
          labelledBy={TOGGLE_ID}
          isExpanded={isExpanded}
          collapsedBorder="none"
          collapseLabel={`Collapse ${groupLabel.toLowerCase()}`}
          collapseRef={focus.collapseRef}
          onCollapse={focus.onCollapseClick}
        >
          <div
            className={cn(
              "flex flex-col gap-0.5 pb-0.5 pt-1.5",
              childThreads.length > 0 &&
                "max-h-40 overflow-y-auto overscroll-contain",
            )}
          >
            {foregroundActivity ? (
              <div className="flex min-w-0 items-start gap-2 px-3 py-0.5 text-xs">
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {foregroundActivity.detail}
                </span>
                {isExpanded &&
                showWorkingTime &&
                foregroundActivity.startedAt !== null ? (
                  <span className="shrink-0 tabular-nums text-subtle-foreground">
                    <LiveDurationText
                      startedAt={foregroundActivity.startedAt}
                    />
                  </span>
                ) : null}
              </div>
            ) : null}
            {childThreads.map((child) => (
              <ChildThreadLink key={child.id} child={child} />
            ))}
            {resume}
            {expandedRows.map((row, index) => {
              const display = backgroundActivityDisplay(row);
              const model = backgroundActivityModel(row);

              const stagger = getStaggerItemProps(
                index,
                expandedRows.length,
                revealedIds?.has(row.id) ?? false,
              );

              return (
                <ContextMenu key={row.id}>
                  <ContextMenuTrigger
                    asChild
                    shouldOpen={(event) =>
                      isContainerContextMenuTarget(event.target, "button, a")
                    }
                  >
                    <div
                      className={cn(
                        "flex min-h-6 min-w-0 gap-2 px-3 py-0.5 text-xs",
                        useCompactSummary ? "items-start" : "items-center",
                        stagger.className,
                      )}
                      style={stagger.style}
                    >
                      <span className="flex h-[1lh] shrink-0 items-center">
                        <Icon
                          name={display.icon}
                          className="size-3.5 text-subtle-foreground"
                          aria-hidden="true"
                        />
                      </span>
                      <span
                        className={cn(
                          "min-w-0 flex-1 text-foreground",
                          useCompactSummary
                            ? "line-clamp-2 break-words"
                            : "truncate",
                        )}
                        title={row.description}
                      >
                        {row.description}
                      </span>
                      {model ? (
                        <span
                          className="shrink-0 whitespace-nowrap font-mono text-2xs text-subtle-foreground"
                          title={`Model: ${model}`}
                        >
                          {model}
                        </span>
                      ) : null}
                      <span className="shrink-0 whitespace-nowrap tabular-nums text-subtle-foreground">
                        {isExpanded && showWorkingTime ? (
                          <LiveDurationText startedAt={row.startedAt} />
                        ) : null}
                      </span>
                    </div>
                  </ContextMenuTrigger>
                  <ContextMenuContent
                    size="compact"
                    aria-label={truncateMenuLabel(display.label)}
                  >
                    <ContextMenuItem
                      onSelect={() => {
                        void copyToClipboardWithToast(row.description, {
                          successMessage: "Copied description",
                        });
                      }}
                    >
                      <Icon name="Copy" aria-hidden="true" />
                      Copy description
                    </ContextMenuItem>
                    {model ? (
                      <ContextMenuItem
                        onSelect={() => {
                          void copyToClipboardWithToast(model, {
                            successMessage: "Copied model",
                          });
                        }}
                      >
                        <Icon name="Copy" aria-hidden="true" />
                        Copy model
                      </ContextMenuItem>
                    ) : null}
                  </ContextMenuContent>
                </ContextMenu>
              );
            })}
          </div>
        </AnimatedDisclosureBody>
      ) : null}
    </PromptStackCard>
  );
}
