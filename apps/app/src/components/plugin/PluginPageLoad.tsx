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
      <Skeleton className="h-5 w-36 max-w-full shrink-0" />
      <Skeleton className="h-9 max-w-2xl shrink-0" />
      <Skeleton className="h-20 shrink-0" />
    </div>
  );
}

export function PluginPageLoad({
  children,
  inline = false,
  pluginId,
  pluginIds,
}: {
  children: ReactNode;
  inline?: boolean;
  pluginId?: string | null;
  pluginIds?: readonly string[];
}) {
  const outerActivity = usePageRefreshActivity();

  const cssPending =
    (pluginId != null && isPluginCssLoading(pluginId)) ||
    (pluginIds?.some((id) => isPluginCssLoading(id)) ?? false);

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
