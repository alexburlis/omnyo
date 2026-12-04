import type { ReactNode } from "react";
import { Icon } from "@/components/ui/icon";
import {
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { formatUsdCents, usageBarColorClass } from "./usage-format.js";
import {
  currentUsageWindows,
  emptyWindowsMessage,
  usageFeedbackMessages,
} from "./usage-feedback.js";
import type { UsageProvider, UsageWindow } from "./usage-schema.js";

export type UsageMessageTone = "loading" | "neutral" | "warning" | "error";

export interface UsageMessage {
  text: string;
  tone: UsageMessageTone;
}

const USAGE_STATE_ICON = {
  loading: "Spinner",
  neutral: "Info",
  warning: "Lock",
  error: "AlertCircle",
} as const;

const USAGE_MESSAGE_CLASS: Record<
  "settings" | "sidebar",
  Record<UsageMessageTone, string>
> = {
  settings: {
    loading: "text-muted-foreground",
    neutral: "text-muted-foreground",
    warning: "text-warning-text",
    error: "text-destructive-text",
  },
  sidebar: {
    loading: "text-subtle-foreground",
    neutral: "text-subtle-foreground",
    warning: "text-warning-text",
    error: "text-destructive-text",
  },
};

export function usageSourceIconName(id: string): "Layers" | "Laptop" {
  return id.startsWith("source:") ? "Layers" : "Laptop";
}

export function formatUsageWindowValue(
  window: UsageWindow,
  roundPercent = false,
): string {
  if (!window.cost) {
    const percent = roundPercent
      ? Math.round(window.usedPercent)
      : window.usedPercent;

    return `${percent}% used`;
  }

  return `${formatUsdCents(window.cost.usedUsdCents, true)} / ${formatUsdCents(window.cost.limitUsdCents, false)}`;
}

export function usageValueToneClass(
  usedPercent: number,
  variant: "settings" | "sidebar",
): string {
  if (usedPercent >= 95) {
    return variant === "settings"
      ? "text-destructive-text"
      : "text-destructive-text";
  }

  if (usedPercent >= 80) {
    return variant === "settings" ? "text-warning-text" : "text-warning-text";
  }

  return variant === "settings"
    ? "text-muted-foreground"
    : "text-sidebar-foreground";
}

export function UsageStateMessage({
  tone,
  variant,
  className,
  iconClassName,
  children,
}: {
  tone: UsageMessageTone;
  variant: "settings" | "sidebar";
  className?: string;
  iconClassName?: string;
  children: ReactNode;
}) {
  return (
    <p
      className={cn(
        "flex min-w-0 items-start",
        USAGE_MESSAGE_CLASS[variant][tone],
        className,
      )}
    >
      <Icon
        name={USAGE_STATE_ICON[tone]}
        aria-hidden="true"
        className={cn(
          "mt-0.5 shrink-0",
          tone === "loading" && "animate-spin",
          iconClassName,
        )}
      />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

export function groupUsageProviders(
  providers: readonly UsageProvider[],
): Map<string, UsageProvider[]> {
  const groups = new Map<string, UsageProvider[]>();

  for (const provider of providers) {
    if (provider.usage?.status === "not_installed") continue;
    const group = groups.get(provider.providerId);

    if (group) group.push(provider);
    else groups.set(provider.providerId, [provider]);
  }

  return groups;
}

export function resolveAccountUsageMessage(args: {
  account: UsageProvider;
  loading: boolean;
  unavailable: boolean;
  notReportedText: string;
}): UsageMessage | null {
  const { account, loading, unavailable, notReportedText } = args;
  const usage = account.usage;

  if (!usage) {
    if (loading) {
      return { text: usageFeedbackMessages.loading, tone: "loading" };
    }

    if (unavailable) {
      return { text: usageFeedbackMessages.unavailable, tone: "error" };
    }

    return { text: notReportedText, tone: "neutral" };
  }

  switch (usage.status) {
    case "ok":
      return currentUsageWindows(usage.windows).length === 0
        ? { text: emptyWindowsMessage(usage.windows), tone: "neutral" }
        : null;
    case "not_installed":
      return { text: "Not installed on this machine.", tone: "neutral" };
    case "unauthenticated":
      return { text: account.signInHint, tone: "warning" };
    case "expired":
      return { text: account.expiredHint, tone: "warning" };
    case "error":
      return { text: usage.message, tone: "error" };
    default:
      return null;
  }
}

export function UsageWindowBar({
  usedPercent,
  className,
  fillClassName,
}: {
  usedPercent: number;
  className?: string;
  fillClassName?: string;
}) {
  return (
    <span className={cn("overflow-hidden rounded-full", className)}>
      <span
        className={cn(
          "block h-full rounded-full",
          usageBarColorClass(usedPercent),
          fillClassName,
        )}
        style={{ width: `${Math.min(100, Math.max(usedPercent, 2))}%` }}
      />
    </span>
  );
}

export interface UsageSourceMenuOption {
  id: string;
  name: string;
  disabled?: boolean;
}

export function UsageSourceMenu({
  items,
  selectedId,
  onSelect,
  className,
  showOfflineLabel = false,
  radioMode = false,
}: {
  items: readonly UsageSourceMenuOption[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  className?: string;
  showOfflineLabel?: boolean;
  radioMode?: boolean;
}) {
  return (
    <DropdownMenuContent
      align="end"
      mobileTitle="Usage source"
      className={className}
    >
      {items.map((item) => {
        const isActive = item.id === selectedId;

        return (
          <DropdownMenuItem
            key={item.id}
            role={radioMode ? "menuitemradio" : undefined}
            aria-label={radioMode ? item.name : undefined}
            aria-checked={radioMode ? isActive : undefined}
            disabled={item.disabled}
            onSelect={() => onSelect(item.id)}
            className="flex items-center gap-2"
          >
            <Icon
              name={usageSourceIconName(item.id)}
              className="size-3.5 shrink-0"
            />
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            {showOfflineLabel && item.disabled ? (
              <span className="shrink-0 text-xs text-subtle-foreground">
                Offline
              </span>
            ) : null}
            {radioMode ? (
              <Icon
                name="Check"
                aria-hidden="true"
                className={cn(
                  "size-3.5 shrink-0",
                  isActive ? "opacity-100" : "opacity-0",
                )}
              />
            ) : isActive ? (
              <Icon name="Check" className="size-3.5 shrink-0" />
            ) : null}
          </DropdownMenuItem>
        );
      })}
    </DropdownMenuContent>
  );
}
