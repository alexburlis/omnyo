import type { AriaRole, ReactNode } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { ErrorDetail } from "@/components/ui/error-detail";

type PluginBannerTone = "destructive" | "warning" | "muted";

const TONE_ICON: Record<PluginBannerTone, string> = {
  destructive: "text-destructive-text",
  warning: "text-warning-text",
  muted: "text-muted-foreground",
};

export function PluginBannerBar({
  tone,
  icon,
  title,
  detail,
  errorText,
  action,
  separator = true,
  role,
}: {
  tone: PluginBannerTone;
  icon: IconName;
  title: ReactNode;
  detail?: ReactNode;
  /** The real error text, shown in full beneath the headline. */
  errorText?: string | null;
  action?: ReactNode;
  separator?: boolean;
  role?: AriaRole;
}) {
  return (
    <div
      role={role}
      className={cn(
        "@container border-t border-border bg-surface-recessed/55 not-first:border-t-0",
        separator && "border-b",
      )}
    >
      <div className="mx-auto flex w-full min-w-0 max-w-5xl items-start gap-2 px-4 py-1.5 @md:px-5">
        <Icon
          name={icon}
          className={cn("mt-[3px] size-3.5 shrink-0", TONE_ICON[tone])}
          aria-hidden
        />
        <div className="min-w-0 flex-1">
          <p className="flow-root text-xs leading-5 text-muted-foreground">
            <span className="font-medium text-foreground">{title}</span>
            {detail === null || detail === undefined ? null : (
              <>
                {": "}
                {detail}
              </>
            )}
            {action ? (
              <span className="float-right ml-3 flex items-center">
                {action}
              </span>
            ) : null}
          </p>
          {errorText === undefined || errorText === null ? null : (
            <ErrorDetail text={errorText} className="mt-1 mb-0.5" />
          )}
        </div>
      </div>
    </div>
  );
}

export function PluginBannerOpenButton({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <Button type="button" variant="soft" size="xs" onClick={onClick}>
      {label}
      <Icon name="ChevronRight" aria-hidden />
    </Button>
  );
}
