import type { ReactNode } from "react";
import { cn } from "../../lib/utils";

export type StatusTone =
  | "active"
  | "success"
  | "result"
  | "pending"
  | "warning"
  | "error"
  | "neutral";

const STATUS_DOT_CLASS: Record<StatusTone, string> = {
  active: "text-timeline-accent",
  success: "text-muted-foreground",
  result: "text-success-foreground",
  pending: "text-muted-foreground",
  warning: "text-status-needs-you",
  error: "text-destructive-text",
  neutral: "text-subtle-foreground",
};

const CHECK = (
  <path d="M2.4 6.4 4.9 8.9 9.6 3.6" strokeWidth="1.7" strokeLinejoin="round" />
);

/** One shape per meaning, so a state still reads without its colour. */
const STATUS_DOT_SHAPE: Record<StatusTone, ReactNode> = {
  active: <path d="M6 1.5A4.5 4.5 0 1 1 1.5 6" strokeWidth="1.5" />,
  success: CHECK,
  result: CHECK,
  pending: (
    <circle
      cx="6"
      cy="6"
      r="4.45"
      strokeWidth="1.3"
      strokeLinecap="butt"
      pathLength="8"
      strokeDasharray="0.6 0.4"
    />
  ),
  warning: (
    <g fill="currentColor" stroke="none">
      <circle cx="6" cy="6" r="7" opacity="0.24" />
      <circle cx="6" cy="6" r="4" />
    </g>
  ),
  error: (
    <g strokeWidth="1.5">
      <circle cx="6" cy="6" r="5.2" />
      <path d="M4.2 4.2 7.8 7.8M7.8 4.2 4.2 7.8" />
    </g>
  ),
  neutral: <circle cx="6" cy="6" r="3" fill="currentColor" stroke="none" />,
};

/** Its own file, so a small part can draw the mark without the row and the menus it brings. */
export function StatusDot({
  tone,
  spin = false,
  label,
  className,
}: {
  tone: StatusTone;
  spin?: boolean;
  label?: string;
  className?: string;
}) {
  return (
    <svg
      viewBox="0 0 12 12"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      data-tone={tone}
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      className={cn(
        "inline-block size-3 shrink-0 overflow-visible forced-colors:text-[CanvasText]",
        STATUS_DOT_CLASS[tone],
        spin && "motion-safe:animate-spin",
        className,
      )}
    >
      {STATUS_DOT_SHAPE[tone]}
    </svg>
  );
}
