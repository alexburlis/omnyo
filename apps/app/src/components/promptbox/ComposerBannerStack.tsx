import type { ReactNode } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";

export const COMPOSER_BANNER_GRID_CLASS =
  "min-w-0 grid-cols-[minmax(0,1fr)] gap-2";

export function ComposerBannerStack({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      data-composer-banner-stack=""
      className={cn(
        "grid max-h-[min(12rem,calc(var(--omnyo-shell-height,100dvh)*0.25))] overflow-x-hidden overflow-y-auto overscroll-contain has-[[data-queue-attached]]:-mb-5 md:max-h-none md:overflow-visible",
        COMPOSER_BANNER_GRID_CLASS,
        className,
      )}
    >
      {children}
    </div>
  );
}
