import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";

export function SuccessCheck({
  label,
  className,
}: {
  label?: string;
  className?: string;
}) {
  return (
    <span
      role="status"
      className={cn(
        "inline-flex items-center gap-1.5 text-xs font-medium text-success-foreground animate-in fade-in-0 zoom-in-95 duration-(--motion-duration-base) ease-(--motion-ease-snappy) motion-reduce:animate-none",
        className,
      )}
    >
      <span
        aria-hidden
        className="flex size-4 shrink-0 items-center justify-center rounded-full bg-success-foreground/15 text-success-foreground"
      >
        <Icon name="Check" aria-hidden className="size-3" />
      </span>
      {label ? <span>{label}</span> : null}
    </span>
  );
}
