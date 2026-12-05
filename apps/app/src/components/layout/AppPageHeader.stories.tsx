import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { SidebarProvider } from "@/components/ui/sidebar";
import { AppPageHeader } from "./AppPageHeader";
import { WindowRightPanelToggle } from "./WindowRightPanelToggle";

export default { title: "Layout/Reading column header" };

function HeaderExample({ compact = false }: { compact?: boolean }) {
  const [inspectorOpen, setInspectorOpen] = useState(false);

  return (
    <TooltipProvider>
      <CompactViewportOverrideProvider isCompactViewport={compact}>
        <SidebarProvider
          open
          collapsedRailWidth="56px"
          className="h-64 min-h-0"
        >
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-border bg-background">
            <AppPageHeader
              center={
                <>
                  <Icon name="Folder" className="size-4" />
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] font-semibold">
                      Refine the chat header
                    </p>
                    {compact ? null : (
                      <p className="text-caption text-subtle-foreground">
                        main · Codex · Mac Pro · Created today
                      </p>
                    )}
                  </div>
                </>
              }
              actions={
                <>
                  {compact ? null : (
                    <Button variant="ghost" size="sm">
                      Glance
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="Thread actions"
                  >
                    <Icon name="MoreHorizontal" />
                  </Button>
                  <WindowRightPanelToggle
                    isOpen={inspectorOpen}
                    onToggle={() => setInspectorOpen((open) => !open)}
                  />
                </>
              }
            />
            <div className="flex-1 p-5 text-sm text-muted-foreground">
              The conversation shares the card with its header.
            </div>
          </div>
        </SidebarProvider>
      </CompactViewportOverrideProvider>
    </TooltipProvider>
  );
}

export function Desktop() {
  return <HeaderExample />;
}

export function Compact() {
  return <HeaderExample compact />;
}
