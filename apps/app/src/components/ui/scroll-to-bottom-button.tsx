import { useId, type CSSProperties } from "react";
import glassyUiLensMap from "../../assets/latest-lens.png?inline";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Icon } from "@omnyo/shared-ui/icon";
import { CONTROL_PRESS_FEEDBACK } from "@omnyo/shared-ui/motion";

interface ScrollToBottomButtonProps {
  visible: boolean;
  active?: boolean;
  onClick: () => void;
}

export function ScrollToBottomButton({
  visible,
  active = false,
  onClick,
}: ScrollToBottomButtonProps) {
  const lensId = useId();

  return (
    <div
      data-scroll-to-bottom-host=""
      className="flex h-0 items-center justify-center"
    >
      {visible && (
        <svg
          aria-hidden="true"
          width="0"
          height="0"
          className="absolute pointer-events-none"
        >
          <filter
            id={lensId}
            x="0"
            y="0"
            width="100%"
            height="100%"
            colorInterpolationFilters="sRGB"
          >
            <feImage
              href={glassyUiLensMap}
              preserveAspectRatio="none"
              result="rim"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="rim"
              scale="5.88"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </svg>
      )}
      <button
        onClick={onClick}
        style={
          visible
            ? ({ "--latest-lens": `url("#${lensId}")` } as CSSProperties)
            : { pointerEvents: "none" }
        }
        className={cn(
          "omnyo-glass-lens z-20 -mt-11 flex h-7 cursor-pointer items-center gap-1 rounded-full border border-border bg-background/95 pr-3 pl-2 text-xs font-medium text-foreground shadow-md backdrop-blur-sm hover:bg-accent motion-reduce:translate-y-0",
          CONTROL_PRESS_FEEDBACK,
          visible
            ? "transition-[background-color,scale] [transition-duration:var(--motion-duration-fast),var(--motion-duration-base)] [transition-timing-function:var(--motion-ease-standard),var(--motion-ease-snappy)] active:duration-(--motion-duration-fast)"
            : "invisible translate-y-1.5 opacity-0 transition-[translate,opacity,visibility] duration-(--motion-duration-fast)",
        )}
        aria-label="Jump to latest"
        type="button"
      >
        <Icon
          name="ArrowDown"
          className={cn("size-3.5", active && visible && "animate-shine-icon")}
        />
        Latest
      </button>
    </div>
  );
}
