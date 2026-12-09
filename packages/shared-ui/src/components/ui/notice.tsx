import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Icon, type IconName } from "./icon";
import type { StatusTone } from "./status-row";

const NOTICE_FRAME_CLASS: Record<StatusTone, string> = {
  error: "border-destructive/25 bg-destructive/8",
  warning: "border-warning/30 bg-warning/10",
  success: "border-success/25 bg-success/8",
  active: "border-success/25 bg-success/8",
  pending: "border-border bg-surface-raised-solid",
  neutral: "border-border bg-surface-raised-solid",
};

const NOTICE_ACCENT_CLASS: Record<StatusTone, string> = {
  error: "text-destructive-text",
  warning: "text-warning-text",
  success: "text-success-foreground",
  active: "text-success-foreground",
  pending: "text-muted-foreground",
  neutral: "text-muted-foreground",
};

const NOTICE_TITLE_CLASS: Record<StatusTone, string> = {
  ...NOTICE_ACCENT_CLASS,
  pending: "text-foreground",
  neutral: "text-foreground",
};

const NOTICE_DEFAULT_ICON: Record<StatusTone, IconName> = {
  error: "AlertCircle",
  warning: "AlertTriangle",
  success: "CircleCheck",
  active: "CircleCheck",
  pending: "Info",
  neutral: "Info",
};

export const NOTICE_ROW_HEIGHT = 32;

export type NoticeProps = Omit<
  ComponentPropsWithoutRef<"section">,
  "children"
> & {
  tone?: StatusTone;
  variant?: "framed" | "bare";
  icon?: IconName | null;
  heading?: ReactNode;
  children?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
};

/** One-row status banner: tone icon, bold heading and message on one line, actions on the right; wraps only when the text needs it. `bare` drops the frame for a notice inside a surface that already has chrome. */
export function Notice({
  tone = "neutral",
  variant = "framed",
  icon,
  heading,
  children,
  meta,
  actions,
  footer,
  className,
  ...props
}: NoticeProps) {
  const iconName = icon === undefined ? NOTICE_DEFAULT_ICON[tone] : icon;

  return (
    <section
      data-notice-tone={tone}
      data-notice-variant={variant}
      className={cn(
        "flex min-w-0 flex-wrap items-start gap-x-2 gap-y-1 text-xs leading-5 text-foreground [overflow-wrap:anywhere]",
        variant === "framed" &&
          cn("rounded-xl border px-2.5 py-1.5", NOTICE_FRAME_CLASS[tone]),
        className,
      )}
      {...props}
    >
      <div className="flex min-w-[min(100%,14rem)] flex-1 items-start gap-2">
        {iconName === null ? null : (
          <Icon
            name={iconName}
            className={cn(
              "mt-[3px] size-3.5 shrink-0",
              NOTICE_ACCENT_CLASS[tone],
            )}
            aria-hidden="true"
          />
        )}
        <div className="min-w-0 flex-1">
          {heading === undefined || heading === null ? null : (
            <>
              <span
                className={cn("mr-0.5 font-medium", NOTICE_TITLE_CLASS[tone])}
              >
                {heading}
              </span>{" "}
            </>
          )}
          {children}
          {meta === undefined || meta === null ? null : (
            <>
              {" "}
              <span className="ml-0.5 text-muted-foreground">{meta}</span>
            </>
          )}
        </div>
      </div>
      {actions === undefined || actions === null ? null : (
        <div className="ml-auto flex shrink-0 flex-wrap items-center justify-end gap-1">
          {actions}
        </div>
      )}
      {footer === undefined || footer === null ? null : (
        <div className="basis-full">{footer}</div>
      )}
    </section>
  );
}
