import { useEffect, useState } from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { MOTION_DURATION_MS } from "@omnyo/shared-ui/motion";
import { useIsPageRefreshing } from "@/lib/page-refresh-activity";
import { useDelayedBusyIndicator } from "./route-navigation-indicator";

function useMountedDelayedRefresh(isRefreshing: boolean): {
  mounted: boolean;
  visible: boolean;
} {
  const visible = useDelayedBusyIndicator(isRefreshing);
  const [mounted, setMounted] = useState(visible);

  if (visible && !mounted) {
    setMounted(true);
  }

  useEffect(() => {
    if (visible || !mounted) {
      return;
    }

    const unmountTimeout = window.setTimeout(
      () => setMounted(false),
      MOTION_DURATION_MS.fast,
    );

    return () => window.clearTimeout(unmountTimeout);
  }, [mounted, visible]);

  return { mounted, visible };
}

export function PageUpdatingBadge({
  className,
  label = "Updating",
}: {
  className?: string;
  label?: string;
}) {
  const isRefreshing = useIsPageRefreshing();
  const { mounted, visible } = useMountedDelayedRefresh(isRefreshing);

  if (!mounted) {
    return null;
  }

  return (
    <span
      data-testid="page-updating-badge"
      role={visible ? "status" : undefined}
      aria-live={visible ? "polite" : undefined}
      aria-label={visible ? label : undefined}
      aria-hidden={visible ? undefined : true}
      className={cn(
        "pointer-events-none inline-flex shrink-0 items-center gap-1.5 rounded-full border border-border-hairline bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-muted-foreground animate-in fade-in-0 duration-(--motion-duration-fast) transition-opacity",
        visible ? "opacity-100" : "opacity-0",
        className,
      )}
    >
      <Icon
        name="Spinner"
        aria-hidden
        className="size-3 shrink-0 animate-spin"
      />
      <span className="hidden @[360px]/page-header:inline">{label}</span>
    </span>
  );
}

export function PageUpdatingBar({
  className,
  label = "Updating page data",
}: {
  className?: string;
  label?: string;
}) {
  const isRefreshing = useIsPageRefreshing();
  const { mounted, visible } = useMountedDelayedRefresh(isRefreshing);

  if (!mounted) {
    return null;
  }

  return (
    <div
      data-testid="page-updating-bar"
      role={visible ? "progressbar" : undefined}
      aria-label={visible ? label : undefined}
      aria-hidden={visible ? undefined : true}
      className={cn(
        "pointer-events-none absolute inset-x-0 bottom-0 z-20 h-0.5 overflow-hidden bg-transparent animate-in fade-in-0 duration-(--motion-duration-fast) transition-opacity",
        visible ? "opacity-100" : "opacity-0",
        className,
      )}
    >
      <div className="h-full w-1/3 animate-indeterminate-progress rounded-full bg-muted-foreground/60" />
    </div>
  );
}
