import { Stack, Inline } from "./layout.js";
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Icon, type IconName } from "./icon";

export interface EmptyStateProps {
  message: string;
  icon?: IconName;
  className?: string;
  iconClassName?: string;
  messageClassName?: string;
}

export function EmptyState({
  message,
  icon,
  className,
  iconClassName,
  messageClassName,
}: EmptyStateProps) {
  return (
    <Inline className={className}>
      {icon ? (
        <Icon
          name={icon}
          aria-hidden="true"
          className={cn(
            "size-4 shrink-0 text-subtle-foreground",
            iconClassName,
          )}
        />
      ) : null}
      <p
        className={cn(
          "text-xs leading-5 text-muted-foreground",
          messageClassName,
        )}
      >
        {message}
      </p>
    </Inline>
  );
}

type EmptyStatePanelProps = HTMLAttributes<HTMLDivElement>;

export function EmptyStatePanel({
  className,
  children,
  ...props
}: EmptyStatePanelProps) {
  return (
    <div
      className={cn(
        "rounded-2xl border border-dashed border-border px-3 py-6 text-center text-sm text-muted-foreground",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function EmptyStateBlock({
  icon,
  title,
  description,
  actions,
  tone = "neutral",
  className,
}: {
  icon?: IconName;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  tone?: "neutral" | "error";
  className?: string;
}) {
  return (
    <Stack
      gap="row"
      className={cn("items-center px-6 py-10 text-center", className)}
    >
      {icon === undefined ? null : (
        <span
          className={cn(
            "grid size-11 place-items-center rounded-full ring-1",
            tone === "error"
              ? "bg-surface-destructive text-destructive-text ring-surface-destructive-border"
              : "bg-state-hover text-muted-foreground ring-border",
          )}
        >
          <Icon name={icon} aria-hidden="true" className="size-5" />
        </span>
      )}
      <Stack gap="tight" className="max-w-sm">
        <p className="text-base font-semibold text-foreground">{title}</p>
        {description === undefined ? null : (
          <div className="text-sm leading-relaxed text-muted-foreground">
            {description}
          </div>
        )}
      </Stack>
      {actions === undefined ? null : (
        <Inline before="tight" className="flex-wrap justify-center">
          {actions}
        </Inline>
      )}
    </Stack>
  );
}
