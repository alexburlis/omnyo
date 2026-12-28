import {
  ActionMenuItem,
  ActionMenuSeparator,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";

export interface RailToolContextMenuItemsProps {
  surface?: ActionMenuSurface;
  showOpenBeside?: boolean;
  openBesideDisabled?: boolean;
  openBesideLabel?: string;
  onOpenBeside?: () => void;
  onViewDetails?: () => void;
  togglePinLabel?: string;
  onTogglePin?: () => void;
  onCustomize?: () => void;
  onResetOrder?: () => void;
  resetOrderDisabled?: boolean;
  disablePending?: boolean;
  onDisable?: () => void;
}

export function RailToolContextMenuItems({
  surface = "context",
  showOpenBeside = false,
  openBesideDisabled = false,
  openBesideLabel = "Open beside",
  onOpenBeside,
  onViewDetails,
  togglePinLabel,
  onTogglePin,
  onCustomize,
  onResetOrder,
  resetOrderDisabled = false,
  disablePending = false,
  onDisable,
}: RailToolContextMenuItemsProps) {
  const hasPrimarySection = showOpenBeside || onViewDetails !== undefined;

  const hasSecondarySection =
    onTogglePin !== undefined ||
    onCustomize !== undefined ||
    onResetOrder !== undefined;

  return (
    <>
      {showOpenBeside && onOpenBeside ? (
        <ActionMenuItem
          surface={surface}
          icon="Columns2"
          disabled={openBesideDisabled}
          onSelect={onOpenBeside}
        >
          {openBesideLabel}
        </ActionMenuItem>
      ) : null}
      {onViewDetails ? (
        <ActionMenuItem surface={surface} icon="Info" onSelect={onViewDetails}>
          View details
        </ActionMenuItem>
      ) : null}
      {hasPrimarySection && hasSecondarySection ? (
        <ActionMenuSeparator surface={surface} />
      ) : null}
      {onTogglePin && togglePinLabel ? (
        <ActionMenuItem
          surface={surface}
          icon={togglePinLabel.startsWith("Unpin") ? "PinOff" : "Pin"}
          onSelect={onTogglePin}
        >
          {togglePinLabel}
        </ActionMenuItem>
      ) : null}
      {onCustomize ? (
        <ActionMenuItem
          surface={surface}
          icon="SlidersHorizontal"
          onSelect={onCustomize}
        >
          Customize apps
        </ActionMenuItem>
      ) : null}
      {onResetOrder ? (
        <ActionMenuItem
          surface={surface}
          icon="RotateCcw"
          disabled={resetOrderDisabled}
          onSelect={onResetOrder}
        >
          Reset to default order
        </ActionMenuItem>
      ) : null}
      {onDisable ? (
        <>
          <ActionMenuSeparator surface={surface} />
          <ActionMenuItem
            surface={surface}
            icon="Unavailable"
            disabled={disablePending}
            onSelect={onDisable}
          >
            Disable
          </ActionMenuItem>
        </>
      ) : null}
    </>
  );
}
