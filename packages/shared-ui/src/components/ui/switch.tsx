import * as React from "react";
import { cn } from "../../lib/utils";
import { FOCUS_RING_CLASS } from "./focus-ring.js";

type SwitchProps = Omit<
  React.ComponentPropsWithoutRef<"button">,
  "onChange" | "role"
> & {
  checked: boolean;
  size?: "default" | "sm";
  onCheckedChange?: (checked: boolean) => void;
};

const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  (
    {
      checked,
      className,
      disabled,
      size = "sm",
      onCheckedChange,
      onClick,
      ...props
    },
    ref,
  ) => (
    <button
      {...props}
      ref={ref}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      data-state={checked ? "checked" : "unchecked"}
      className={cn(
        "peer relative inline-flex shrink-0 cursor-pointer items-center rounded-full border-0 p-[2px] transition-colors duration-(--motion-duration-base) after:content-[''] after:absolute after:-inset-0 pointer-coarse:after:-inset-y-2.5 pointer-coarse:after:-inset-x-1 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-(--system-accent) data-[state=unchecked]:bg-input",
        FOCUS_RING_CLASS,
        size === "default" && "h-[22px] w-[38px]",
        size === "sm" && "h-4 w-7",
        className,
      )}
      onClick={(event) => {
        onClick?.(event);

        if (!event.defaultPrevented) {
          onCheckedChange?.(!checked);
        }
      }}
    >
      <span
        aria-hidden
        data-slot="switch-thumb"
        data-state={checked ? "checked" : "unchecked"}
        className={cn(
          "pointer-events-none block rounded-full bg-white shadow-[0_1px_1px_rgb(0_0_0/0.12),0_1px_3px_rgb(0_0_0/0.18),0_0_0_0.5px_rgb(0_0_0/0.06)] ring-0 transition-transform duration-(--motion-duration-base) ease-(--motion-ease-snappy) motion-reduce:transition-none data-[state=unchecked]:translate-x-0",
          size === "default" &&
            "size-[18px] data-[state=checked]:translate-x-4",
          size === "sm" && "size-3 data-[state=checked]:translate-x-3",
        )}
      />
    </button>
  ),
);

Switch.displayName = "Switch";

export { Switch };
