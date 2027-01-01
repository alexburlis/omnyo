import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { SidebarFooterCustomizeHeader } from "./SidebarFooterCustomizeHeader";
import { useSidebarFooterPreferences } from "./sidebarFooterPreferences";
import { defineSplit, SplitLoadFailure } from "@/lib/define-split";
import { whenCriticalLoadsSettled } from "@/lib/split-load";
import { whenForegroundThreadIdle } from "@/lib/foreground-thread-priority";
import type { SidebarFooterCustomizeProps } from "./SidebarFooterCustomize";

function FooterCustomizePlaceholder({
  onDone,
  retry,
}: SidebarFooterCustomizeProps & {
  retry?: () => void;
}) {
  const preferences = useSidebarFooterPreferences("sidebar");

  return (
    <div
      className="rounded-lg bg-sidebar-accent/40 py-1"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented) {
          event.preventDefault();
          onDone();
        }
      }}
    >
      <SidebarFooterCustomizeHeader onDone={onDone} autoFocus />
      {retry ? (
        <SplitLoadFailure retry={retry} />
      ) : (
        <div
          role="status"
          aria-label="Loading footer customization"
          className="space-y-1"
        >
          {preferences.items.map((item) => (
            <Skeleton key={item.key} className="h-10 w-full rounded-sm" />
          ))}
        </div>
      )}
    </div>
  );
}

export const LazySidebarFooterCustomize =
  defineSplit<SidebarFooterCustomizeProps>({
    id: "sidebar-footer-customize",
    load: () =>
      import("./SidebarFooterCustomize").then(
        (module) => module.SidebarFooterCustomize,
      ),
    loading: FooterCustomizePlaceholder,
    error: FooterCustomizePlaceholder,
  });

let footerCustomizePreloadScheduled = false;

function scheduleFooterCustomizePreload(): void {
  if (
    footerCustomizePreloadScheduled ||
    LazySidebarFooterCustomize.isLoaded() ||
    typeof requestAnimationFrame !== "function"
  ) {
    return;
  }

  footerCustomizePreloadScheduled = true;

  void whenCriticalLoadsSettled()
    .then(() => whenForegroundThreadIdle())
    .then(() => {
      footerCustomizePreloadScheduled = false;

      if (!LazySidebarFooterCustomize.isLoaded()) {
        void LazySidebarFooterCustomize.preloadWhenIdle();
      }
    });
}

scheduleFooterCustomizePreload();
