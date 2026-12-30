import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import {
  MOTION_DURATION_MS,
  usePrefersReducedMotion,
} from "@omnyo/shared-ui/motion";
import { observeSharedResize } from "@/lib/shared-resize-observer";
import { glidePromptBoxHeight } from "./prompt-box-height-glide";
import { cn } from "@omnyo/shared-ui/lib/utils";

export const ComposerTimingContext = createContext<{
  expand: number;
  collapse: number;
}>(MOTION_DURATION_MS);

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
  const { expand, collapse } = useContext(ComposerTimingContext);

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

    let previous: DOMRect | null = null;
    let cancelGlide: (() => void) | undefined;

    const unobserve = observeSharedResize(content, {
      read: () => {
        const next = content.getBoundingClientRect();

        return {
          next,
          currentHeight: band.style.height
            ? band.getBoundingClientRect().height
            : (previous?.height ?? next.height),
        };
      },
      write: ({ next, currentHeight }) => {
        if (previous === null) {
          previous = next;

          return;
        }

        const { width, height } = previous;
        previous = next;

        if (height === next.height && width === next.width) return;

        if (band.ownerDocument.body.hasAttribute("data-software-keyboard")) {
          cancelGlide?.();

          return;
        }

        cancelGlide?.();

        if (width !== next.width) return;

        cancelGlide = glidePromptBoxHeight(band, currentHeight, {
          durationMs: currentHeight < next.height ? expand : collapse,
        });
      },
    });

    return () => {
      unobserve();
      cancelGlide?.();
    };
  }, [reducedMotion, expand, collapse]);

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
