import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type AnimationEvent,
  type ReactNode,
} from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_PRESS_FEEDBACK,
  CONTROL_PRESS_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
  MOTION_DURATION_MS,
  TRANSITION_FALLBACK_SLACK_MS,
} from "@omnyo/shared-ui/motion";
import {
  observedBorderBoxBlockSize,
  observeSharedResize,
} from "@/lib/shared-resize-observer";
import { COMPOSER_BANNER_GRID_CLASS } from "./ComposerBannerStack";

function useComposerContentRef(onContentChange: (hasContent: boolean) => void) {
  const contentRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const content = contentRef.current;

    if (content === null || typeof ResizeObserver === "undefined") return;
    let reported: boolean | null = null;

    const report = (hasContent: boolean) => {
      if (hasContent === reported) return;
      reported = hasContent;
      onContentChange(hasContent);
    };

    report(content.getBoundingClientRect().height > 0);

    const unobserve = observeSharedResize(content, {
      read: (entry) =>
        entry !== undefined && (observedBorderBoxBlockSize(entry) ?? 0) > 0,
      write: report,
    });

    return () => {
      unobserve();
      onContentChange(false);
    };
  }, [onContentChange]);

  return contentRef;
}

export function ComposerStatusLine({
  companion,
  summary,
  toggle,
}: {
  companion: ReactNode;
  summary: ReactNode;
  toggle: ReactNode;
}) {
  const [hasCompanion, setHasCompanion] = useState(false);
  const companionRef = useComposerContentRef(setHasCompanion);

  return (
    <div
      data-composer-status-line=""
      className={
        hasCompanion || summary || toggle
          ? "flex min-w-0 items-center gap-1"
          : "contents"
      }
    >
      <div
        ref={companionRef}
        data-composer-companion=""
        className={
          hasCompanion
            ? "min-w-0 flex-1"
            : "invisible absolute inset-x-0 bottom-full"
        }
      >
        {companion}
      </div>
      {hasCompanion ? null : summary}
      {toggle}
    </div>
  );
}

export function ComposerStatusTray({
  id,
  open,
  resetKey,
  onContentChange,
  children,
}: {
  id: string;
  open: boolean;
  resetKey: string | number;
  onContentChange: (hasContent: boolean) => void;
  children: ReactNode;
}) {
  const contentRef = useComposerContentRef(onContentChange);
  const [wasOpen, setWasOpen] = useState(open);
  const [seenResetKey, setSeenResetKey] = useState(resetKey);

  const [transition, setTransition] = useState<"opening" | "closing" | null>(
    null,
  );

  if (resetKey !== seenResetKey) {
    setSeenResetKey(resetKey);
    setWasOpen(open);
    setTransition(null);
  } else if (open !== wasOpen) {
    setWasOpen(open);
    setTransition(open ? "opening" : "closing");
  }

  const closing = transition === "closing";
  const shown = open || closing;

  useEffect(() => {
    if (transition !== "closing") return;

    const timeout = window.setTimeout(
      () => setTransition(null),
      MOTION_DURATION_MS.fast + TRANSITION_FALLBACK_SLACK_MS,
    );

    return () => window.clearTimeout(timeout);
  }, [transition]);

  const handleAnimationEnd = (event: AnimationEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    setTransition(null);
  };

  return (
    <div
      id={id}
      data-composer-status-tray=""
      data-open={open ? "" : undefined}
      data-shown={shown ? "" : undefined}
      inert={open ? undefined : true}
      onAnimationEnd={handleAnimationEnd}
      className={cn(
        shown
          ? "relative"
          : "pointer-events-none invisible absolute inset-x-0 bottom-full h-0 overflow-hidden",
        transition === "opening" &&
          "animate-in fade-in-0 slide-in-from-bottom-2 ease-sheet",
        closing &&
          "pointer-events-none animate-out fade-out-0 fill-mode-forwards",
      )}
    >
      <div
        ref={contentRef}
        data-composer-status-content=""
        className={cn(
          "grid",
          COMPOSER_BANNER_GRID_CLASS,
          shown &&
            "max-h-[min(24rem,calc(var(--omnyo-shell-height,100dvh)*0.45))] overflow-x-hidden overflow-y-auto overscroll-contain",
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function ComposerStatusTrayToggle({
  controlsId,
  open,
  queuedMessageCount,
  onToggle,
}: {
  controlsId: string;
  open: boolean;
  queuedMessageCount: number;
  onToggle: () => void;
}) {
  const action = open ? "Hide chat status" : "Show chat status";

  return (
    <div data-composer-status-tray-handle="" className="flex min-w-0">
      <button
        type="button"
        data-composer-status-tray-toggle=""
        aria-label={
          queuedMessageCount === 0
            ? action
            : `${action}, ${queuedMessageCount} queued ${queuedMessageCount === 1 ? "message" : "messages"}`
        }
        aria-expanded={open}
        aria-controls={controlsId}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onToggle}
        className={cn(
          "flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground aria-expanded:bg-state-active aria-expanded:text-foreground",
          CONTROL_PRESS_TRANSITION,
          CONTROL_PRESS_FEEDBACK,
        )}
      >
        <span className="min-w-0 flex-1 truncate text-left">
          <Icon name="ListView" className="size-3.5" aria-hidden />
        </span>
        {queuedMessageCount === 0 ? null : (
          <span className="shrink-0">
            <span
              data-composer-status-tray-queued-count=""
              className="font-medium tabular-nums text-foreground"
            >
              {queuedMessageCount}
            </span>{" "}
            queued
          </span>
        )}
        <Icon
          name="ChevronUp"
          className={cn(
            "size-3.5 shrink-0",
            DISCLOSURE_CHEVRON_TRANSITION,
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>
    </div>
  );
}
