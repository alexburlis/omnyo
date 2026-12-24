import * as React from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";

import { cn } from "../../lib/utils";
import {
  SEGMENTED_SIZE,
  SEGMENTED_TRACK_CLASS,
  SEGMENTED_SEGMENT_BASE_CLASS,
} from "./control-styles.js";
import { FOCUS_RING_CLASS, INSET_FOCUS_RING_CLASS } from "./focus-ring.js";
import { SPACE } from "./surface-styles.js";

const Tabs = TabsPrimitive.Root;

const TabsList = React.forwardRef<
  React.ComponentRef<typeof TabsPrimitive.List>,
  React.ComponentPropsWithoutRef<typeof TabsPrimitive.List> & {
    size?: keyof typeof SEGMENTED_SIZE;
  }
>(({ className, size = "default", ...props }, ref) => (
  <TabsPrimitive.List
    ref={ref}
    data-on-fill=""
    className={cn(
      SEGMENTED_TRACK_CLASS,
      SEGMENTED_SIZE[size].track,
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
      SEGMENTED_SIZE.default.segment,
      "transition-[color,background-color,box-shadow] hover:text-foreground disabled:pointer-events-none data-[state=active]:bg-surface-thumb data-[state=active]:text-foreground data-[state=active]:shadow-control",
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
    className={cn(SPACE.control.before, FOCUS_RING_CLASS, className)}
    {...props}
  />
));

TabsContent.displayName = TabsPrimitive.Content.displayName;

export { Tabs, TabsList, TabsTrigger, TabsContent };
