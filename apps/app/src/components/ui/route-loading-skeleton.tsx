import { HEADER_SEAM_CLASS } from "@/components/layout/AppPageHeader";
import { CHROME_ROW_CLASS } from "@/lib/omnyo-desktop";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useEffect, type ReactNode } from "react";

interface RouteLoadingSkeletonProps {
  children?: ReactNode;
  className?: string;
  maxWidthClassName?: string;
  isBoundedPane: boolean;
  showHeader?: boolean;
  chat?: boolean;
}

let mountedRouteLoadingSkeletons = 0;

export function isRouteLoadingSkeletonMounted(): boolean {
  return mountedRouteLoadingSkeletons > 0;
}

const SHELL_CLASS = "flex h-full min-h-0 flex-1 flex-col overflow-hidden";

const STANDALONE_SHELL_BLEED_CLASS =
  "-mx-4 -mb-4 -mt-4 md:-mx-5 md:-mb-5 md:-mt-5";

export function RouteLoadingHeader({
  isBoundedPane,
  chat,
}: Pick<RouteLoadingSkeletonProps, "isBoundedPane" | "chat">) {
  const isCompactViewport = useIsCompactViewport();

  return (
    <div
      data-chat-header={chat ? "" : undefined}
      className={cn(
        CHROME_ROW_CLASS,
        chat && !isCompactViewport && "chat-page-header",
        isCompactViewport && HEADER_SEAM_CLASS,
        "shrink-0 gap-2",
        isBoundedPane
          ? "px-4"
          : isCompactViewport
            ? "px-3 pl-12 [html[data-native-tab-leading=pair]_&]:pl-[88px]"
            : "px-4",
      )}
    >
      <Skeleton className="h-4 w-40 max-w-[50%]" />
    </div>
  );
}

export function RouteLoadingSkeleton({
  children,
  className,
  isBoundedPane,
  maxWidthClassName = "max-w-[760px]",
  showHeader,
  chat,
}: RouteLoadingSkeletonProps) {
  const isCompactViewport = useIsCompactViewport();
  const hasHeaderRow = showHeader ?? (isBoundedPane || isCompactViewport);

  useEffect(() => {
    mountedRouteLoadingSkeletons += 1;

    return () => {
      mountedRouteLoadingSkeletons -= 1;
    };
  }, []);

  return (
    <div
      className={cn(
        SHELL_CLASS,
        !isBoundedPane && STANDALONE_SHELL_BLEED_CLASS,
        className,
      )}
      role="status"
      aria-busy="true"
      aria-label="Loading"
      data-testid="route-loading-skeleton"
    >
      {hasHeaderRow ? (
        <RouteLoadingHeader isBoundedPane={isBoundedPane} chat={chat} />
      ) : null}
      <div
        className={cn(
          "mx-auto flex min-h-0 w-full flex-1 flex-col overflow-hidden px-4 max-md:px-3",
          maxWidthClassName,
        )}
      >
        {children}
      </div>
      <div
        className={cn(
          "mx-auto w-full shrink-0 px-4 max-md:px-3 pb-4 max-md:pb-(--omnyo-compact-composer-pb,0.5rem)",
          maxWidthClassName,
        )}
      >
        <Skeleton className="thread-composer-placeholder w-full rounded-2xl" />
      </div>
    </div>
  );
}
