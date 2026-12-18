import { createContext, useContext, type ReactNode } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { SIDEBAR_FOOTER_ACTION_CLASS } from "@omnyo/shared-ui/sidebar-row-classes";
import { PluginSidebarFooterItems } from "@/components/plugin/PluginSidebarFooterItems";
import { SidebarMenu, useCloseMobileSidebar } from "@/components/ui/sidebar.js";
import { useTeamMe } from "@/lib/team";
import { RailAccountButton } from "./RailAccountButton";
import {
  useSidebarFooterBuiltInActions,
  useSidebarFooterState,
} from "./SidebarFooterState";
import { SidebarPluginAttentionGlyph } from "./SidebarPluginAttentionGlyph";
import { SidebarUpdatesBadge } from "./SidebarUpdatesBadge";

/**
 * The phone drawer keeps several lists mounted but shows one. Only the visible
 * list's header receives these controls, so their ids stay unique.
 */
const SidebarHeaderActionsContext = createContext<ReactNode>(null);

export const SidebarHeaderActionsProvider =
  SidebarHeaderActionsContext.Provider;

export function useSidebarHeaderActions(): ReactNode {
  return useContext(SidebarHeaderActionsContext);
}

/** Update, machine and plugin notices, the "…" menu and the account. */
export function SidebarHeaderActions({
  isSettingsActive,
  settingsToggleRoutePath,
}: {
  isSettingsActive: boolean;
  settingsToggleRoutePath: string;
}) {
  const closeOnMobile = useCloseMobileSidebar();

  const { disclosure, isCustomizing, startCustomizing } =
    useSidebarFooterState();

  const builtInActions = useSidebarFooterBuiltInActions(closeOnMobile);
  const isOwner = useTeamMe().data?.role === "owner";

  return (
    <div
      data-sidebar-header-actions=""
      className="flex shrink-0 items-center gap-0.5"
    >
      <SidebarMenu
        aria-label="Sidebar actions"
        className={cn(
          "w-auto shrink-0 flex-row items-center gap-0",
          isCustomizing && "hidden",
        )}
      >
        {isOwner ? (
          <>
            <SidebarPluginAttentionGlyph
              className={SIDEBAR_FOOTER_ACTION_CLASS}
              onNavigate={closeOnMobile}
            />
            <SidebarUpdatesBadge onNavigate={closeOnMobile} />
          </>
        ) : null}
        <PluginSidebarFooterItems
          onCustomize={startCustomizing}
          activeDisclosureKey={disclosure.activeKey}
          onDisclosureCommand={disclosure.handleCommand}
          onNavigate={closeOnMobile}
          builtInActions={builtInActions}
        />
      </SidebarMenu>
      <RailAccountButton
        isSettingsActive={isSettingsActive}
        settingsToggleRoutePath={settingsToggleRoutePath}
        hasUpdatesButton={isOwner}
      />
    </div>
  );
}
