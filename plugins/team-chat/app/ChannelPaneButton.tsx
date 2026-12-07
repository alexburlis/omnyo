import type { ButtonHTMLAttributes } from "react";
import { experimental_usePaneContentDrag } from "@omnyo/plugin-sdk/app";
import {
  ResourceContextMenu,
  type ResourceOverflowMenuItem,
} from "@/components/ui/resource-list";
import { buildChannelSubPath } from "./types";

interface ChannelPaneButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  channelId?: string;
  subPath?: string;
  paneTitle: string;
  contextMenuItems?: readonly ResourceOverflowMenuItem[];
}

export function ChannelPaneButton({
  channelId,
  subPath,
  paneTitle,
  contextMenuItems,
  onPointerDown,
  onClick,
  ...props
}: ChannelPaneButtonProps) {
  const resolvedSubPath =
    subPath ?? (channelId !== undefined ? buildChannelSubPath(channelId) : "");

  const pane = experimental_usePaneContentDrag({
    panelPath: "chat",
    subPath: resolvedSubPath,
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

  const items: ResourceOverflowMenuItem[] = [
    ...(contextMenuItems ?? []),
    ...(pane.canOpenBeside
      ? [
          ...(contextMenuItems && contextMenuItems.length > 0
            ? [{ kind: "separator" as const }]
            : []),
          {
            label: pane.openBesideLabel,
            icon: "Columns2" as const,
            onSelect: () => pane.openBeside(),
          },
        ]
      : []),
  ];

  return (
    <ResourceContextMenu label={paneTitle} items={items}>
      {button}
    </ResourceContextMenu>
  );
}
