import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { useSetAtom } from "jotai";
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
} from "react";
import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "@omnyo/shared-ui/hover-reveal";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  observedBorderBoxBlockSize,
  observeSharedResize,
} from "@/lib/shared-resize-observer";
import { layoutAnimationInFlightCountAtom } from "./layoutAnimationAtoms.js";
import {
  CONTROL_HOVER_TRANSITION,
  getDisclosureDurationClass,
  getDisclosureDurationMs,
  getDisclosureRevealClass,
} from "@omnyo/shared-ui/motion";

interface PanelHeightSync {
  isToggleAnimating: boolean;
  heightPx: number;
}

const useBrowserLayoutEffect =
  typeof window === "undefined" ? useEffect : useLayoutEffect;

interface ChevronProps {
  className?: string;
}

export const COLLAPSIBLE_HEADER_COLLAPSED_TONE_CLASS = `text-muted-foreground ${CONTROL_HOVER_TRANSITION} hover:text-foreground focus-visible:text-foreground`;

const COLLAPSIBLE_HEADER_EXPANDED_TONE_CLASS = "text-foreground";

export const COLLAPSIBLE_HEADER_STATIC_TONE_CLASS = "text-muted-foreground";

export const COLLAPSIBLE_HEADER_BUTTON_BASE_CLASS =
  "inline-flex max-w-full items-center gap-1 overflow-hidden py-0.5 text-left text-sm";

const COLLAPSIBLE_HEADER_TEXT_CLASS = "min-w-0 truncate";

function Chevron({ className }: ChevronProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn("omnyo-icon-stroke", className)}
      aria-hidden="true"
      data-icon-root=""
    >
      <path d="M6 4l4 4-4 4" />
    </svg>
  );
}

export function getCollapsibleHeaderToneClass(isExpanded: boolean): string {
  return isExpanded
    ? COLLAPSIBLE_HEADER_EXPANDED_TONE_CLASS
    : COLLAPSIBLE_HEADER_COLLAPSED_TONE_CLASS;
}

interface CollapsibleHeaderProps {
  tooltip?: ReactNode;
  summaryContent: ReactNode;
  toneClassName: string;
  summaryClassName?: string;
  className?: string;
  forceChevronVisible?: boolean;
  isExpanded?: boolean;
  onToggle?: () => void;
  trailingContent?: ReactNode;
}

export function CollapsibleHeader({
  summaryContent,
  toneClassName,
  summaryClassName,
  className,
  forceChevronVisible = false,
  isExpanded = false,
  onToggle,
  trailingContent,
  tooltip,
}: CollapsibleHeaderProps) {
  const rootClassName = cn(
    COLLAPSIBLE_HEADER_BUTTON_BASE_CLASS,
    toneClassName,
    onToggle ? "group/toggle cursor-pointer" : null,
    className,
  );

  const summaryClass = summaryClassName ?? COLLAPSIBLE_HEADER_TEXT_CLASS;

  if (!onToggle) {
    return (
      <div className={rootClassName}>
        <span className={summaryClass}>{summaryContent}</span>
        {trailingContent}
      </div>
    );
  }

  const button = (
    <button
      type="button"
      aria-expanded={isExpanded}
      onClick={onToggle}
      className={rootClassName}
    >
      <span className={summaryClass}>{summaryContent}</span>
      <Chevron
        className={cn(
          "pointer-events-none size-3 shrink-0 origin-center text-subtle-foreground/60 [transition:opacity_var(--motion-duration-fast)_var(--motion-ease-standard),rotate_var(--motion-duration-base)_var(--motion-ease-smooth)] motion-reduce:[transition:opacity_var(--motion-duration-fast)_var(--motion-ease-standard)]",
          isExpanded
            ? "rotate-90"
            : forceChevronVisible
              ? "opacity-100"
              : cn(
                  "opacity-0 group-hover/toggle:opacity-100 group-focus-visible/toggle:opacity-100",
                  HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS,
                ),
        )}
      />
      {trailingContent}
    </button>
  );

  return tooltip === undefined ? (
    button
  ) : (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{tooltip}</TooltipContent>
    </Tooltip>
  );
}

export type ExpandablePanelIntentHandlers = Pick<
  HTMLAttributes<HTMLDivElement>,
  "onFocus" | "onPointerDown" | "onPointerEnter" | "onPointerLeave"
>;

interface ExpandablePanelProps {
  intentHandlers?: ExpandablePanelIntentHandlers;
  isExpanded: boolean;
  summaryContent: ReactNode;
  headerToneClass: string;
  onToggle?: () => void;
  collapsedContent?: ReactNode;
  forceHeaderChevronVisible?: boolean;
  summaryContentClassName?: string;
  children?: ReactNode;
  renderBody?: () => ReactNode;
  className?: string;
  headerClassName?: string;
  headerTrailingContent?: ReactNode;
  headerTooltip?: ReactNode;
  contentClassName?: string;
}

interface AnimatedExpandablePanelContentProps {
  collapsedContent: ReactNode;
  contentClassName?: string;
  isBodyExpanded: boolean;
  renderedBody: ReactNode;
}

function AnimatedExpandablePanelContent({
  collapsedContent,
  contentClassName,
  isBodyExpanded,
  renderedBody,
}: AnimatedExpandablePanelContentProps) {
  const regionRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const toggleAnimationDeadlineRef = useRef(0);
  const previousBodyExpandedRef = useRef(isBodyExpanded);
  useBrowserLayoutEffect(() => {
    if (previousBodyExpandedRef.current === isBodyExpanded) return;
    previousBodyExpandedRef.current = isBodyExpanded;

    if (typeof ResizeObserver === "undefined") return;
    toggleAnimationDeadlineRef.current =
      performance.now() + getDisclosureDurationMs(isBodyExpanded);
    const region = regionRef.current;
    const target = contentRef.current;

    if (region && target) {
      const height = target.offsetHeight;
      region.style.transitionDuration = "";
      region.style.height = `${height}px`;
    }
  }, [isBodyExpanded]);

  useBrowserLayoutEffect(() => {
    const region = regionRef.current;
    const target = contentRef.current;

    if (!region || !target) {
      return;
    }

    const readHeightSync = (
      entry: ResizeObserverEntry | undefined,
    ): PanelHeightSync => {
      const observedHeight =
        entry === undefined ? undefined : observedBorderBoxBlockSize(entry);

      return {
        isToggleAnimating:
          performance.now() < toggleAnimationDeadlineRef.current,
        heightPx: observedHeight ?? target.offsetHeight,
      };
    };

    const writeHeightSync = ({
      heightPx,
      isToggleAnimating,
    }: PanelHeightSync) => {
      region.style.transitionDuration = isToggleAnimating ? "" : "0s";
      region.style.height = `${heightPx}px`;
    };

    region.style.transitionDuration = "0s";

    if (typeof ResizeObserver === "undefined") {
      return;
    }

    return observeSharedResize(target, {
      read: readHeightSync,
      write: writeHeightSync,
    });
  }, []);

  return (
    <div
      ref={regionRef}
      className={cn(
        "relative transition-[height] ease-(--motion-ease-smooth) motion-reduce:transition-none",
        getDisclosureDurationClass(isBodyExpanded),
      )}
      style={{
        overflowX: "visible",
        overflowY: "clip",
      }}
    >
      <div ref={contentRef}>
        {isBodyExpanded ? (
          <div className={cn("px-2 pb-1 pt-0", contentClassName)}>
            {renderedBody}
          </div>
        ) : (
          collapsedContent
        )}
      </div>
    </div>
  );
}

export function ExpandablePanel({
  intentHandlers,
  isExpanded,
  summaryContent,
  headerToneClass,
  onToggle,
  collapsedContent,
  forceHeaderChevronVisible = false,
  summaryContentClassName,
  children,
  renderBody,
  className,
  headerClassName,
  headerTrailingContent,
  headerTooltip,
  contentClassName,
}: ExpandablePanelProps) {
  const hasCollapsedContent =
    collapsedContent !== undefined && collapsedContent !== null;

  const headerRootClassName = cn("px-2 py-1", headerClassName);
  const [isClosing, setIsClosing] = useState(false);
  const renderedBodyRef = useRef<ReactNode>(null);
  const deferredIsExpanded = useDeferredValue(isExpanded);

  const expandedBody = useMemo(() => {
    if (!deferredIsExpanded) {
      return null;
    }

    return renderBody ? renderBody() : children;
  }, [children, deferredIsExpanded, renderBody]);

  const isBodyExpanded = isExpanded && (deferredIsExpanded || isClosing);

  const setLayoutAnimationInFlightCount = useSetAtom(
    layoutAnimationInFlightCountAtom,
  );

  const isFirstAnimationEffectRef = useRef(true);
  useBrowserLayoutEffect(() => {
    if (isFirstAnimationEffectRef.current) {
      isFirstAnimationEffectRef.current = false;

      return;
    }

    setLayoutAnimationInFlightCount((c) => c + 1);
    let released = false;

    const release = () => {
      if (released) return;
      released = true;
      setLayoutAnimationInFlightCount((c) => Math.max(0, c - 1));
    };

    const timer = window.setTimeout(
      release,
      getDisclosureDurationMs(isBodyExpanded),
    );

    return () => {
      window.clearTimeout(timer);
      release();
    };
  }, [isBodyExpanded, setLayoutAnimationInFlightCount]);

  useBrowserLayoutEffect(() => {
    if (!deferredIsExpanded) {
      return;
    }

    renderedBodyRef.current = expandedBody;
  }, [deferredIsExpanded, expandedBody]);

  useBrowserLayoutEffect(() => {
    if (isExpanded) {
      return;
    }

    if (hasCollapsedContent) {
      renderedBodyRef.current = null;
      setIsClosing(false);

      return;
    }

    if (renderedBodyRef.current === null) {
      return;
    }

    setIsClosing(true);

    const timeout = setTimeout(() => {
      renderedBodyRef.current = null;
      setIsClosing(false);
    }, getDisclosureDurationMs(false));

    return () => clearTimeout(timeout);
  }, [hasCollapsedContent, isExpanded]);

  const renderedBody = deferredIsExpanded
    ? expandedBody
    : isClosing
      ? renderedBodyRef.current
      : null;

  return (
    <div
      className={cn("rounded-md text-muted-foreground", className)}
      {...intentHandlers}
    >
      {}
      <div className="group/timeline-row">
        <CollapsibleHeader
          isExpanded={isExpanded}
          forceChevronVisible={forceHeaderChevronVisible}
          onToggle={onToggle}
          toneClassName={headerToneClass}
          className={headerRootClassName}
          summaryClassName={
            summaryContentClassName ?? COLLAPSIBLE_HEADER_TEXT_CLASS
          }
          summaryContent={summaryContent}
          trailingContent={headerTrailingContent}
          tooltip={headerTooltip}
        />
      </div>
      {hasCollapsedContent ? (
        <AnimatedExpandablePanelContent
          collapsedContent={collapsedContent}
          contentClassName={contentClassName}
          isBodyExpanded={isBodyExpanded}
          renderedBody={isBodyExpanded ? renderedBody : null}
        />
      ) : (
        <div
          aria-hidden={!isBodyExpanded}
          className={getDisclosureRevealClass(isBodyExpanded)}
        >
          <div className="overflow-hidden">
            <div
              className={cn(
                "px-2 pb-1 pt-0 transition-[translate,opacity] ease-(--motion-ease-smooth) motion-reduce:translate-y-0",
                getDisclosureDurationClass(isBodyExpanded),
                isBodyExpanded
                  ? "translate-y-0 opacity-100"
                  : "-translate-y-1 opacity-0",
                contentClassName,
              )}
            >
              {renderedBody}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
