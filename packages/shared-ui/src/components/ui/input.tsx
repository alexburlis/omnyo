import * as React from "react";

import {
  COARSE_POINTER_INPUT_HEIGHT_CLASS,
  COARSE_POINTER_TEXT_BASE_CLASS,
} from "./coarse-pointer-sizing.js";
import { cn } from "../../lib/utils";
import {
  FIELD_FOCUS_RING_CLASS,
  FIELD_INVALID_CLASS,
  FIELD_READ_ONLY_CLASS,
} from "./focus-ring.js";
import { CONTROL_HOVER_TRANSITION } from "./motion.js";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    return (
      <input
        type={type}
        autoComplete="off"
        className={cn(
          `flex w-full rounded-md border border-input bg-transparent px-2 py-1 pointer-coarse:px-3 ${CONTROL_HOVER_TRANSITION} file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground ${FIELD_READ_ONLY_CLASS} ${FIELD_FOCUS_RING_CLASS} ${FIELD_INVALID_CLASS} disabled:cursor-not-allowed disabled:opacity-50`,
          COARSE_POINTER_INPUT_HEIGHT_CLASS,
          COARSE_POINTER_TEXT_BASE_CLASS,
          className,
        )}
        ref={ref}
        {...props}
      />
    );
  },
);

Input.displayName = "Input";

export { Input };
