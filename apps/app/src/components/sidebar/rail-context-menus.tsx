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
  disablePending = false,
  onDisable,
}: RailToolContextMenuItemsProps) {
  const hasPrimarySection = showOpenBeside || onViewDetails !== undefined;

  const hasSecondarySection =
    onTogglePin !== undefined || onCustomize !== undefined;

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
        <ActionMenuItem
          surface={surface}
          icon="Info"
          onSelect={onViewDetails}
        >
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
          Customize rail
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

export interface RailSpaceContextMenuItemsProps {
  surface?: ActionMenuSurface;
  besideDisabled?: boolean;
  besideLabel: string;
  onOpenBeside: () => void;
  onViewDetails?: () => void;
}

export function RailSpaceContextMenuItems({
  surface = "context",
  besideDisabled = false,
  besideLabel,
  onOpenBeside,
  onViewDetails,
}: RailSpaceContextMenuItemsProps) {
  return (
    <>
      <ActionMenuItem
        surface={surface}
        icon="Columns2"
        disabled={besideDisabled}
        onSelect={onOpenBeside}
      >
        {besideLabel}
      </ActionMenuItem>
      {onViewDetails ? (
        <ActionMenuItem
          surface={surface}
          icon="Info"
          onSelect={onViewDetails}
        >
          View details
        </ActionMenuItem>
      ) : null}
    </>
  );
}
