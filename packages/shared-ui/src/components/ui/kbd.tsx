import type { ComponentPropsWithoutRef } from "react";
import { cn } from "../../lib/utils";

const VARIANT_CLASS = {
  /** A keycap, for a hint that stands on its own. */
  keycap: "border border-(--material-line) bg-surface-raised",
  /** A quieter fill, for a hint at the end of a row. */
  soft: "bg-state-hover",
} as const;

/**
 * A keyboard hint. Screen readers get shortcuts from `aria-keyshortcuts` on
 * the control, so the hint is hidden from them unless `aria-hidden` is false.
 * A phone has no keyboard, so it is hidden there too.
 */
export function Kbd({
  variant = "keycap",
  className,
  ...props
}: ComponentPropsWithoutRef<"kbd"> & {
  variant?: keyof typeof VARIANT_CLASS;
}) {
  return (
    <kbd
      aria-hidden="true"
      data-slot="kbd"
      className={cn(
        "pointer-events-none inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-sm px-1 font-sans text-xs leading-none font-normal whitespace-nowrap text-subtle-foreground tabular-nums max-md:pointer-coarse:hidden",
        VARIANT_CLASS[variant],
        className,
      )}
      {...props}
    />
  );
}
