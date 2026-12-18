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
  return (
    <div className="flex h-0 items-center justify-center">
      <button
        onClick={onClick}
        style={visible ? undefined : { pointerEvents: "none" }}
        className={cn(
          "z-20 -mt-11 flex h-7 cursor-pointer items-center gap-1 rounded-full border border-border bg-background/95 pr-3 pl-2 text-xs font-medium text-foreground shadow-md backdrop-blur-sm hover:bg-accent motion-reduce:translate-y-0",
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
