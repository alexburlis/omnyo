import { useMemo, type ReactNode } from "react";
import type { ComposerView } from "@omnyo/plugin-sdk";
import { COMPOSER_BANNER_GRID_CLASS } from "@/components/promptbox/ComposerBannerStack";
import { PromptStackCard } from "@/components/promptbox/banner/PromptStackCard";
import { useResolvedComposerBanners } from "./composer-slot-hooks";
import { PluginSlotMount } from "./PluginSlotMount";
import {
  composerScopeIdentity,
  PluginComposerViewProvider,
  useOptionalPluginComposerStaticView,
} from "./plugin-composer-host";

export function ComposerBannersSlot({
  view,
  children,
  ownerPlacement = "after",
  attachedToComposer = null,
  placement = "all",
}: {
  view?: ComposerView;
  children?: ReactNode;
  ownerPlacement?: "before" | "after";
  placement?: "all" | "stack" | "adjacent";
  attachedToComposer?: ReactNode;
}) {
  return view === undefined ? (
    <ComposerBannerRows
      ownerPlacement={ownerPlacement}
      placement={placement}
      attachedToComposer={attachedToComposer}
    >
      {children}
    </ComposerBannerRows>
  ) : (
    <PluginComposerViewProvider value={view}>
      <ComposerBannerRows
        ownerPlacement={ownerPlacement}
        placement={placement}
        attachedToComposer={attachedToComposer}
      >
        {children}
      </ComposerBannerRows>
    </PluginComposerViewProvider>
  );
}

function ComposerBannerRows({
  children,
  ownerPlacement,
  attachedToComposer,
  placement,
}: {
  children?: ReactNode;
  ownerPlacement: "before" | "after";
  placement: "all" | "stack" | "adjacent";
  attachedToComposer: ReactNode;
}) {
  const view = useOptionalPluginComposerStaticView();
  const banners = useResolvedComposerBanners(view?.scope.kind ?? null);

  const scopeKey =
    view === undefined ? null : composerScopeIdentity(view.scope);

  const { adjacentRows, defaultRows } = useMemo(() => {
    const rows = banners.map(({ key, pluginId, customizationId, banner }) => {
      const slotId = `${customizationId}/${banner.id}`;

      return {
        adjacent: banner.experimental_placement === "adjacent-to-composer",
        node: (
          <PluginSlotMount
            key={`${key}/${scopeKey ?? "unbound"}`}
            pluginId={pluginId}
            slotKind="composerBanner"
            slotId={slotId}
            crashFallback={<></>}
          >
            {banner.chrome === "bare" ? (
              <banner.component />
            ) : (
              <PromptStackCard ariaLabel={pluginId} className="empty:hidden">
                <banner.component />
              </PromptStackCard>
            )}
          </PluginSlotMount>
        ),
      };
    });

    return {
      adjacentRows: rows.filter((row) => row.adjacent).map((row) => row.node),
      defaultRows: rows.filter((row) => !row.adjacent).map((row) => row.node),
    };
  }, [banners, scopeKey]);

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
      {placement === "stack" || adjacentRows.length === 0 ? null : (
        <div
          data-composer-banner-row=""
          data-composer-banner-attached={
            placement === "adjacent" ? "" : undefined
          }
          className={`hidden has-[>[data-omnyo-plugin-root]>:not(:empty)]:grid ${COMPOSER_BANNER_GRID_CLASS}`}
        >
          {adjacentRows}
        </div>
      )}
    </>
  );
}
