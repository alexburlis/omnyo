import type { ReactNode } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { RouteAnchor } from "@/components/ui/app-route-anchor";
import { getSettingsRoutePath } from "@/lib/route-paths";

/**
 * iPhone metrics from the Pro design (pro-final/ios.html). These pages only
 * render inside the iPhone shell, so they use the native 34/17/15 ramp rather
 * than the desktop type tokens.
 */
const LARGE_TITLE_CLASS =
  "text-[34px] leading-[41px] font-bold tracking-[0.37px] text-foreground";

const SUBTITLE_CLASS = "text-[15px] leading-5 text-muted-foreground";

const SECTION_HEADER_CLASS =
  "flex items-baseline px-4 pt-3.5 pb-2 text-[15px] leading-5 font-semibold text-foreground";

const GROUP_CLASS = "overflow-hidden rounded-[26px] bg-card";

/**
 * The 44 pt glass circle and capsule of the iOS 26 navigation bar. The design's
 * `--ios-glass` token does not exist yet, so the fill is a translucent card.
 */
const GLASS_CLASS =
  "bg-card/70 shadow-sm ring-(length:--hairline) ring-border-hairline backdrop-blur-md backdrop-saturate-150";

export const NATIVE_SHELL_NAV_BUTTON_CLASS =
  "flex size-11 items-center justify-center rounded-full text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring";

/**
 * A tab root: a navigation bar with the account button (Settings) on the
 * leading edge and optional actions in a trailing glass capsule, then the large
 * title. Tab roots have no back button.
 */
export function NativeShellPage({
  title,
  subtitle,
  actions,
  testId,
  children,
}: {
  title: string;
  subtitle?: ReactNode;
  actions?: ReactNode;
  testId: string;
  children?: ReactNode;
}) {
  return (
    <div
      data-testid={testId}
      className="flex h-full min-h-0 w-full flex-col bg-background"
    >
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <nav className="flex h-12 items-center px-4" aria-label={title}>
          <RouteAnchor
            href={getSettingsRoutePath()}
            aria-label="Settings"
            className={cn(NATIVE_SHELL_NAV_BUTTON_CLASS, GLASS_CLASS)}
          >
            <Icon name="UserRound" className="size-[22px]" />
          </RouteAnchor>
          {actions === undefined ? null : (
            <div
              className={cn(
                "ml-auto flex h-11 items-center rounded-full px-1",
                GLASS_CLASS,
              )}
            >
              {actions}
            </div>
          )}
        </nav>
        <header className="px-5 pt-0.5 pb-2">
          <h1 className={LARGE_TITLE_CLASS}>{title}</h1>
          {subtitle === undefined ? null : (
            <p className={SUBTITLE_CLASS}>{subtitle}</p>
          )}
        </header>
        <div className="pb-6">{children}</div>
      </div>
    </div>
  );
}

export function NativeShellSection({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section className="px-4">
      <h2 className={SECTION_HEADER_CLASS}>
        <span className="min-w-0 truncate">{title}</span>
        {count === undefined ? null : (
          <span className="ml-auto font-normal text-muted-foreground tabular-nums">
            {count}
          </span>
        )}
      </h2>
      <div className={GROUP_CLASS}>{children}</div>
    </section>
  );
}

/**
 * A Mail-compact row: 12 px unread gutter, 22 px leading glyph, a 17 pt title
 * and a 15 pt secondary line. The separator is inset to the text column.
 */
export function NativeShellRow({
  href,
  leading,
  title,
  detail,
  unread = false,
  isFirst,
}: {
  href: string;
  leading: ReactNode;
  title: string;
  detail: string | null;
  unread?: boolean;
  isFirst: boolean;
}) {
  return (
    <RouteAnchor
      href={href}
      className="flex min-h-11 items-start gap-0 pl-2 text-foreground no-underline outline-none focus-visible:bg-accent"
    >
      <span className="flex h-[22px] w-3 shrink-0 items-center justify-center self-start mt-[11px] mr-1">
        {unread ? (
          <span
            aria-label="Unread"
            role="img"
            className="size-2.5 rounded-full bg-system-accent-text"
          />
        ) : null}
      </span>
      <span className="mt-[11px] mr-2.5 flex size-[22px] shrink-0 items-center justify-center">
        {leading}
      </span>
      <span
        className={cn(
          "flex min-w-0 flex-1 flex-col py-[11px] pr-4",
          !isFirst && "border-t-(length:--hairline) border-border-hairline",
        )}
      >
        <span
          className={cn(
            "truncate text-[17px] leading-[22px]",
            unread && "font-semibold",
          )}
        >
          {title}
        </span>
        {detail === null ? null : (
          <span className="truncate text-[15px] leading-5 text-muted-foreground">
            {detail}
          </span>
        )}
      </span>
    </RouteAnchor>
  );
}
