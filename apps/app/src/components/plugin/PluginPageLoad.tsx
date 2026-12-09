import type { ReactNode } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { InitialLoadSurface } from "@/components/thread/ThreadInitialLoad";
import { PageUpdatingBar } from "@/components/ui/page-updating-indicator";
import {
  PageRefreshActivityProvider,
  usePageRefreshActivity,
} from "@/lib/page-refresh-activity";
import { isPluginCssLoading } from "@/lib/plugin-css";

export function PluginPanelLoading() {
  return <PanelLoadingSkeleton inline={false} />;
}

/**
 * `inline` drops the page-level inset for a panel rendered inside a column
 * that already supplies its own padding, such as an onboarding step.
 */
function PanelLoadingSkeleton({ inline }: { inline: boolean }) {
  return (
    <div
      role="status"
      aria-label="Loading plugin panel"
      aria-busy="true"
      className={cn(
        "flex h-full min-h-0 w-full flex-1 flex-col gap-4 overflow-hidden",
        !inline && "p-4 md:p-5",
      )}
    >
      <div
        aria-hidden="true"
        className="flex items-center gap-2 border-b border-border-hairline pb-3"
      >
        <Skeleton className="size-5 shrink-0" />
        <Skeleton className="h-3.5 w-32 max-w-full" />
        <Skeleton className="ml-auto h-6 w-14 shrink-0" />
      </div>
      <div
        aria-hidden="true"
        className="w-full max-w-2xl divide-y divide-border-hairline"
      >
        {["w-2/3", "w-1/2", "w-3/5"].map((width) => (
          <div key={width} className="flex items-center gap-3 py-3">
            <Skeleton className="size-8 shrink-0" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className={cn("h-3", width)} />
              <Skeleton className="h-2 w-1/3" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function PluginPageLoad({
  children,
  inline = false,
  pluginIds,
}: {
  children: ReactNode;
  inline?: boolean;
  pluginId?: string | null;
  pluginIds?: readonly string[];
}) {
  const outerActivity = usePageRefreshActivity();

  const cssPending = pluginIds?.some((id) => isPluginCssLoading(id)) ?? false;

  const surface = (
    <InitialLoadSurface
      fallback={<PanelLoadingSkeleton inline={inline} />}
      initiallyReady={!cssPending}
      blocksData={false}
    >
      {outerActivity ? null : <PageUpdatingBar className="top-0 bottom-auto" />}
      {children}
    </InitialLoadSurface>
  );

  if (outerActivity !== null) {
    return surface;
  }

  return <PageRefreshActivityProvider>{surface}</PageRefreshActivityProvider>;
}
