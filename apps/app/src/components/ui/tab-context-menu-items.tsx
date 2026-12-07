import {
  ActionMenuItem,
  ActionMenuSeparator,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";

export interface TabCloseMenuItemsProps {
  surface?: ActionMenuSurface;
  canCloseSelf?: boolean;
  canCloseOthers?: boolean;
  canCloseRight?: boolean;
  insetOthersAndRight?: boolean;
  separatorBefore?: boolean;
  onCloseSelf: () => void;
  onCloseOthers: () => void;
  onCloseRight?: () => void;
}

export function TabCloseMenuItems({
  surface = "context",
  canCloseSelf = true,
  canCloseOthers = true,
  canCloseRight = true,
  insetOthersAndRight = false,
  separatorBefore = false,
  onCloseSelf,
  onCloseOthers,
  onCloseRight,
}: TabCloseMenuItemsProps) {
  return (
    <>
      {separatorBefore ? <ActionMenuSeparator surface={surface} /> : null}
      <ActionMenuItem
        surface={surface}
        icon="X"
        disabled={!canCloseSelf}
        onSelect={onCloseSelf}
      >
        Close tab
      </ActionMenuItem>
      <ActionMenuSeparator surface={surface} />
      <ActionMenuItem
        surface={surface}
        inset={insetOthersAndRight}
        disabled={!canCloseOthers}
        onSelect={onCloseOthers}
      >
        Close other tabs
      </ActionMenuItem>
      {onCloseRight ? (
        <ActionMenuItem
          surface={surface}
          inset={insetOthersAndRight}
          disabled={!canCloseRight}
          onSelect={onCloseRight}
        >
          Close tabs to the right
        </ActionMenuItem>
      ) : null}
    </>
  );
}
