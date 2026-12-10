import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { SidebarInset } from "@/components/ui/sidebar.js";
import {
  AppLayoutSidebar,
  type ActivePluginPageSidebar,
  type AppLayoutSidebarMode,
} from "./AppLayoutSidebar";

export interface AppShellFrameProps {
  mode: AppLayoutSidebarMode;
  pluginSidebar?: ActivePluginPageSidebar | null;
  onResizeMouseDown: (event: ReactMouseEvent<HTMLDivElement>) => void;
  onResetSidebarWidth?: () => void;
  isResizing: boolean;
  settingsToggleRoutePath: string;
  children: ReactNode;
}

export function AppShellFrame({
  mode,
  pluginSidebar = null,
  onResizeMouseDown,
  onResetSidebarWidth,
  isResizing,
  settingsToggleRoutePath,
  children,
}: AppShellFrameProps) {
  return (
    <>
      <a
        href="#main-content"
        className={cn(
          "sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[100] focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:text-foreground focus:shadow-md",
          FOCUS_RING_CLASS,
        )}
      >
        Skip to main content
      </a>
      <div
        aria-hidden="true"
        data-app-ambient=""
        data-testid="app-ambient"
        className="pointer-events-none fixed inset-0 -z-10"
      />
      <AppLayoutSidebar
        mode={mode}
        pluginSidebar={pluginSidebar}
        onResizeMouseDown={onResizeMouseDown}
        onResetSidebarWidth={onResetSidebarWidth}
        isResizing={isResizing}
        settingsToggleRoutePath={settingsToggleRoutePath}
      />
      <SidebarInset>{children}</SidebarInset>
    </>
  );
}
