import type { ComponentPropsWithoutRef, ReactNode } from "react";
import { cn } from "../../lib/utils";
import { Icon, type IconName } from "./icon";
import { StatusDot, type StatusTone } from "./status-dot";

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

/** `active` and `pending` have no icon: they keep the dot a status row gives them. */
const NOTICE_DEFAULT_ICON: Record<StatusTone, IconName | null> = {
  error: "AlertCircle",
  warning: "AlertTriangle",
  success: "CircleCheck",
  active: null,
  pending: null,
  neutral: "Info",
};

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

/** One-row status banner: tone mark, bold heading and message on one line, actions on the right. Actions float after the text, so they share its last line when it has room and drop to their own right-aligned row only when it does not. On touch, action buttons draw at 28 px with a 36 px hit area so they stay centered on the text line. `bare` drops the frame for a notice inside a surface that already has chrome. */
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
      {iconName !== null ? (
        <Icon
          name={iconName}
          className={cn(
            "mt-[3px] size-3.5 shrink-0",
            NOTICE_ACCENT_CLASS[tone],
          )}
          aria-hidden="true"
        />
      ) : icon === undefined ? (
        <span className="flex h-5 w-3.5 shrink-0 items-center justify-center">
          <StatusDot tone={tone} />
        </span>
      ) : null}
      <div
        className={cn(
          "flow-root min-w-0 flex-1",
          actions !== undefined && actions !== null && "pointer-coarse:pb-1",
        )}
      >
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
            <span data-notice-meta="" className="ml-0.5 text-muted-foreground">
              {meta}
            </span>
          </>
        )}
        {actions === undefined || actions === null ? null : (
          <div
            data-notice-actions=""
            className={cn(
              "float-right ml-1.5 flex max-w-full flex-wrap items-center justify-end gap-1",
              "pointer-coarse:-mt-0.5 pointer-coarse:-mb-1.5 [&_:is(button,a)]:pointer-coarse:h-7 [&_:is(button,a)]:pointer-coarse:px-2.5 [&_:is(button,a)]:relative [&_:is(button,a)]:pointer-coarse:before:absolute [&_:is(button,a)]:pointer-coarse:before:inset-x-0 [&_:is(button,a)]:pointer-coarse:before:-inset-y-1",
            )}
          >
            {actions}
          </div>
        )}
      </div>
      {footer === undefined || footer === null ? null : (
        <div className="basis-full">{footer}</div>
      )}
    </section>
  );
}
