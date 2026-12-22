import { useLayoutEffect, useRef, type ReactNode } from "react";
import {
  MOTION_DURATION_MS,
  usePrefersReducedMotion,
} from "@omnyo/shared-ui/motion";
import { observeSharedResize } from "@/lib/shared-resize-observer";
import { glidePromptBoxHeight } from "./prompt-box-height-glide";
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
        "grid max-h-[min(12rem,calc(var(--omnyo-shell-height,100dvh)*0.25))] overflow-x-hidden overflow-y-auto overscroll-contain md:max-h-none md:overflow-visible",
        COMPOSER_BANNER_GRID_CLASS,
        className,
      )}
    >
      {children}
    </div>
  );
}

export function ComposerBannerBand({ children }: { children: ReactNode }) {
  const bandRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const reducedMotion = usePrefersReducedMotion();

  useLayoutEffect(() => {
    const band = bandRef.current;
    const content = contentRef.current;

    if (
      !band ||
      !content ||
      reducedMotion ||
      typeof ResizeObserver === "undefined"
    ) {
      return;
    }

    let previous = content.getBoundingClientRect();
    let cancelGlide: (() => void) | undefined;

    const unobserve = observeSharedResize(content, {
      read: () => ({
        next: content.getBoundingClientRect(),
        currentHeight: band.style.height
          ? band.getBoundingClientRect().height
          : previous.height,
      }),
      write: ({ next, currentHeight }) => {
        const { width, height } = previous;
        previous = next;

        if (height === next.height && width === next.width) return;

        if (band.ownerDocument.body.hasAttribute("data-software-keyboard")) {
          previous = next;
          cancelGlide?.();

          return;
        }

        cancelGlide?.();

        if (width !== next.width) return;

        cancelGlide = glidePromptBoxHeight(band, currentHeight, {
          durationMs:
            height < next.height
              ? MOTION_DURATION_MS.base
              : MOTION_DURATION_MS.fast,
        });
      },
    });

    return () => {
      unobserve();
      cancelGlide?.();
    };
  }, [reducedMotion]);

  return (
    <div ref={bandRef} data-composer-banner-band="">
      <div data-composer-banner-band-clip="">
        <div ref={contentRef} data-composer-banner-band-content="">
          {children}
        </div>
      </div>
    </div>
  );
}
