import {
  SEGMENTED_TRACK_CLASS,
  SEGMENTED_SEGMENT_BASE_CLASS,
} from "./segmented-control.js";
import * as React from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";

import { cn } from "../../lib/utils";
import { FOCUS_RING_CLASS, INSET_FOCUS_RING_CLASS } from "./focus-ring.js";

const Tabs = TabsPrimitive.Root;

const TabsList = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> & {
    size?: "default" | "sm";
  }
>(({ className, size = "default", ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    data-on-fill=""
    className={cn(
      SEGMENTED_TRACK_CLASS,
      size === "sm" ? "h-6 pointer-coarse:h-7" : "h-7 pointer-coarse:h-8",
      "w-fit max-w-full auto-cols-[minmax(max-content,1fr)] overflow-x-auto text-muted-foreground [scrollbar-width:none]",
      className,
    )}
    {...props}
  />
));

TabsList.displayName = TabsPrimitive.List.displayName;

const TabsTrigger = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Trigger>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Trigger
    ref={ref}
    className={cn(
      SEGMENTED_SEGMENT_BASE_CLASS,
      "px-3 text-sm transition-[color,background-color,box-shadow] hover:text-foreground disabled:pointer-events-none data-[state=active]:bg-surface-thumb data-[state=active]:text-foreground data-[state=active]:shadow-control",
      INSET_FOCUS_RING_CLASS,
      className,
    )}
    {...props}
  />
));

TabsTrigger.displayName = TabsPrimitive.Trigger.displayName;

const TabsContent = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.Content>
>(({ className, ...props }, ref) => (
  <TabsPrimitive.Content
    ref={ref}
    className={cn("mt-2", FOCUS_RING_CLASS, className)}
    {...props}
  />
));

TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent };
