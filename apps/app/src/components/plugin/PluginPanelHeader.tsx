import { PaneScopeChip } from "@/components/layout/PaneScopeChip";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  PaneHeaderContextMenu,
  PaneHeaderControls,
} from "@/views/thread-detail/PaneHeaderContextMenu";
import { PaneTabStrip } from "@/views/thread-detail/PaneTabStrip";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Component, type ReactNode } from "react";
import type { PluginNavPanelChrome } from "@/lib/plugin-nav-panel-chrome";
import type { PluginNavPanelSlot } from "@/lib/plugin-slots";
import { usePluginCss } from "@/lib/plugin-css";
import { PluginItemIcon } from "./PluginIcon";
import { PluginContext } from "./plugin-context";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import { getPluginPagePanelStateId } from "./plugin-page-panel-state";
import { CONTEXT_INACTIVE_TEXT_CLASS } from "@omnyo/shared-ui/context-selection";
import { AppPageHeader } from "@/components/layout/AppPageHeader";
import { PluginPageFocusButton } from "@/components/layout/PluginPageFocusButton";

class HeaderContentBoundary extends Component<
  { pluginId: string; children: ReactNode },
  { crashed: boolean }
> {
  override state = { crashed: false };

  static getDerivedStateFromError(): { crashed: boolean } {
    return { crashed: true };
  }

  override componentDidCatch(error: Error): void {
    console.warn(
      `[plugin:${this.props.pluginId}] navPanel headerContent crashed and is hidden: ${error.message}`,
    );
  }

  override render(): ReactNode {
    return this.state.crashed ? null : this.props.children;
  }
}

export function PluginPanelHeaderCenter({
  chrome,
}: {
  chrome: Pick<PluginNavPanelChrome, "pluginId" | "icon" | "title"> &
    Partial<Pick<PluginNavPanelChrome, "id">>;
}) {
  const pane = useOptionalPaneContext();
  const split = pane?.isSplitPane === true;
  const key = `${chrome.pluginId}/${chrome.id ?? ""}`;

  const space = split
    ? {
        "team-chat/chat": { label: "Team", icon: "MessageSquare" },
        "tasks/tasks": { label: "Work", icon: "ListTodo" },
        "canvas/project-canvas": { label: "Canvas", icon: "GridView" },
      }[key]
    : undefined;

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2">
      {space ? (
        <Icon
          name={space.icon}
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden="true"
        />
      ) : (
        <PluginItemIcon
          pluginId={chrome.pluginId}
          icon={chrome.icon}
          className="text-muted-foreground"
        />
      )}
      <p
        className={cn(
          "min-w-0 truncate text-[13.5px] font-semibold transition-colors",
          pane?.isSplitPane && !pane.isFocused && CONTEXT_INACTIVE_TEXT_CLASS,
        )}
      >
        {space?.label ?? chrome.title}
      </p>
      {split ? (
        <span className="min-w-0 shrink">
          <PaneScopeChip />
        </span>
      ) : null}
    </div>
  );
}

function PluginPanelHeaderContent({
  panel,
  subPath,
}: {
  panel: PluginNavPanelSlot;
  subPath: string;
}) {
  const HeaderContent = panel.headerContent;
  usePluginCss(HeaderContent === undefined ? null : panel.pluginId);

  if (HeaderContent === undefined) return null;

  return (
    <HeaderContentBoundary
      key={`${panel.pluginId}/${panel.id}/${panel.generation}`}
      pluginId={panel.pluginId}
    >
      <PluginContext.Provider value={panel.pluginId}>
        <div
          data-omnyo-plugin-root=""
          data-omnyo-plugin={panel.pluginId}
          className="flex shrink-0 items-center gap-2"
        >
          <HeaderContent subPath={subPath} />
        </div>
      </PluginContext.Provider>
    </HeaderContentBoundary>
  );
}

export function PluginPanelHeaderActions({
  panel,
  paneId,
  subPath,
  paneActions,
}: {
  panel: PluginNavPanelSlot;
  paneId?: string;
  subPath: string;
  paneActions?: ReactNode;
}) {
  const paneContext = useOptionalPaneContext();

  const panelStateId = getPluginPagePanelStateId({
    panelPath: panel.path,
    paneId: paneId ?? paneContext?.paneId,
    pluginId: panel.pluginId,
  });

  return (
    <div className="flex shrink-0 items-center gap-0.5">
      <PluginPanelHeaderContent panel={panel} subPath={subPath} />
      {paneActions}
      <div data-plugin-right-panel-toggle-portal={panelStateId} />
    </div>
  );
}

export function PluginPanelPageHeader({
  center,
  panel,
  paneActions,
  paneId,
  subPath,
}: {
  center: ReactNode;
  panel: PluginNavPanelSlot | undefined;
  paneActions?: ReactNode;
  paneId?: string;
  subPath: string;
}) {
  const pane = useOptionalPaneContext();
  const isCompactViewport = useIsCompactViewport();
  const hasMultipleTabs = !isCompactViewport && (pane?.tabs?.length ?? 0) >= 2;

  const pageActions = (
    <div
      className="flex shrink-0 items-center gap-0.5"
      data-thread-header-pane-actions=""
    >
      {hasMultipleTabs ? null : <PluginPageFocusButton />}
      {pane !== null && !isCompactViewport ? (
        <PaneHeaderControls closeIconName="ClosePluginPane" />
      ) : (
        paneActions
      )}
    </div>
  );

  return (
    <AppPageHeader
      center={
        hasMultipleTabs ? (
          <PaneTabStrip />
        ) : (
          <PaneHeaderContextMenu
            label="Panel options"
            shouldOpen={(event) =>
              isContainerContextMenuTarget(
                event.target,
                'button, a, [role="button"], [role="link"], [data-pane-scope-chip]',
              )
            }
          >
            <div className="relative flex min-w-0 flex-1 items-center">
              {center}
            </div>
          </PaneHeaderContextMenu>
        )
      }
      actions={
        panel === undefined || hasMultipleTabs ? (
          pageActions
        ) : (
          <PluginPanelHeaderActions
            panel={panel}
            paneId={paneId}
            subPath={subPath}
            paneActions={pageActions}
          />
        )
      }
    />
  );
}
