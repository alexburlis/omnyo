import { useState } from "react";
import { ActionMenuItem } from "@omnyo/shared-ui/action-menu-items";
import { Button } from "@omnyo/shared-ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { ResponsiveContextMenu } from "@omnyo/shared-ui/responsive-context-menu";

export function ContextMenuExample() {
  const [last, setLast] = useState("none");

  const actions = (surface: "context" | "dropdown") => (
    <>
      <ActionMenuItem surface={surface} onSelect={() => setLast("Rename")}>
        Rename
      </ActionMenuItem>
      <ActionMenuItem
        surface={surface}
        variant="destructive"
        onSelect={() => setLast("Delete")}
      >
        Delete thread
      </ActionMenuItem>
    </>
  );

  return (
    <div className="flex max-w-sm flex-col gap-2">
      <ResponsiveContextMenu
        label="Thread actions"
        renderItems={({ surface }) => actions(surface)}
      >
        <div
          role="group"
          aria-label="Design system library"
          className="flex items-center gap-2 rounded-lg border border-border p-2"
        >
          <span className="min-w-0 flex-1 truncate text-sm">
            Design system library
          </span>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm">
                Actions
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" mobileTitle="Thread actions">
              {actions("dropdown")}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ResponsiveContextMenu>
      <p className="text-xs text-muted-foreground">Last action: {last}</p>
    </div>
  );
}
