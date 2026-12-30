import { useMemo, type ReactNode } from "react";
import type { ComposerView } from "@omnyo/plugin-sdk";
import { COMPOSER_BANNER_GRID_CLASS } from "@/components/promptbox/ComposerBannerStack";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import { ChildThreadStatus } from "@/components/promptbox/child-thread-activity";
import { useResolvedComposerBanners } from "./composer-slot-hooks";
import { PluginSlotMount } from "./PluginSlotMount";
import {
  composerScopeIdentity,
  PluginComposerViewProvider,
  useOptionalPluginComposerStaticView,
} from "./plugin-composer-host";

interface BannerProps {
  enabled?: boolean;
  children?: ReactNode;
  ownerPlacement?: "before" | "after";
  placement?: "all" | "stack" | "adjacent";
  attachedToComposer?: ReactNode;
}

export function ComposerBannersSlot({
  view,
  ...props
}: BannerProps & { view?: ComposerView }) {
  const rows = <ComposerBannerRows {...props} />;

  return view === undefined ? (
    rows
  ) : (
    <PluginComposerViewProvider value={view}>{rows}</PluginComposerViewProvider>
  );
}

function ComposerBannerRows({
  enabled = true,
  children,
  ownerPlacement = "after",
  attachedToComposer,
  placement = "all",
}: BannerProps) {
  const view = useOptionalPluginComposerStaticView();

  const banners = useResolvedComposerBanners(
    enabled ? (view?.scope.kind ?? null) : null,
  );

  const scopeKey =
    view === undefined ? "unbound" : composerScopeIdentity(view.scope);

  const { adjacentRows, defaultRows } = useMemo(() => {
    const adjacentRows: ReactNode[] = [];
    const defaultRows: ReactNode[] = [];

    for (const { key, pluginId, customizationId, banner } of banners) {
      const adjacent = banner.experimental_placement === "adjacent-to-composer";

      if (placement !== "all" && adjacent !== (placement === "adjacent"))
        continue;

      const rows = adjacent ? adjacentRows : defaultRows;

      const content = adjacent ? (
        <banner.component experimental_ChildThreadStatus={ChildThreadStatus} />
      ) : (
        <banner.component />
      );

      rows.push(
        <PluginSlotMount
          key={`${key}/${scopeKey}`}
          pluginId={pluginId}
          slotKind="composerBanner"
          slotId={`${customizationId}/${banner.id}`}
          crashFallback={<></>}
        >
          {banner.chrome === "bare" ? (
            content
          ) : (
            <PromptStackCard ariaLabel={pluginId} className="empty:hidden">
              {content}
            </PromptStackCard>
          )}
        </PluginSlotMount>,
      );
    }

    return { adjacentRows, defaultRows };
  }, [banners, placement, scopeKey]);

  return (
    <>
      {placement === "adjacent" ? null : (
        <>
          {ownerPlacement === "before" ? children : null}
          {defaultRows}
          {ownerPlacement === "after" ? children : null}
          {attachedToComposer}
        </>
      )}
      {adjacentRows.length === 0 ? null : (
        <div
          data-composer-banner-row=""
          data-composer-banner-attached={
            placement === "adjacent" ? "" : undefined
          }
          className={COMPOSER_BANNER_GRID_CLASS}
        >
          {adjacentRows}
        </div>
      )}
    </>
  );
}
