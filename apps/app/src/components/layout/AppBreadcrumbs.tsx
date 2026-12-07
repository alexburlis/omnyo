import { Link, useNavigate } from "react-router-dom";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import {
  copyRouteLinkToClipboard,
  copyToClipboardWithToast,
} from "@/lib/clipboard";
import { MACOS_WINDOW_NO_DRAG_CLASS } from "@/lib/omnyo-desktop";

interface AppBreadcrumbSegment {
  label: string;
  to?: string;
}

export function AppBreadcrumbs({
  breadcrumbs,
  usesDesktopChrome,
}: {
  breadcrumbs: readonly AppBreadcrumbSegment[];
  usesDesktopChrome: boolean;
}) {
  const navigate = useNavigate();

  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
        {breadcrumbs.map((segment, index) => {
          const isLast = index === breadcrumbs.length - 1;

          return (
            <li
              key={`${segment.label}-${index}`}
              className="flex min-w-0 items-center gap-1.5"
            >
              {index > 0 ? (
                <Icon
                  name="ChevronRight"
                  className="size-3.5 shrink-0 text-subtle-foreground"
                />
              ) : null}
              {!isLast && segment.to ? (
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <Link
                      to={segment.to}
                      className={cn(
                        "-mx-2 inline-flex min-h-7 shrink-0 cursor-pointer items-center rounded-md px-2 text-muted-foreground transition-colors hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                        usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
                      )}
                    >
                      {segment.label}
                    </Link>
                  </ContextMenuTrigger>
                  <ContextMenuContent
                    size="compact"
                    aria-label={truncateMenuLabel(`${segment.label} options`)}
                  >
                    <ContextMenuItem
                      onSelect={() => {
                        if (segment.to) void navigate(segment.to);
                      }}
                    >
                      <Icon name="ArrowUpRight" aria-hidden="true" />
                      Open
                    </ContextMenuItem>
                    <ContextMenuItem
                      onSelect={() => {
                        if (segment.to) copyRouteLinkToClipboard(segment.to);
                      }}
                    >
                      <Icon name="Link" aria-hidden="true" />
                      Copy link
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              ) : (
                <ContextMenu>
                  <ContextMenuTrigger asChild>
                    <span
                      aria-current={isLast ? "page" : undefined}
                      className={
                        isLast
                          ? "min-w-0 truncate"
                          : "shrink-0 text-muted-foreground"
                      }
                    >
                      {segment.label}
                    </span>
                  </ContextMenuTrigger>
                  <ContextMenuContent
                    size="compact"
                    aria-label={truncateMenuLabel(`${segment.label} options`)}
                  >
                    <ContextMenuItem
                      onSelect={() => {
                        void copyToClipboardWithToast(segment.label, {
                          successMessage: "Copied page title",
                        });
                      }}
                    >
                      <Icon name="Copy" aria-hidden="true" />
                      Copy page title
                    </ContextMenuItem>
                    <ContextMenuItem
                      onSelect={() => {
                        copyRouteLinkToClipboard(
                          segment.to ??
                            `${window.location.pathname}${window.location.search}${window.location.hash}`,
                        );
                      }}
                    >
                      <Icon name="Link" aria-hidden="true" />
                      Copy link
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
