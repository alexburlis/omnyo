import { CONTEXT_CARD_TOGGLE_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import {
  machineRemovalDescriptions,
  machineRemovalLabels,
  type MachineRemovalStatus,
} from "@/lib/machine-removal-display";
import type { ReactNode, RefObject } from "react";
import { NavLink } from "react-router-dom";
import type { EnvironmentStatus } from "@omnyo/domain";
import {
  PromptStackCard,
  PROMPT_STACK_CARD_ROW_HEIGHT,
  PROMPT_STACK_INLAY_INSET_CLASS,
  PROMPT_STACK_INLAY_SEGMENT_CLASS,
} from "@/components/promptbox/banner/PromptStackCard";
import {
  useRegisterComposerError,
  useRegisterComposerStripItem,
} from "@/components/promptbox/chrome/composer-chrome-registry";
import { ComposerStripRow } from "@/components/promptbox/chrome/ComposerStripRow";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { AnimatedDisclosureBody } from "@/components/promptbox/banner/AnimatedBody";
import {
  PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
  useDisclosureFocusHandoff,
} from "@omnyo/shared-ui/prompt-stack-disclosure";
import { PromptStackTrailing } from "@/components/promptbox/banner/prompt-stack-header";
import {
  BannerActionSlot,
  PromptBannerActionButton,
} from "@/components/promptbox/banner/prompt-banner-actions";
import {
  ThreadTitle,
  useThreadTitleDisplayText,
} from "@/components/thread/ThreadTitleMentions";

export interface ThreadPromptParentThreadSection {
  parentThreadTitle: string;
  href: string;
  relationship: "parent" | "fork" | "handoff";
}

export interface ThreadPromptArchivedSection {
  archivedAt: number;
  onUnarchive?: () => void;
  unarchivePending?: boolean;
}

export interface ThreadPromptEnvironmentGoneSection {
  status: Extract<EnvironmentStatus, "destroyed"> | MachineRemovalStatus;
  onRestore?: () => void;
  restorePending?: boolean;
}

export type ThreadPromptContextBannerExpandedSection =
  | "parentThread"
  | "status";

interface ThreadPromptContextBannerProps {
  archivedSection: ThreadPromptArchivedSection | null;
  environmentGoneSection: ThreadPromptEnvironmentGoneSection | null;
  parentThreadSection: ThreadPromptParentThreadSection | null;
  expandedSection: ThreadPromptContextBannerExpandedSection | null;
  onToggleSection: (section: ThreadPromptContextBannerExpandedSection) => void;
}

const ARCHIVED_THREAD_STATUS_LABEL = "Thread is archived";

const ENVIRONMENT_GONE_STATUS_COPY: Record<
  ThreadPromptEnvironmentGoneSection["status"],
  { description: string; label: string }
> = {
  destroyed: {
    description:
      "Environment unavailable. You can still view this thread’s history.",
    label: "Environment unavailable",
  },
  removed: {
    label: machineRemovalLabels.removed,
    description: machineRemovalDescriptions.removed,
  },
  removing: {
    label: machineRemovalLabels.removing,
    description: machineRemovalDescriptions.removing,
  },
  "cleanup-failed": {
    label: machineRemovalLabels["cleanup-failed"],
    description: machineRemovalDescriptions["cleanup-failed"],
  },
};

const SECTION_IDS = {
  parentThread: {
    toggle: "thread-prompt-banner-parent-thread-toggle",
    body: "thread-prompt-banner-parent-thread-body",
  },
  status: {
    toggle: "thread-prompt-banner-status-toggle",
    body: "thread-prompt-banner-status-body",
  },
} as const;

const SEGMENT_SHRINK_CLASS = "min-w-0 overflow-hidden";

interface SectionToggleButtonProps {
  buttonRef: RefObject<HTMLButtonElement | null>;
  fillRow: boolean;
  id: string;
  controlsId: string;
  ariaLabel?: string;
  icon: ReactNode;
  label: ReactNode;
  isExpanded: boolean;
  onToggle: () => void;
}

function SectionToggleButton({
  buttonRef,
  fillRow,
  id,
  controlsId,
  ariaLabel,
  icon,
  label,
  isExpanded,
  onToggle,
}: SectionToggleButtonProps) {
  return (
    <button
      ref={buttonRef}
      type="button"
      id={id}
      aria-expanded={isExpanded}
      aria-controls={controlsId}
      aria-label={ariaLabel}
      onClick={onToggle}
      className={cn(
        CONTEXT_CARD_TOGGLE_CLASS,
        PROMPT_STACK_INLAY_SEGMENT_CLASS,
        SEGMENT_SHRINK_CLASS,
        label !== null && label !== undefined ? "gap-1.5" : "gap-0",
        fillRow && "flex-1 justify-start text-left",
        PROMPT_STACK_DISCLOSURE_TRIGGER_CLASS,
        isExpanded ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {icon}
      {label !== null && label !== undefined ? (
        <span className="min-w-0 truncate">{label}</span>
      ) : null}
      {fillRow ? <PromptStackTrailing isExpanded={isExpanded} /> : null}
    </button>
  );
}

const PARENT_SECTION_COPY: Record<
  ThreadPromptParentThreadSection["relationship"],
  { verb: string; bodyLead: string; ariaPrefix: string }
> = {
  parent: {
    verb: "Child of",
    bodyLead: "This thread is a child of ",
    ariaPrefix: "Parent thread",
  },
  fork: {
    verb: "Forked from",
    bodyLead: "This thread was forked from ",
    ariaPrefix: "Forked from",
  },
  handoff: {
    verb: "Continued from",
    bodyLead: "This thread continues ",
    ariaPrefix: "Continued from",
  },
};

const PARENT_SECTION_ICON: Record<
  ThreadPromptParentThreadSection["relationship"],
  IconName
> = {
  parent: "UserRound",
  fork: "Fork",
  handoff: "ArrowTurnForward",
};

function useParentSectionAriaLabel(
  section: ThreadPromptParentThreadSection,
): string {
  const parentThreadTitle = useThreadTitleDisplayText(
    section.parentThreadTitle,
  );

  return `${PARENT_SECTION_COPY[section.relationship].ariaPrefix} ${parentThreadTitle}`;
}

const PARENT_THREAD_TITLE_CLASS =
  "text-foreground underline underline-offset-2";

function ParentThreadInlineSegment({
  section,
}: {
  section: ThreadPromptParentThreadSection;
}) {
  const ariaLabel = useParentSectionAriaLabel(section);

  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1.5 text-xs",
        PROMPT_STACK_INLAY_SEGMENT_CLASS,
      )}
      title={ariaLabel}
    >
      <Icon
        name={PARENT_SECTION_ICON[section.relationship]}
        className="size-3.5 shrink-0"
        aria-hidden="true"
      />
      <span className="min-w-0 truncate">
        {PARENT_SECTION_COPY[section.relationship].verb}{" "}
        <NavLink to={section.href}>
          <ThreadTitle
            title={section.parentThreadTitle}
            className={PARENT_THREAD_TITLE_CLASS}
            inline
          />
        </NavLink>
      </span>
    </div>
  );
}

function ParentThreadSectionToggle({
  section,
  buttonRef,
  isExpanded,
  onToggle,
}: {
  section: ThreadPromptParentThreadSection;
  buttonRef: RefObject<HTMLButtonElement | null>;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const ariaLabel = useParentSectionAriaLabel(section);

  return (
    <SectionToggleButton
      buttonRef={buttonRef}
      fillRow={false}
      id={SECTION_IDS.parentThread.toggle}
      controlsId={SECTION_IDS.parentThread.body}
      ariaLabel={ariaLabel}
      icon={
        <Icon
          name={PARENT_SECTION_ICON[section.relationship]}
          className="size-3.5 shrink-0"
          aria-hidden="true"
        />
      }
      label={null}
      isExpanded={isExpanded}
      onToggle={onToggle}
    />
  );
}

function ParentThreadSectionBody({
  section,
  isExpanded,
  collapseRef,
  onCollapse,
}: {
  section: ThreadPromptParentThreadSection;
  isExpanded: boolean;
  collapseRef: RefObject<HTMLButtonElement | null>;
  onCollapse: () => void;
}) {
  return (
    <AnimatedDisclosureBody
      collapsedBorder="reserve"
      id={SECTION_IDS.parentThread.body}
      labelledBy={SECTION_IDS.parentThread.toggle}
      isExpanded={isExpanded}
      collapseLabel="Collapse parent thread"
      collapseRef={collapseRef}
      onCollapse={onCollapse}
    >
      <div className="px-3 pb-2 pt-1.5 text-xs leading-relaxed text-muted-foreground">
        {PARENT_SECTION_COPY[section.relationship].bodyLead}
        <NavLink to={section.href}>
          <ThreadTitle
            title={section.parentThreadTitle}
            className={PARENT_THREAD_TITLE_CLASS}
            inline
          />
        </NavLink>
        .
      </div>
    </AnimatedDisclosureBody>
  );
}

function PendingBannerActionButton({
  pending,
  label,
  pendingLabel,
  onClick,
}: {
  pending: boolean;
  label: string;
  pendingLabel: string;
  onClick: () => void;
}) {
  return (
    <PromptBannerActionButton onClick={onClick} disabled={pending}>
      {pending ? pendingLabel : label}
    </PromptBannerActionButton>
  );
}

interface ReadOnlyContextBannerProps {
  iconName: IconName;
  statusLabel: string;
  description: string | null;
  parentThreadSection: ThreadPromptParentThreadSection | null;
  statusAction: ReactNode;
  expandedSection: ThreadPromptContextBannerExpandedSection | null;
  onToggleSection: (section: ThreadPromptContextBannerExpandedSection) => void;
}

function ReadOnlyContextBanner({
  iconName,
  statusLabel,
  description,
  parentThreadSection,
  statusAction,
  expandedSection,
  onToggleSection,
}: ReadOnlyContextBannerProps) {
  const isParentThreadExpanded =
    expandedSection === "parentThread" && parentThreadSection !== null;

  const isStatusExpanded = expandedSection === "status" && description !== null;

  const parentFocus = useDisclosureFocusHandoff(isParentThreadExpanded, () =>
    onToggleSection("parentThread"),
  );

  const statusFocus = useDisclosureFocusHandoff(isStatusExpanded, () =>
    onToggleSection("status"),
  );

  const hasMultipleSegments = parentThreadSection !== null;

  const statusIcon = (
    <Icon name={iconName} className="size-3.5 shrink-0" aria-hidden="true" />
  );

  const showStatusAction = statusAction !== null && !hasMultipleSegments;

  return (
    <PromptStackCard
      ariaLabel="Thread history"
      className="overflow-hidden"
      style={{ minHeight: PROMPT_STACK_CARD_ROW_HEIGHT }}
    >
      <div
        className={cn(
          "flex items-center gap-0.5 text-xs text-muted-foreground",
          PROMPT_STACK_INLAY_INSET_CLASS,
        )}
      >
        {parentThreadSection ? (
          <ParentThreadSectionToggle
            section={parentThreadSection}
            buttonRef={parentFocus.triggerRef}
            isExpanded={isParentThreadExpanded}
            onToggle={parentFocus.onTriggerClick}
          />
        ) : null}
        {description === null ? (
          <div
            className={cn(
              "flex min-w-0 items-center gap-1.5 text-xs",
              PROMPT_STACK_INLAY_SEGMENT_CLASS,
            )}
            role="status"
            aria-label={statusLabel}
          >
            {statusIcon}
            <span className="min-w-0 truncate" aria-hidden="true">
              {statusLabel}
            </span>
          </div>
        ) : (
          <SectionToggleButton
            buttonRef={statusFocus.triggerRef}
            fillRow
            id={SECTION_IDS.status.toggle}
            controlsId={SECTION_IDS.status.body}
            icon={statusIcon}
            label={statusLabel}
            isExpanded={isStatusExpanded}
            onToggle={statusFocus.onTriggerClick}
          />
        )}
        {showStatusAction ? (
          <BannerActionSlot hideInTiny={false}>{statusAction}</BannerActionSlot>
        ) : null}
      </div>
      {description === null ? null : (
        <AnimatedDisclosureBody
          collapsedBorder="reserve"
          id={SECTION_IDS.status.body}
          labelledBy={SECTION_IDS.status.toggle}
          isExpanded={isStatusExpanded}
          collapseLabel={`Collapse ${statusLabel.toLowerCase()}`}
          collapseRef={statusFocus.collapseRef}
          onCollapse={statusFocus.onCollapseClick}
        >
          <p className="px-3 pb-2 pt-1.5 text-xs leading-relaxed text-muted-foreground">
            {description}
          </p>
        </AnimatedDisclosureBody>
      )}
      {parentThreadSection ? (
        <ParentThreadSectionBody
          section={parentThreadSection}
          isExpanded={isParentThreadExpanded}
          collapseRef={parentFocus.collapseRef}
          onCollapse={parentFocus.onCollapseClick}
        />
      ) : null}
    </PromptStackCard>
  );
}

export function ThreadPromptContextBanner({
  archivedSection,
  environmentGoneSection,
  parentThreadSection,
  expandedSection,
  onToggleSection,
}: ThreadPromptContextBannerProps) {
  const hasContextError = Boolean(archivedSection || environmentGoneSection);
  const environmentGone = environmentGoneSection !== null;

  const environmentGoneCopy = environmentGoneSection
    ? ENVIRONMENT_GONE_STATUS_COPY[environmentGoneSection.status]
    : null;

  const statusLabel =
    environmentGoneCopy?.label ?? ARCHIVED_THREAD_STATUS_LABEL;

  const description = environmentGoneCopy?.description ?? null;

  const statusAction = archivedSection?.onUnarchive ? (
    <PendingBannerActionButton
      pending={Boolean(archivedSection.unarchivePending)}
      label="Unarchive"
      pendingLabel="Unarchiving..."
      onClick={archivedSection.onUnarchive}
    />
  ) : environmentGoneSection?.onRestore ? (
    <PendingBannerActionButton
      pending={Boolean(environmentGoneSection.restorePending)}
      label="Restore workspace"
      pendingLabel="Restoring..."
      onClick={environmentGoneSection.onRestore}
    />
  ) : null;

  const errorRegistered = useRegisterComposerError(
    hasContextError
      ? {
          id: "thread-context-status",
          priority: 30,
          tone: environmentGone ? "error" : "warning",
          heading: statusLabel,
          version: `${environmentGoneSection?.status ?? "archived"}:${Boolean(archivedSection?.unarchivePending)}:${Boolean(environmentGoneSection?.restorePending)}:${parentThreadSection?.href ?? ""}`,
          renderPrimary: () => (
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Icon
                name={environmentGone ? "CircleX" : "Archive"}
                className={cn(
                  "size-3.5 shrink-0",
                  environmentGone && "text-destructive-text",
                )}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1">
                <span className="font-medium text-foreground">
                  {statusLabel}
                </span>
                {description ? ` · ${description}` : null}
              </span>
              {statusAction}
            </div>
          ),
          renderCompactRow: () => (
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Icon
                name={environmentGone ? "CircleX" : "Archive"}
                className={cn(
                  "size-3.5 shrink-0",
                  environmentGone && "text-destructive-text",
                )}
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                {statusLabel}
              </span>
              {statusAction}
            </div>
          ),
        }
      : null,
  );

  const stripRegistered = useRegisterComposerStripItem(
    parentThreadSection && !hasContextError
      ? {
          id: "thread-parent",
          category: "notice",
          priority: 58,
          drawerGroup: "notices",
          tone: "neutral",
          version: `${parentThreadSection.relationship}:${parentThreadSection.href}:${parentThreadSection.parentThreadTitle}`,
          renderStrip: () => (
            <ComposerStripRow className="text-muted-foreground">
              <Icon
                name={PARENT_SECTION_ICON[parentThreadSection.relationship]}
                className="size-3.5 shrink-0"
                aria-hidden="true"
              />
              <span className="min-w-0 truncate">
                {PARENT_SECTION_COPY[parentThreadSection.relationship].verb}{" "}
                <NavLink to={parentThreadSection.href}>
                  <ThreadTitle
                    title={parentThreadSection.parentThreadTitle}
                    className={PARENT_THREAD_TITLE_CLASS}
                    inline
                  />
                </NavLink>
              </span>
            </ComposerStripRow>
          ),
          renderDrawerSection: () => (
            <div className="text-xs leading-relaxed text-muted-foreground">
              {PARENT_SECTION_COPY[parentThreadSection.relationship].bodyLead}
              <NavLink to={parentThreadSection.href}>
                <ThreadTitle
                  title={parentThreadSection.parentThreadTitle}
                  className={PARENT_THREAD_TITLE_CLASS}
                  inline
                />
              </NavLink>
              .
            </div>
          ),
        }
      : null,
  );

  if (hasContextError) {
    if (errorRegistered) return null;

    return (
      <ReadOnlyContextBanner
        iconName={environmentGone ? "CircleX" : "Archive"}
        statusLabel={statusLabel}
        description={description}
        statusAction={statusAction}
        parentThreadSection={parentThreadSection}
        expandedSection={expandedSection}
        onToggleSection={onToggleSection}
      />
    );
  }

  if (!parentThreadSection || stripRegistered) return null;

  return (
    <PromptStackCard
      ariaLabel="Thread context before sending"
      className="overflow-hidden"
      style={{ minHeight: PROMPT_STACK_CARD_ROW_HEIGHT }}
    >
      <div
        className={cn(
          "flex items-center gap-0.5 text-xs text-muted-foreground",
          PROMPT_STACK_INLAY_INSET_CLASS,
        )}
      >
        <ParentThreadInlineSegment section={parentThreadSection} />
      </div>
    </PromptStackCard>
  );
}
