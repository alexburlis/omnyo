import * as React from "react";

import { cn } from "../../lib/utils";
import { TEXTAREA_CLASS } from "./control-styles.js";

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.ComponentProps<"textarea">
>(({ className, ...props }, ref) => {
  return (
    <textarea className={cn(TEXTAREA_CLASS, className)} ref={ref} {...props} />
  );
});

Textarea.displayName = "Textarea";

export { Textarea };
