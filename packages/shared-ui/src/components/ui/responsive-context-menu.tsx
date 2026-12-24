import {
  useCallback,
  useEffect,
  useState,
  type MouseEvent as ReactMouseEvent,
  type MouseEventHandler,
  type ReactNode,
} from "react";
import type { ActionMenuSurface } from "./action-menu-items";
import { CompactLongPressMenu } from "./compact-long-press-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "./context-menu";
import { useIsCompactViewport } from "./hooks/use-compact-viewport";

export interface ResponsiveContextMenuProps {
  children: ReactNode;
  disabled?: boolean;
  dragging?: boolean;
  label: string;
  modal?: boolean;
  nativeMenu?: boolean;
  contentClassName?: string;
  onOpenChange?: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onContentClick?: MouseEventHandler<HTMLDivElement>;
  shouldOpen?: (event: ReactMouseEvent) => boolean;
  renderItems: (context: {
    surface: ActionMenuSurface;
    isDrawer: boolean;
  }) => ReactNode;
}

export function ResponsiveContextMenu(props: ResponsiveContextMenuProps) {
  const isCompactViewport = useIsCompactViewport();

  if (typeof document === "undefined") {
    return props.children;
  }

  return isCompactViewport ? (
    <ResponsiveLongPressContextMenu {...props} />
  ) : (
    <ResponsiveDesktopContextMenu {...props} />
  );
}

function ResponsiveLongPressContextMenu({
  children,
  disabled,
  dragging,
  label,
  shouldOpen,
  onOpenChange,
  renderItems,
}: ResponsiveContextMenuProps) {
  const [hasOpened, setHasOpened] = useState(false);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen) {
        setHasOpened(true);
      }

      onOpenChange?.(nextOpen);
    },
    [onOpenChange],
  );

  return (
    <CompactLongPressMenu
      label={label}
      shouldOpen={shouldOpen}
      disabled={disabled}
      dragging={dragging}
      onOpenChange={handleOpenChange}
      items={
        hasOpened ? renderItems({ surface: "dropdown", isDrawer: true }) : null
      }
    >
      {children}
    </CompactLongPressMenu>
  );
}

function ResponsiveDesktopContextMenu({
  children,
  disabled = false,
  dragging = false,
  label,
  modal = false,
  nativeMenu,
  contentClassName,
  onOpenChange,
  onCloseAutoFocus,
  onContentClick,
  shouldOpen,
  renderItems,
}: ResponsiveContextMenuProps) {
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);

  const handleOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (nextOpen && dragging) return;

      if (nextOpen) {
        setHasOpened(true);
      }

      setOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [dragging, onOpenChange],
  );

  useEffect(() => {
    if (dragging && open) handleOpenChange(false);
  }, [dragging, handleOpenChange, open]);

  return (
    <ContextMenu
      nativeMenu={nativeMenu}
      modal={modal}
      open={open}
      onOpenChange={handleOpenChange}
    >
      <ContextMenuTrigger
        asChild
        disabled={disabled || dragging}
        shouldOpen={shouldOpen}
      >
        {children}
      </ContextMenuTrigger>
      {hasOpened || open ? (
        <ContextMenuContent
          aria-label={label}
          className={contentClassName}
          onCloseAutoFocus={onCloseAutoFocus}
          onClick={onContentClick}
        >
          {renderItems({ surface: "context", isDrawer: false })}
        </ContextMenuContent>
      ) : null}
    </ContextMenu>
  );
}
