import { useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { Icon } from "@omnyo/shared-ui/icon";

export function DropdownMenuExample(props: { defaultOpen?: boolean }) {
  const [lastAction, setLastAction] = useState("none");

  return (
    <div className="flex items-center gap-3">
      <DropdownMenu defaultOpen={props.defaultOpen}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Thread actions">
            <Icon name="MoreHorizontal" aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" mobileTitle="Thread actions">
          <DropdownMenuItem onSelect={() => setLastAction("Rename")}>
            <Icon name="Edit" aria-hidden="true" />
            Rename
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setLastAction("Copy link")}>
            <Icon name="Copy" aria-hidden="true" />
            Copy link
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setLastAction("Archive")}>
            <Icon name="Archive" aria-hidden="true" />
            Archive
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => setLastAction("Delete")}
          >
            <Icon name="Trash2" aria-hidden="true" />
            Delete thread
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="text-xs text-muted-foreground">
        Last action: {lastAction}
      </span>
    </div>
  );
}
