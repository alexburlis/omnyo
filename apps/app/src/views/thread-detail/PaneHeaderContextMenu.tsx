import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import {
  ActionMenuItem,
  ActionMenuSeparator,
  ActionMenuSub,
  ActionMenuSubContent,
  ActionMenuSubTrigger,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import type { SplitSide } from "@/lib/split-layout";
import { useOptionalPaneContext } from "./PaneContext";
import { resolvePaneArrangementLabel } from "./PaneMaximizeButton";

const PANE_MOVE_SIDES: ReadonlyArray<{
  label: string;
  side: SplitSide;
}> = [
  { label: "Move left", side: "left" },
  { label: "Move right", side: "right" },
  { label: "Move top", side: "top" },
  { label: "Move bottom", side: "bottom" },
];

export function PaneHeaderMenuItems({
  surface = "context",
  separatorBefore = false,
}: {
  surface?: ActionMenuSurface;
  separatorBefore?: boolean;
}) {
  const pane = useOptionalPaneContext();
  const isDesktopApp = getOmnyoDesktopInfo()?.platform === "macos";
  const maximizeShortcut = useAppCommandShortcut("pane.maximize.toggle");
  const closeShortcut = useAppCommandShortcut("pane.close");

  if (!pane) return null;

  const canMaximize =
    Boolean(pane.onToggleMaximize) && (pane.isSplitPane || pane.isMaximized);

  const canMove = Boolean(pane.onMoveToSide) && !pane.isMaximized;
  const canClose = Boolean(pane.onRequestClose) && pane.isSplitPane;

  if (!canMaximize && !canMove && !canClose) return null;

  const maximizeLabel = resolvePaneArrangementLabel({
    isDesktopApp,
    isFullScreen: pane.isMaximized,
  });

  return (
    <>
      {separatorBefore ? <ActionMenuSeparator surface={surface} /> : null}
      {canMaximize && pane.onToggleMaximize ? (
        <ActionMenuItem
          surface={surface}
          icon={pane.isMaximized ? "Minimize2" : "Maximize2"}
          shortcut={maximizeShortcut?.label}
          onSelect={() => pane.onToggleMaximize?.()}
        >
          {maximizeLabel}
        </ActionMenuItem>
      ) : null}
      {canMove && pane.onMoveToSide ? (
        <ActionMenuSub surface={surface}>
          <ActionMenuSubTrigger surface={surface} icon="Columns2">
            Move pane
          </ActionMenuSubTrigger>
          <ActionMenuSubContent surface={surface} size="compact">
            {PANE_MOVE_SIDES.map(({ label, side }) => (
              <ActionMenuItem
                key={side}
                surface={surface}
                onSelect={() => pane.onMoveToSide?.(side)}
              >
                {label}
              </ActionMenuItem>
            ))}
          </ActionMenuSubContent>
        </ActionMenuSub>
      ) : null}
      {canClose && pane.onRequestClose ? (
        <>
          {canMaximize || canMove ? (
            <ActionMenuSeparator surface={surface} />
          ) : null}
          <ActionMenuItem
            surface={surface}
            icon="X"
            shortcut={closeShortcut?.label}
            onSelect={() => pane.onRequestClose?.()}
          >
            Close pane
          </ActionMenuItem>
        </>
      ) : null}
    </>
  );
}

export function PaneHeaderContextMenu({
  label = "Pane actions",
  shouldOpen,
  extraItems,
  children,
}: {
  label?: string;
  shouldOpen?: (event: ReactMouseEvent) => boolean;
  extraItems?: ReactNode;
  children: ReactNode;
}) {
  const pane = useOptionalPaneContext();

  const hasActions =
    extraItems !== undefined ||
    (pane !== null &&
      ((Boolean(pane.onToggleMaximize) &&
        (pane.isSplitPane || pane.isMaximized)) ||
        (Boolean(pane.onMoveToSide) && !pane.isMaximized) ||
        (Boolean(pane.onRequestClose) && pane.isSplitPane)));

  if (!hasActions) {
    return <>{children}</>;
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild shouldOpen={shouldOpen}>
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent size="default" aria-label={label}>
        {extraItems}
        <PaneHeaderMenuItems
          surface="context"
          separatorBefore={extraItems !== undefined}
        />
      </ContextMenuContent>
    </ContextMenu>
  );
}
