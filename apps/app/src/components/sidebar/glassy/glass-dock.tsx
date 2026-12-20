"use client";

import { Slot, Slottable } from "@radix-ui/react-slot";
import clsx from "clsx";
import { forwardRef } from "react";
import type { ButtonHTMLAttributes, HTMLAttributes, MouseEvent } from "react";

export type GlassDockProps = HTMLAttributes<HTMLDivElement>;

/**
 * A wrapping dock with persistent labels on a glass shelf. The icons
 * keep their size wherever the pointer is.
 */
export const GlassDock = forwardRef<HTMLDivElement, GlassDockProps>(
  ({ children, className, ...props }, forwardedRef) => (
    <div ref={forwardedRef} className={clsx("lg-dock", className)} {...props}>
      <div
        aria-hidden
        className="lg-glass-surface lg-dock-shelf"
        data-lg-preset="standard"
      />
      {children}
    </div>
  ),
);

GlassDock.displayName = "GlassDock";

export type GlassDockItemProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  /** Renders the single child element, such as a link, as the item. */
  asChild?: boolean;
  /** Accessible name and caption. */
  label: string;
};

export const GlassDockItem = forwardRef<HTMLButtonElement, GlassDockItemProps>(
  (
    {
      asChild = false,
      children,
      className,
      label,
      onMouseDown,
      type,
      ...props
    },
    forwardedRef,
  ) => {
    const Component = asChild ? Slot : "button";

    return (
      <Component
        ref={forwardedRef}
        aria-label={label}
        className={clsx("lg-dock-item", className)}

        onMouseDown={(event: MouseEvent<HTMLButtonElement>) => {
          onMouseDown?.(event);

          if (event.button === 0 && !event.defaultPrevented)
            event.preventDefault();
        }}
        type={asChild ? type : (type ?? "button")}
        {...props}
      >
        <Slottable>{children}</Slottable>
        <span aria-hidden className="lg-dock-label">
          {label}
        </span>
      </Component>
    );
  },
);

GlassDockItem.displayName = "GlassDockItem";
