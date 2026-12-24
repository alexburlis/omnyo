import { Slot } from "@radix-ui/react-slot";
import * as React from "react";
import { cn } from "../../lib/utils";
import {
  SWITCH_SIZE,
  SWITCH_INDICATOR_CLASS,
  SWITCH_THUMB_CLASS,
  SWITCH_TRACK_CLASS,
} from "./control-styles.js";

type SwitchDisplay = {
  checked: boolean;
  size?: keyof typeof SWITCH_SIZE;
};

function SwitchThumb({ checked, size = "sm" }: SwitchDisplay) {
  return (
    <span
      aria-hidden
      data-slot="switch-thumb"
      data-state={checked ? "checked" : "unchecked"}
      className={cn(SWITCH_THUMB_CLASS, SWITCH_SIZE[size].thumb)}
    />
  );
}

/** The row owns focus, the hit target and the accessible switch state. */
function SwitchIndicator({ checked, size = "sm" }: SwitchDisplay) {
  return (
    <span
      aria-hidden
      data-slot="switch-indicator"
      data-state={checked ? "checked" : "unchecked"}
      className={cn(SWITCH_INDICATOR_CLASS, SWITCH_SIZE[size].track)}
    >
      <SwitchThumb checked={checked} size={size} />
    </span>
  );
}

type SwitchProps = Omit<
  React.ComponentPropsWithoutRef<"button">,
  "onChange" | "role"
> &
  SwitchDisplay & {
    asChild?: boolean;
    onCheckedChange?: (checked: boolean) => void;
  };

const Switch = React.forwardRef<HTMLButtonElement, SwitchProps>(
  (
    {
      checked,
      asChild = false,
      children,
      className,
      disabled,
      size = "sm",
      onCheckedChange,
      onClick,
      ...props
    },
    ref,
  ) => {
    const Root = asChild ? Slot : "button";

    return (
      <Root
        {...props}
        ref={ref}
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        {...(asChild
          ? {}
          : { "data-state": checked ? "checked" : "unchecked" })}
        className={
          asChild
            ? className
            : cn(SWITCH_TRACK_CLASS, SWITCH_SIZE[size].track, className)
        }
        onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
          onClick?.(event);

          if (!event.defaultPrevented) {
            onCheckedChange?.(!checked);
          }
        }}
      >
        {asChild ? children : <SwitchThumb checked={checked} size={size} />}
      </Root>
    );
  },
);

Switch.displayName = "Switch";

export { Switch, SwitchIndicator };
