import { useEffect, useRef, useState, type ReactNode } from "react";
import { useBottomAnchoredScroll } from "@/components/ui/bottom-anchored-scroll-body.js";
import { scrollPageToTop } from "@/lib/page-scroll-to-top";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  INITIAL_COMPACT_SCROLL_TITLE_STATE,
  transitionCompactScrollTitle,
  type CompactScrollTitleState,
} from "./compact-scroll-title-machine";

const USER_SCROLL_MOMENTUM_MS = 600;

const USER_INTENT_EVENTS = [
  "touchstart",
  "touchmove",
  "wheel",
  "pointerdown",
  "keydown",
] as const;

function isNestedScrollTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    (target.closest("[data-detail-scroll-area]") !== null ||
      target.closest("[data-scroll-footer]") !== null)
  );
}

function isKeyboardOpenNow(): boolean {
  return (
    typeof document !== "undefined" &&
    document.body.hasAttribute("data-software-keyboard")
  );
}

export interface CompactScrollTitleProps {
  title: ReactNode;
  accessibleTitle: string;
  leading?: ReactNode;
  resetKey: string | number;
  enabled: boolean;
  className?: string;
}

export function CompactScrollTitle({
  title,
  accessibleTitle,
  leading,
  resetKey,
  enabled,
  className,
}: CompactScrollTitleProps) {
  const bottomAnchor = useBottomAnchoredScroll();
  const getScrollElement = bottomAnchor?.getScrollElement;
  const isAtBottom = bottomAnchor?.isAtBottom === true;
  const containerRef = useRef<HTMLDivElement>(null);

  const stateRef = useRef<CompactScrollTitleState>(
    INITIAL_COMPACT_SCROLL_TITLE_STATE,
  );

  const userIntentUntilRef = useRef(Number.NEGATIVE_INFINITY);
  const isAtBottomRef = useRef(isAtBottom);
  isAtBottomRef.current = isAtBottom;

  const [visible, setVisible] = useState(false);

  const commit = (next: CompactScrollTitleState) => {
    const prevKind = stateRef.current.kind;
    stateRef.current = next;

    if (prevKind !== next.kind) {
      setVisible(next.kind === "visible");
    }
  };

  useEffect(() => {
    commit(INITIAL_COMPACT_SCROLL_TITLE_STATE);
    userIntentUntilRef.current = Number.NEGATIVE_INFINITY;
  }, [resetKey, enabled]);

  useEffect(() => {
    if (!enabled || !isAtBottom) return;
    commit(transitionCompactScrollTitle(stateRef.current, { type: "hide" }));
  }, [enabled, isAtBottom]);

  useEffect(() => {
    if (!enabled) return;
    const scrollElement = getScrollElement?.();

    if (!scrollElement) return;

    let prevScrollTop = scrollElement.scrollTop;
    let prevScrollHeight = scrollElement.scrollHeight;
    let prevClientHeight = scrollElement.clientHeight;

    const markIntent = (event: Event) => {
      if (isNestedScrollTarget(event.target)) return;
      userIntentUntilRef.current = performance.now() + USER_SCROLL_MOMENTUM_MS;
    };

    const handleScroll = () => {
      const nowMs = performance.now();
      const scrollTop = scrollElement.scrollTop;
      const scrollHeight = scrollElement.scrollHeight;
      const clientHeight = scrollElement.clientHeight;
      const isUserInitiated = nowMs <= userIntentUntilRef.current;

      const next = transitionCompactScrollTitle(stateRef.current, {
        type: "scroll",
        scrollTop,
        prevScrollTop,
        scrollHeight,
        prevScrollHeight,
        clientHeight,
        prevClientHeight,
        nowMs,
        isAtBottom: isAtBottomRef.current,
        isUserInitiated,
        isKeyboardOpen: isKeyboardOpenNow(),
      });

      if (isUserInitiated && scrollTop !== prevScrollTop) {
        userIntentUntilRef.current = nowMs + USER_SCROLL_MOMENTUM_MS;
      }

      prevScrollTop = scrollTop;
      prevScrollHeight = scrollHeight;
      prevClientHeight = clientHeight;
      commit(next);
    };

    for (const type of USER_INTENT_EVENTS) {
      scrollElement.addEventListener(type, markIntent, { passive: true });
    }

    scrollElement.addEventListener("scroll", handleScroll, { passive: true });

    const observer =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver(() => {
            if (isKeyboardOpenNow()) {
              commit(
                transitionCompactScrollTitle(stateRef.current, {
                  type: "hide",
                }),
              );
            }
          });

    observer?.observe(document.body, {
      attributes: true,
      attributeFilter: ["data-software-keyboard"],
    });

    return () => {
      for (const type of USER_INTENT_EVENTS) {
        scrollElement.removeEventListener(type, markIntent);
      }

      scrollElement.removeEventListener("scroll", handleScroll);
      observer?.disconnect();
    };
  }, [enabled, getScrollElement, resetKey]);

  if (!enabled) return null;

  const handleTap = () => {
    commit(transitionCompactScrollTitle(stateRef.current, { type: "hide" }));
    userIntentUntilRef.current = Number.NEGATIVE_INFINITY;

    if (containerRef.current) {
      scrollPageToTop(containerRef.current);
    }
  };

  return (
    <div
      ref={containerRef}
      data-compact-scroll-title=""
      data-state={visible ? "open" : "closed"}
      aria-hidden={visible ? undefined : true}
      inert={visible ? undefined : true}
      className={cn(
        "relative z-32 col-start-1 row-start-1 self-start pointer-events-none flex w-full justify-center pl-[max(1.25rem,env(safe-area-inset-left,0px))] pr-[max(1.25rem,env(safe-area-inset-right,0px))] pt-[var(--omnyo-safe-area-top,env(safe-area-inset-top,0px))]",
        className,
      )}
    >
      <button
        type="button"
        aria-label={`Scroll to top: ${accessibleTitle}`}
        onClick={handleTap}
        className={cn(
          "flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-foreground/95 transition-opacity duration-(--motion-duration-fast) focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          visible
            ? "pointer-events-auto cursor-pointer"
            : "pointer-events-none",
        )}
      >
        {leading ? (
          <span className="inline-flex shrink-0 items-center">{leading}</span>
        ) : null}
        <span className="min-w-0 truncate">{title}</span>
      </button>
    </div>
  );
}
