import { useContext, useEffect, useRef, useState } from "react";
import type { Thread } from "@omnyo/domain";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import { ThreadActionsContext } from "@/lib/thread-actions/thread-actions-context";

export const MOBILE_ARCHIVE_ARM_TIMEOUT_MS = 3500;

type ArchivePhase = "idle" | "armed";

export interface MobileTwoTapArchiveButtonProps {
  thread?: Thread | null;
  threadId?: string | null;
  onArchive?: () => void;
}

export function MobileTwoTapArchiveButton({
  thread = null,
  threadId = null,
  onArchive,
}: MobileTwoTapArchiveButtonProps) {
  const actions = useContext(ThreadActionsContext);
  const [phase, setPhase] = useState<ArchivePhase>("idle");
  const buttonRef = useRef<HTMLButtonElement>(null);

  const effectiveThreadId = thread?.id ?? threadId ?? null;
  const previousThreadIdRef = useRef(effectiveThreadId);

  if (previousThreadIdRef.current !== effectiveThreadId) {
    previousThreadIdRef.current = effectiveThreadId;

    if (phase !== "idle") {
      setPhase("idle");
    }
  }

  const handler =
    onArchive ??
    (thread && actions ? () => actions.requestArchive(thread) : null);

  useEffect(() => {
    if (phase !== "armed") return;

    const timer = window.setTimeout(() => {
      setPhase("idle");
    }, MOBILE_ARCHIVE_ARM_TIMEOUT_MS);

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target;

      if (
        target instanceof Node &&
        buttonRef.current?.contains(target) === true
      ) {
        return;
      }

      setPhase("idle");
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.stopPropagation();
      event.preventDefault();
      setPhase("idle");
    };

    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [phase]);

  if (handler === null) {
    return null;
  }

  const isArmed = phase === "armed";

  return (
    <button
      ref={buttonRef}
      type="button"
      data-mobile-archive-button={phase}
      aria-label={isArmed ? "Tap again to archive chat" : "Archive chat"}
      aria-pressed={isArmed}
      onClick={() => {
        if (phase === "idle") {
          setPhase("armed");

          return;
        }

        setPhase("idle");
        handler();
      }}
      className={cn(
        "inline-flex min-h-8 min-w-9 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md text-xs font-medium max-md:min-h-9 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        isArmed
          ? "border border-destructive/30 bg-[color-mix(in_oklab,var(--destructive)_12%,transparent)] px-2 text-destructive-text"
          : "text-muted-foreground hover:bg-state-hover hover:text-foreground",
        CONTROL_HOVER_TRANSITION,
      )}
    >
      <Icon name="Archive" className="size-3.5 shrink-0" aria-hidden="true" />
      {isArmed ? (
        <span>Archive?</span>
      ) : (
        <span data-mobile-archive-label="" className="hidden">
          Archive chat
        </span>
      )}
    </button>
  );
}
