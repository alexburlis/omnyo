import { cn } from "../../lib/utils";

export type StatusTone =
  | "active"
  | "success"
  | "pending"
  | "warning"
  | "error"
  | "neutral";

const STATUS_DOT_CLASS: Record<StatusTone, string> = {
  active: "bg-success ring-[3px] ring-success/20",
  success: "bg-success",
  pending: "border-[1.5px] border-subtle-foreground bg-transparent",
  warning: "bg-warning ring-[3px] ring-warning/20",
  error: "bg-destructive ring-[3px] ring-destructive/20",
  neutral: "bg-subtle-foreground",
};

/** Its own file, so a small part can draw the dot without the row and the menus it brings. */
export function StatusDot({
  tone,
  label,
  className,
}: {
  tone: StatusTone;
  label?: string;
  className?: string;
}) {
  return (
    <span
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        STATUS_DOT_CLASS[tone],
        className,
      )}
    />
  );
}
