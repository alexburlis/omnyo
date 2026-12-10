import {
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  useCloseMobileSidebar,
  useIsSidebarFramed,
  useOptionalIsSidebarShowing,
  useOptionalSidebarActions,
} from "@/components/ui/sidebar.js";
import {
  CHROME_ROW_CLASS,
  getOmnyoDesktopInfo,
  MACOS_CHROME_CONTROL_NO_DRAG_CLASS,
  MACOS_WINDOW_DRAG_CLASS,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";
import { SidebarHistoryNavigationControls } from "./SidebarHistoryNavigationControls";

export function SidebarTopReserveRow({
  testId,
  headerSlot,
}: {
  testId: string;
  headerSlot?: ReactNode;
}) {
  const closeOnMobile = useCloseMobileSidebar();
  const isFramed = useIsSidebarFramed();
  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);

  if (isFramed && headerSlot === undefined) {
    return <div data-testid={testId} className="h-2 shrink-0" />;
  }

  return (
    <div
      data-testid={testId}
      className={cn(
        CHROME_ROW_CLASS,
        "shrink-0 justify-end gap-1 px-2",
        usesDesktopChrome && !isFramed && MACOS_WINDOW_DRAG_CLASS,
      )}
    >
      {headerSlot}
      {isFramed ? null : (
        <SidebarHistoryNavigationControls
          onNavigate={closeOnMobile}
          className={cn(
            "shrink-0",
            usesDesktopChrome && MACOS_CHROME_CONTROL_NO_DRAG_CLASS,
          )}
        />
      )}
    </div>
  );
}

export function SidebarResizeHandle({
  isResizing,
  onMouseDown,
  onResetWidth,
  testId,
}: {
  isResizing: boolean;
  onMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onResetWidth?: () => void;
  testId: string;
}) {
  const sidebarShowing = useOptionalIsSidebarShowing();
  const sidebarActions = useOptionalSidebarActions();

  const handle = (
    <div
      data-testid={testId}
      className={cn(
        "absolute -right-1.5 top-0 z-30 hidden h-full w-3 cursor-col-resize md:block",
        "before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-transparent before:transition-colors hover:before:bg-sidebar-border",
        isResizing && "before:bg-sidebar-border",
      )}
      onMouseDown={onMouseDown}
    />
  );

  if (!onResetWidth && !sidebarActions) return handle;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{handle}</ContextMenuTrigger>
      <ContextMenuContent size="compact" aria-label="Sidebar divider options">
        {onResetWidth ? (
          <ContextMenuItem onSelect={onResetWidth}>
            <Icon name="RotateCcw" aria-hidden="true" />
            Reset sidebar width
          </ContextMenuItem>
        ) : null}
        {sidebarActions ? (
          <ContextMenuItem onSelect={sidebarActions.toggleSidebar}>
            <Icon name="PanelLeft" aria-hidden="true" />
            {sidebarShowing ? "Hide sidebar" : "Show sidebar"}
          </ContextMenuItem>
        ) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
}
