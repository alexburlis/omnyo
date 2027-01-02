import { ThreadQuestionFormHost } from "../user-questions/ThreadQuestionFormHost";
import { useStickyFooterAvailableHeight } from "../user-questions/useStickyFooterAvailableHeight";
import {
  Activity,
  Fragment,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { RouteAnchor } from "@/components/ui/app-route-anchor";
import { modifierSubmitShortcutLabel } from "@/components/promptbox/modifier-submit-shortcut";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
  getDisclosureDurationMs,
  getDisclosureRevealClass,
} from "@omnyo/shared-ui/motion";
import { ExpandableLine } from "@/components/ui/expandable-line.js";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ResponsiveDrawerShell } from "@omnyo/shared-ui/responsive-overlay";
import { useMobilePendingInteraction } from "./MobilePendingInteraction";

export interface PendingInteractionSourceThread {
  href: string;
  title: string;
}

interface PendingInteractionShellProps {
  threadId?: string;
  label: string;
  minimizeLabel?: string;
  title?: string;
  expandedByDefault: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  errorMessage?: string | null;
  headerActions?: ReactNode;
  questionForm?: boolean;
  headerBadge?: ReactNode;
  headerProgressRef?: Ref<HTMLDivElement>;
  footer?: ReactNode;
  children?: (isExpanded: boolean, minimize: () => void) => ReactNode;
  sourceThread?: PendingInteractionSourceThread;
  testId: string;
  interactionKey?: string;
  /** The merged waiting status, at the end of the inline header and in the drawer header. */
  status?: ReactNode;
  /** Shows an Expand button before the chevron, for asks that can open in the Decision view. */
  onExpand?: () => void;
}

export function PendingInteractionShell({
  threadId,
  label,
  minimizeLabel,
  title,
  expandedByDefault,
  onExpandedChange,
  errorMessage,
  headerActions,
  questionForm = false,
  headerBadge,
  headerProgressRef,
  footer,
  children,
  sourceThread,
  testId,
  interactionKey,
  status,
  onExpand,
}: PendingInteractionShellProps) {
  const [inlineExpanded, setInlineExpanded] = useState(expandedByDefault);
  const isCompactViewport = useIsCompactViewport();

  const mobile = useMobilePendingInteraction({
    enabled: isCompactViewport,
    expandedByDefault,
    interactionKey,
  });

  const isExpanded = isCompactViewport ? mobile.isOpen : inlineExpanded;

  const setIsExpanded = (expanded: boolean) => {
    if (isCompactViewport) mobile.setOpen(expanded);
    else setInlineExpanded(expanded);
    onExpandedChange?.(expanded);
  };

  const [previousExpandedByDefault, setPreviousExpandedByDefault] =
    useState(expandedByDefault);

  if (expandedByDefault !== previousExpandedByDefault) {
    setPreviousExpandedByDefault(expandedByDefault);

    if (expandedByDefault) setInlineExpanded(true);
  }

  const [previousExpanded, setPreviousExpanded] = useState(isExpanded);
  const [closing, setClosing] = useState(false);

  if (isExpanded !== previousExpanded) {
    setPreviousExpanded(isExpanded);
    setClosing(!isExpanded);
  }

  useEffect(() => {
    if (!closing) return;

    const timer = window.setTimeout(
      () => setClosing(false),
      getDisclosureDurationMs(false),
    );

    return () => window.clearTimeout(timer);
  }, [closing]);

  const rootRef = useRef<HTMLElement>(null);

  const liveAvailableHeight = useStickyFooterAvailableHeight(
    rootRef,
    isExpanded && !isCompactViewport,
  );

  const [heldAvailableHeight, setHeldAvailableHeight] = useState<number | null>(
    null,
  );

  if (
    liveAvailableHeight !== null &&
    liveAvailableHeight !== heldAvailableHeight
  ) {
    setHeldAvailableHeight(liveAvailableHeight);
  }

  const availableHeight = isExpanded
    ? liveAvailableHeight
    : closing
      ? heldAvailableHeight
      : null;

  const toggleRef = useRef<HTMLButtonElement>(null);
  const contentId = useId();
  const errorId = useId();

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && isExpanded && !event.defaultPrevented) {
      event.preventDefault();
      event.stopPropagation();
      setIsExpanded(false);
      toggleRef.current?.focus();
    }
  };

  const handleToggle = () => setIsExpanded(!isExpanded);

  const minimize = () => {
    setIsExpanded(false);
    toggleRef.current?.focus();
  };

  const progress = headerProgressRef ? (
    <div ref={headerProgressRef} className="ml-auto shrink-0" />
  ) : null;

  const headerIconButtonClass = cn(
    "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground pointer-coarse:size-9 hover:bg-state-hover hover:text-foreground",
    FOCUS_RING_CLASS,
    CONTROL_PRESS_TRANSITION,
    CONTROL_PRESS_FEEDBACK,
  );

  const toggle = (
    <button
      ref={toggleRef}
      type="button"
      aria-controls={contentId}
      aria-expanded={isExpanded}
      aria-label={
        isExpanded ? (minimizeLabel ?? "Hide details") : "Show details"
      }
      onClick={handleToggle}
      className={cn(
        headerIconButtonClass,
        isExpanded && minimizeLabel && "w-auto gap-1 px-2",
      )}
    >
      {isExpanded && minimizeLabel}
      <Icon
        name="ChevronDown"
        className={cn(
          "size-3.5",
          DISCLOSURE_CHEVRON_TRANSITION,
          isExpanded ? "rotate-180" : undefined,
        )}
      />
    </button>
  );

  const errorNode = errorMessage ? (
    <div
      id={errorId}
      role="alert"
      className="mx-3 mb-2.5 rounded-md border border-surface-destructive-border bg-surface-destructive px-2 py-1 text-xs text-destructive-text"
    >
      {errorMessage}
    </div>
  ) : null;

  const sourceThreadLink = sourceThread ? (
    <RouteAnchor
      href={sourceThread.href}
      title={sourceThread.title}
      className={cn(
        "min-w-0 shrink-[3] truncate text-xs text-subtle-foreground no-underline hover:underline",
        isCompactViewport ? "max-w-full" : "max-w-[40%]",
      )}
    >
      From {sourceThread.title}
    </RouteAnchor>
  ) : null;

  const statusNode = status ? (
    <span className="min-w-0 shrink truncate text-xs font-normal text-subtle-foreground">
      {status}
    </span>
  ) : null;

  const content = (
    <Activity
      mode={
        isExpanded || (closing && !isCompactViewport) ? "visible" : "hidden"
      }
    >
      <ThreadQuestionFormHost
        threadId={threadId}
        active={isExpanded}
        submitHint={
          questionForm && !isCompactViewport
            ? modifierSubmitShortcutLabel()
            : undefined
        }
      >
        <div
          {...(isCompactViewport ? { id: contentId, hidden: !isExpanded } : {})}
          className={cn(
            "min-h-0 touch-pan-y overflow-y-auto overscroll-contain",
            isCompactViewport
              ? "flex-1 px-3 pb-0 pt-2 [&_[data-question-form-actions]]:sticky [&_[data-question-form-actions]]:bottom-0 [&_[data-question-form-actions]]:z-10 [&_[data-question-form-actions]]:border-t [&_[data-question-form-actions]]:border-border-hairline [&_[data-question-form-actions]]:bg-background [&_[data-question-form-actions]]:py-2"
              : "max-h-[min(32rem,50dvh)] px-3 pb-2.5 pt-0.5",
          )}
        >
          {title && isCompactViewport && !questionForm ? (
            <h3 className="min-w-0 text-sm font-medium text-foreground">
              <ExpandableLine
                fullText={title}
                collapsedClassName="line-clamp-2"
              >
                {title}
              </ExpandableLine>
            </h3>
          ) : null}
          {children ? (
            <div className={title && !questionForm ? "mt-2" : undefined}>
              {children(isExpanded, minimize)}
            </div>
          ) : null}
          {footer && !isCompactViewport ? (
            <div className="mt-2 flex flex-wrap items-center justify-end gap-2">
              {footer}
            </div>
          ) : null}
        </div>
      </ThreadQuestionFormHost>
    </Activity>
  );

  if (isCompactViewport) {
    return (
      <>
        <section
          hidden={mobile.hideTrigger}
          ref={rootRef}
          aria-label={label}
          data-testid={testId}
          data-web-interface-refresh-blocked=""
          data-expanded={isExpanded ? "" : undefined}
          className="@container min-w-0 max-w-full rounded-2xl border border-border bg-surface-raised-solid text-xs text-muted-foreground"
        >
          <div className="flex min-h-8 min-w-0 items-center gap-1 pr-1 pointer-coarse:min-h-9">
            <button
              ref={toggleRef}
              type="button"
              aria-controls={contentId}
              aria-expanded={isExpanded}
              aria-label={label}
              aria-describedby={
                errorMessage && !isExpanded ? errorId : undefined
              }
              onClick={handleToggle}
              className="flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-2xl pl-3 pr-2 text-left pointer-coarse:min-h-9 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <StatusDot tone={errorMessage ? "error" : "warning"} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
                {label}
              </span>
              {statusNode}
              <Icon name="ChevronUp" className="size-4 shrink-0" />
            </button>
            {headerActions}
          </div>
          {!isExpanded ? errorNode : null}
        </section>
        <ResponsiveDrawerShell
          open={isExpanded}
          onOpenChange={mobile.setOpen}
          onAfterCloseAutoFocus={() => toggleRef.current?.focus()}
          srLabel={label}
          contentClassName="@container mt-0 h-[calc(100dvh-var(--omnyo-drawer-keyboard-inset,0px))] max-h-[calc(100dvh-var(--omnyo-drawer-keyboard-inset,0px))] overflow-hidden rounded-none pt-[var(--omnyo-safe-area-top,env(safe-area-inset-top))]"
        >
          <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-b border-border-hairline px-3 pb-2">
            <span className="flex min-w-0 flex-1 items-center gap-2 text-sm font-semibold text-foreground">
              <StatusDot tone={errorMessage ? "error" : "warning"} />
              <span
                className={
                  headerBadge ? "min-w-0 truncate" : "min-w-0 break-words"
                }
              >
                {label}
              </span>
              {headerBadge}
              {statusNode}
            </span>
            {progress}
            {headerActions}
            <button
              type="button"
              onClick={() => mobile.setOpen(false)}
              className={cn(
                "flex min-h-10 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                CONTROL_PRESS_TRANSITION,
                CONTROL_PRESS_FEEDBACK,
              )}
            >
              <Icon name="ChevronDown" className="size-4" />
              <span className={headerBadge ? "sr-only" : undefined}>
                Minimize
              </span>
            </button>
            {sourceThread ? (
              <div className="w-full">{sourceThreadLink}</div>
            ) : null}
          </div>
          {content}
          {footer ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border-hairline px-3 py-2">
              {footer}
            </div>
          ) : null}
          {errorNode}
        </ResponsiveDrawerShell>
      </>
    );
  }

  return (
    <section
      ref={rootRef}
      aria-label={label}
      data-testid={testId}
      data-web-interface-refresh-blocked=""
      data-expanded={isExpanded ? "" : undefined}
      onKeyDown={handleKeyDown}
      style={
        availableHeight === null
          ? undefined
          : { maxHeight: Math.max(160, availableHeight) }
      }
      className="@container relative mb-2 flex min-h-0 min-w-0 max-w-full flex-col overflow-hidden rounded-2xl border border-border-hairline bg-surface-raised-solid text-xs text-muted-foreground shadow-card"
    >
      <div className="flex min-h-8 shrink-0 items-center gap-2 py-0.5 pl-3 pr-1">
        <StatusDot tone={errorMessage ? "error" : "warning"} />
        <button
          type="button"
          aria-controls={contentId}
          aria-expanded={isExpanded}
          aria-label={label}
          aria-describedby={errorMessage ? errorId : undefined}
          onClick={handleToggle}
          className={cn(
            "flex min-h-6 min-w-0 items-center rounded-md text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
            !headerBadge && "flex-1",
            questionForm && isExpanded && "hidden",
          )}
        >
          <span className="min-w-0 flex-1 text-sm font-medium leading-5 text-foreground">
            {title ? (
              <span data-pending-interaction-summary="">
                <span
                  className="line-clamp-2 @max-[22rem]:line-clamp-1"
                  title={title}
                >
                  {title}
                </span>
              </span>
            ) : (
              <BreakableLabel label={label} />
            )}
          </span>
        </button>
        {questionForm && isExpanded ? (
          <span aria-hidden="true" className="flex-1" />
        ) : null}
        {headerBadge}
        {headerBadge && !headerProgressRef && !(questionForm && isExpanded) ? (
          <span aria-hidden="true" className="min-w-0 flex-1" />
        ) : null}
        {isExpanded ? sourceThreadLink : null}
        {progress}
        {headerActions}
        {status ? (
          <span className="flex min-w-0 shrink overflow-hidden text-xs font-normal text-subtle-foreground @max-[26rem]:hidden">
            {status}
          </span>
        ) : null}
        {onExpand ? (
          <button
            type="button"
            aria-label="Expand"
            onClick={onExpand}
            className={headerIconButtonClass}
          >
            <Icon name="Maximize2" className="size-3.5" />
          </button>
        ) : null}
        {toggle}
      </div>
      <div
        id={contentId}
        aria-hidden={!isExpanded}
        inert={!isExpanded}
        className={cn("min-h-0", getDisclosureRevealClass(isExpanded))}
      >
        <div className="flex min-h-0 flex-col overflow-hidden">{content}</div>
      </div>
      {errorNode}
    </section>
  );
}

function BreakableLabel({ label }: { label: string }) {
  return label.split(/([/\\])/).map((part, index) => (
    <Fragment key={index}>
      {part}
      {part === "/" || part === "\\" ? <wbr /> : null}
    </Fragment>
  ));
}
