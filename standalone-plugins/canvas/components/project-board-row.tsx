import type { ComponentProps } from "react";
import { experimental_usePaneContentDrag } from "@omnyo/plugin-sdk/app";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";

type BoardRowProps = Omit<ComponentProps<"button">, "onClick" | "onPointerDown"> & {
  subPath: string;
  paneTitle: string;
  onOpen(): void;
};

export function ProjectBoardRow({ subPath, paneTitle, onOpen, children, ...props }: BoardRowProps) {
  const {
    onPointerDown,
    canOpenBeside,
    openBeside,
    openBesideLabel = "Open beside",
  } = experimental_usePaneContentDrag({
    panelPath: "p",
    subPath,
    title: paneTitle,
  });

  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild>
        <button
          {...props}
          type="button"
          onPointerDown={onPointerDown}
          onClick={(event) => {
            if (event.metaKey && canOpenBeside) {
              event.preventDefault();
              event.stopPropagation();
              openBeside();
            } else onOpen();
          }}
        >
          {children}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent aria-label={`${paneTitle} actions`}>
        <ContextMenuItem disabled={!canOpenBeside} onSelect={openBeside}>
          {openBesideLabel}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
