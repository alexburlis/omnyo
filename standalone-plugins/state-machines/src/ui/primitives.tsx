import {
  experimental_Icon as Icon,
  experimental_ResponsiveDrawerShell as ResponsiveDrawerShell,
} from "@omnyo/plugin-sdk/app";
import { Alert as SharedAlert, AlertTitle } from "@omnyo/shared-ui/alert";
import { Button as SharedButton } from "@omnyo/shared-ui/button";
import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";
import {
  Dialog as SharedDialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import { Skeleton as SharedSkeleton } from "@omnyo/shared-ui/skeleton";
import { type ReactNode, useEffect, useState } from "react";

import type { SmError } from "./data/client.js";
import { errorCopy } from "./errors.js";

export type Tone = "success" | "warning" | "muted" | "danger" | "attention" | "info";

const BUTTON_VARIANTS = {
  primary: "default",
  secondary: "outline",
  ghost: "ghost",
  destructive: "destructive",
} as const;

export function Pill({ tone, children, icon }: { tone: Tone; children: ReactNode; icon?: string }) {
  return (
    <span className={`stm-pill stm-pill--${tone}`}>
      {icon === undefined ? (
        <span className="stm-pill-dot" aria-hidden="true" />
      ) : (
        <Icon name={icon} fallback="Circle" aria-hidden className="size-3" />
      )}
      <span>{children}</span>
    </span>
  );
}

export function Chip({
  children,
  tone = "muted",
}: {
  children: ReactNode;
  tone?: Tone | "selected";
}) {
  return <span className={`stm-chip stm-chip--${tone}`}>{children}</span>;
}

export type RunTone = "live" | "attention" | "failed" | "paused" | "ended";

/** A small status dot in the live status colour language (see the spec's section 1). */
export function StatusDot({ tone }: { tone: RunTone }) {
  return <span className={`stm-status-dot stm-status-dot--${tone}`} aria-hidden="true" />;
}

export function Button({
  children,
  onClick,
  variant = "secondary",
  disabled = false,
  disabledReason,
  type = "button",
  icon,
  ariaLabel,
  pending = false,
  size = "sm",
  className,
  ...rest
}: {
  children?: ReactNode;
  onClick?: () => void;
  variant?: "primary" | "secondary" | "ghost" | "destructive";
  disabled?: boolean;
  disabledReason?: string;
  type?: "button" | "submit";
  icon?: string;
  ariaLabel?: string;
  pending?: boolean;
  size?: "sm" | "xs";
} & Omit<
  React.ComponentPropsWithRef<typeof SharedButton>,
  "variant" | "size" | "type" | "disabled" | "onClick" | "aria-label"
>) {
  const button = (
    <SharedButton
      {...rest}
      type={type}
      variant={BUTTON_VARIANTS[variant]}
      size={size}
      className={
        className
          ? `stm-button stm-button--${variant} ${className}`
          : `stm-button stm-button--${variant}`
      }
      disabled={disabled || pending}
      aria-disabled={disabled || pending}
      aria-busy={pending || undefined}
      aria-label={ariaLabel}
      onClick={onClick}
    >
      {icon !== undefined ? <Icon name={icon} fallback="Circle" aria-hidden /> : null}
      {children}
    </SharedButton>
  );

  if (disabled && disabledReason !== undefined) {
    return (
      <span className="inline-flex" title={disabledReason}>
        {button}
      </span>
    );
  }

  return button;
}

export function EmptyState({
  title,
  body,
  actions,
}: {
  title: string;
  body?: string;
  actions?: ReactNode;
}) {
  return <EmptyStateBlock title={title} description={body} actions={actions} />;
}

export function Alert({
  tone,
  title,
  children,
  actions,
}: {
  tone: "danger" | "warning" | "info";
  title?: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  const variant = tone === "danger" ? "destructive" : tone === "warning" ? "warning" : "default";

  return (
    <SharedAlert
      variant={variant}
      role={tone === "danger" ? "alert" : "status"}
      className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1"
    >
      <div className="min-w-0 flex-1">
        {title === undefined ? null : <AlertTitle className="m-0 mr-1.5">{title}</AlertTitle>}
        {children}
      </div>
      {actions === undefined ? null : (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      )}
    </SharedAlert>
  );
}

export function ErrorAlert({
  error,
  onRetry,
  subject,
}: {
  error: SmError;
  onRetry?: () => void;
  subject?: string;
}) {
  const copy = errorCopy(error, subject);

  return (
    <Alert
      tone="danger"
      title={copy.title}
      actions={
        onRetry === undefined ? undefined : (
          <Button size="xs" onClick={onRetry}>
            Try again
          </Button>
        )
      }
    >
      {copy.body === null ? null : <span>{copy.body}</span>}
      {error.issues.length > 0 ? (
        <ul className="mt-1 mb-0 pl-4 text-xs">
          {error.issues.map((issue) => (
            <li key={`${issue.path}:${issue.message}`}>
              <code className="font-mono">{issue.path || "/"}</code> {issue.message}
            </li>
          ))}
        </ul>
      ) : null}
    </Alert>
  );
}

export function Skeleton({ rows = 3, height = 20 }: { rows?: number; height?: number }) {
  return (
    <DelayedLoading>
      <div className="flex min-h-6 flex-col gap-2" aria-busy="true" aria-label="Loading">
        {Array.from({ length: rows }, (_, index) => (
          <SharedSkeleton key={index} className="rounded-lg" style={{ height }} />
        ))}
      </div>
    </DelayedLoading>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
}: {
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
  htmlFor?: string;
}) {
  return (
    <div className={`stm-field${error ? " stm-field--error" : ""}`}>
      <label className="text-xs font-medium text-muted-foreground p-0" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="m-0 text-xs text-destructive-text">{error}</p>
      ) : hint === undefined ? null : (
        <p className="m-0 text-xs text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}

export function Dialog({
  open,
  onOpenChange,
  title,
  children,
  footer,
  wide = false,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  return (
    <SharedDialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={wide ? "stm-root sm:max-w-[720px]" : "stm-root sm:max-w-[480px]"}>
        <DialogHeader>
          <DialogTitle className="m-0 text-sm font-semibold">{title}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-3">{children}</div>
        {footer === undefined ? null : <DialogFooter>{footer}</DialogFooter>}
      </DialogContent>
    </SharedDialog>
  );
}

export function Sheet({
  open,
  onOpenChange,
  label,
  children,
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  label: string;
  children: ReactNode;
}) {
  return (
    <ResponsiveDrawerShell
      motionDurationMs={220}
      open={open}
      onOpenChange={onOpenChange}
      srLabel={label}
      contentClassName="stm-drawer"
    >
      <div className="stm-root flex flex-col gap-3 px-4 pt-2 pb-6 overflow-auto">{children}</div>
    </ResponsiveDrawerShell>
  );
}

export function useNow(active: boolean, intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!active) return;

    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);

    return () => window.clearInterval(timer);
  }, [active, intervalMs]);

  return now;
}

export function formatClock(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

export function formatAbsolute(at: number): string {
  return new Date(at).toISOString();
}

export function formatRelative(at: number, now: number): string {
  const seconds = Math.round((now - at) / 1000);

  if (seconds < 45) return "just now";

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.round(minutes / 60);

  if (hours < 24) return `${hours}h ago`;

  return new Date(at).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function TimeAgo({ at, now }: { at: number; now: number }) {
  return (
    <time dateTime={formatAbsolute(at)} title={formatAbsolute(at)}>
      {formatRelative(at, now)}
    </time>
  );
}
