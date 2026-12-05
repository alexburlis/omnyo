import type { ButtonHTMLAttributes } from "react";
import { experimental_usePaneContentDrag } from "@omnyo/plugin-sdk/app";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { buildChannelSubPath } from "./types";

interface ChannelPaneButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  channelId: string;
  paneTitle: string;
}

export function ChannelPaneButton({
  channelId,
  paneTitle,
  onPointerDown,
  onClick,
  ...props
}: ChannelPaneButtonProps) {
  const pane = experimental_usePaneContentDrag({
    panelPath: "chat",
    subPath: buildChannelSubPath(channelId),
    title: paneTitle,
  });

  const button = (
    <button
      {...props}
      onPointerDown={(event) => {
        onPointerDown?.(event);

        if (!event.defaultPrevented) pane.onPointerDown?.(event);
      }}
      onClick={(event) => {
        if (event.defaultPrevented) return;

        if (pane.canOpenBeside && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          pane.openBeside();
        } else onClick?.(event);
      }}
    />
  );

  if (!pane.canOpenBeside) return button;

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{button}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          textValue={pane.openBesideLabel}
          onSelect={() => pane.openBeside()}
        >
          {pane.openBesideLabel}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
