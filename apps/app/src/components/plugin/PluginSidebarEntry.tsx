import { memo } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { ExperimentalSidebarEntryStatus } from "@omnyo/plugin-sdk/app";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@omnyo/shared-ui/icon";
import { copyRouteLinkToClipboard } from "@/lib/clipboard";
import { composeEventHandlers } from "@/lib/route-intent-preload";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { PROJECT_LIST_ACTION_BUTTON_CLASS } from "@omnyo/shared-ui/sidebar-row-classes";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  useOpenBesideLabel,
  usePaneContentSplitDrag,
} from "@/components/sidebar/usePaneContentSplitDrag";
import { useCloseMobileSidebar } from "@/components/ui/sidebar.js";
import {
  usePluginSlots,
  type ExperimentalSidebarEntrySlot,
  type PluginNavPanelSlot,
} from "@/lib/plugin-slots";
import { getPluginPanelRouteIntent } from "@/lib/route-intent-preload";
import {
  getPluginDetailRoutePath,
  getPluginPanelRoutePath,
} from "@/lib/route-paths";
import { PluginIcon } from "./PluginIcon";
import { PluginSlotMount } from "./PluginSlotMount";

const IDLE_STATUS: ExperimentalSidebarEntryStatus = {
  dot: null,
  tooltip: null,
  state: null,
};

export function resolveSidebarEntry(
  sidebarEntries: readonly ExperimentalSidebarEntrySlot[],
  navPanels: readonly PluginNavPanelSlot[],
): { entry: ExperimentalSidebarEntrySlot; panel: PluginNavPanelSlot } | null {
  for (const entry of sidebarEntries) {
    const panel = navPanels.find(
      (candidate) =>
        candidate.pluginId === entry.pluginId && candidate.id === entry.panel,
    );

    if (panel !== undefined) return { entry, panel };
  }

  return null;
}

function SidebarEntryRow({
  entry,
  panelPath,
  to,
  status,
}: {
  entry: ExperimentalSidebarEntrySlot;
  panelPath: string;
  to: string;
  status: ExperimentalSidebarEntryStatus | null;
}) {
  const closeOnMobile = useCloseMobileSidebar();
  const location = useLocation();
  const navigate = useNavigate();
  const isCompactViewport = useIsCompactViewport();
  const besideLabel = useOpenBesideLabel();

  const split = usePaneContentSplitDrag({
    content: {
      kind: "plugin-panel",
      pluginId: entry.pluginId,
      panelPath,
      subPath: "",
    },
    enabled: true,
    label: entry.title,
    onNavigate: closeOnMobile,
  });

  const intent = getPluginPanelRouteIntent(entry.pluginId);

  const active =
    location.pathname === to || location.pathname.startsWith(`${to}/`);

  const current = status ?? IDLE_STATUS;
  const tooltip = current.tooltip ?? entry.tooltip;
  const lit = current.dot !== null && current.state !== "error";

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <span className="flex w-full">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                asChild
                size="sm"
                variant="ghost"
                className={cn(
                  PROJECT_LIST_ACTION_BUTTON_CLASS,
                  "w-full",
                  lit && "pr-2",
                  active && "bg-sidebar-accent text-sidebar-foreground",
                )}
              >
                <Link
                  to={to}
                  onPointerEnter={intent.onPointerEnter}
                  onFocus={intent.onFocus}
                  onPointerDown={composeEventHandlers(
                    split.onPointerDown,
                    intent.onPointerDown,
                  )}
                  onClick={(event) => {
                    if ((event.metaKey || event.ctrlKey) && !isCompactViewport) {
                      event.preventDefault();
                      split.openInSplit();

                      return;
                    }

                    closeOnMobile();
                  }}
                  aria-current={active ? "page" : undefined}
                  aria-label={`${entry.title}. ${tooltip}`}
                  data-testid="sidebar-entry"
                  data-sidebar-entry={`${entry.pluginId}/${entry.id}`}
                >
                  <PluginIcon pluginId={entry.pluginId} icon={entry.icon} />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-left",
                      lit && "font-medium",
                    )}
                  >
                    {entry.title}
                  </span>
                  {current.state === "paused" ? (
                    <span className="shrink-0 text-muted-foreground">Paused</span>
                  ) : null}
                  {current.state === "error" ? (
                    <span
                      data-testid="sidebar-entry-error"
                      className="shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    >
                      !
                    </span>
                  ) : lit ? (
                    <span
                      data-testid="sidebar-entry-dot"
                      data-tone={current.dot}
                      aria-hidden="true"
                      className={cn(
                        "size-2 shrink-0 rounded-full max-md:pointer-coarse:size-2.5",
                        current.dot === "failed"
                          ? "bg-destructive"
                          : "bg-attention",
                      )}
                    />
                  ) : null}
                </Link>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">{tooltip}</TooltipContent>
          </Tooltip>
        </span>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(`${entry.title} options`)}
      >
        <ContextMenuItem
          onSelect={() => {
            closeOnMobile();
            void navigate(to);
          }}
        >
          <Icon name="ArrowUpRight" aria-hidden="true" />
          Open
        </ContextMenuItem>
        {!isCompactViewport ? (
          <ContextMenuItem onSelect={() => split.openInSplit()}>
            <Icon name="Columns2" aria-hidden="true" />
            {besideLabel}
          </ContextMenuItem>
        ) : null}
        <ContextMenuSeparator />
        <ContextMenuItem
          onSelect={() => copyRouteLinkToClipboard(to)}
        >
          <Icon name="Link2" aria-hidden="true" />
          Copy link
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            closeOnMobile();
            void navigate(
              getPluginDetailRoutePath({ pluginId: entry.pluginId }),
            );
          }}
        >
          <Icon name="Info" aria-hidden="true" />
          Plugin details
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

function SidebarEntryStatusRow({
  entry,
  panelPath,
  to,
}: {
  entry: ExperimentalSidebarEntrySlot;
  panelPath: string;
  to: string;
}) {
  const status =
    entry.useStatus === undefined ? IDLE_STATUS : entry.useStatus();

  return (
    <SidebarEntryRow entry={entry} panelPath={panelPath} to={to} status={status} />
  );
}

export const PluginSidebarEntry = memo(function PluginSidebarEntry() {
  const { sidebarEntries, navPanels } = usePluginSlots();
  const resolved = resolveSidebarEntry(sidebarEntries, navPanels);

  if (resolved === null) return null;
  const { entry, panel } = resolved;

  const to = getPluginPanelRoutePath({
    pluginId: panel.pluginId,
    path: panel.path,
  });

  return (
    <div className="px-2 pb-1">
      <PluginSlotMount
        key={`${entry.pluginId}/${entry.id}/${entry.generation}`}
        pluginId={entry.pluginId}
        slotKind="sidebarEntry"
        slotId={entry.id}
        crashFallback={
          <SidebarEntryRow
            entry={entry}
            panelPath={panel.path}
            to={to}
            status={{
              dot: null,
              tooltip: `${entry.title} isn't responding`,
              state: "error",
            }}
          />
        }
      >
        <SidebarEntryStatusRow entry={entry} panelPath={panel.path} to={to} />
      </PluginSlotMount>
    </div>
  );
});
