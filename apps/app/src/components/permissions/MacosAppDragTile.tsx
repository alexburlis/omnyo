import { useEffect, useRef, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { cn } from "@omnyo/shared-ui/lib/utils";

export interface MacosAppDragTileProps {
  targetLabel?: string;
  onStartDrag: () => void;
  onRevealInFinder?: () => void;
  className?: string;
}

export function MacosAppDragTile({
  targetLabel = "Full Disk Access",
  onStartDrag,
  onRevealInFinder,
  className,
}: MacosAppDragTileProps) {
  const [dragPulse, setDragPulse] = useState(false);
  const pulseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (pulseTimerRef.current !== null) {
        clearTimeout(pulseTimerRef.current);
      }
    };
  }, []);

  const triggerDragPulse = () => {
    setDragPulse(true);

    if (pulseTimerRef.current !== null) {
      clearTimeout(pulseTimerRef.current);
    }

    pulseTimerRef.current = setTimeout(() => {
      setDragPulse(false);
    }, 350);
  };

  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 bg-muted/25 px-3 py-2.5",
        className,
      )}
    >
      <div className="min-w-[min(100%,14rem)] flex-1 space-y-1">
        <p className="text-xs font-medium text-foreground">
          Drag Omnyo into {targetLabel}
        </p>
        <p className="text-[11px] leading-4 text-muted-foreground">
          Drop this app tile onto System Settings so you do not have to search
          for Omnyo.app.
        </p>
        {onRevealInFinder ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            className="h-auto px-0 py-0 text-[11px] font-medium text-primary hover:bg-transparent hover:underline"
            onClick={onRevealInFinder}
          >
            Show in Finder
          </Button>
        ) : null}
      </div>

      <div
        draggable
        role="img"
        data-testid="macos-app-drag-tile"
        aria-label={`Drag Omnyo into ${targetLabel}`}
        onDragStart={(event) => {
          event.preventDefault();
          triggerDragPulse();
          onStartDrag();
        }}
        className={cn(
          "flex h-13 w-48 shrink-0 cursor-grab select-none items-center gap-2.5 rounded-lg border border-primary/40 bg-primary/8 px-3 transition active:scale-[0.985] active:cursor-grabbing hover:bg-primary/14",
          dragPulse && "scale-[0.985] bg-primary/18",
        )}
      >
        <img
          src="/icon-192.png"
          alt=""
          width={24}
          height={24}
          draggable={false}
          className="size-6 shrink-0 rounded-md"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-semibold leading-4 text-foreground">
            Omnyo
          </div>
          <div className="truncate text-[11px] leading-3.5 text-muted-foreground">
            Drag this app
          </div>
        </div>
        <svg
          width="10"
          height="14"
          viewBox="0 0 10 14"
          aria-hidden="true"
          className="shrink-0 stroke-muted-foreground/70"
        >
          <line
            x1="1"
            y1="2"
            x2="9"
            y2="2"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <line
            x1="1"
            y1="7"
            x2="9"
            y2="7"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <line
            x1="1"
            y1="12"
            x2="9"
            y2="12"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </div>
    </div>
  );
}
