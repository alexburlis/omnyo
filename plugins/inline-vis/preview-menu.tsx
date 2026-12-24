import type { ReactNode } from "react";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

export function PreviewMenu({
  children,
  openPreview,
  pageUrl,
}: {
  children: ReactNode;
  openPreview: () => void;
  pageUrl: URL;
}) {
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div>{children}</div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={openPreview}>
          Open in sidebar
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => {
            window.open(pageUrl.href, "_blank", "noopener,noreferrer");
          }}
        >
          Open in browser
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
