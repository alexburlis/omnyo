import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";

export function MacosDragHandle({
  children,
  testId,
  label,
  onStartDrag,
}: {
  children: ReactNode;
  testId: string;
  label: string;
  onStartDrag: () => void;
}) {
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
    }, MOTION_DURATION_MS.slow);
  };

  return (
    <div
      draggable
      role="img"
      data-testid={testId}
      aria-label={label}
      onDragStart={(event) => {
        event.preventDefault();
        triggerDragPulse();
        onStartDrag();
      }}
      className={cn(
        "flex h-13 w-48 shrink-0 cursor-grab select-none items-center gap-2.5 rounded-lg border border-primary/40 bg-primary/8 px-3 transition-[background-color,scale] duration-(--motion-duration-fast) active:scale-[0.985] active:cursor-grabbing hover:bg-primary/14",
        dragPulse && "scale-[0.985] bg-primary/18",
      )}
    >
      {children}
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
  );
}
