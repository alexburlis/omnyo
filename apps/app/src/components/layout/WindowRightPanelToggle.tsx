import { useDesktopMenuTitle } from "@/components/commands/AppCommandProvider";
import { Button } from "@omnyo/shared-ui/button";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { COARSE_POINTER_HEADER_ICON_BUTTON_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { AppCommandShortcutHint } from "@/components/commands/AppCommandShortcutHint";
import { appCommandTarget } from "@/lib/app-command-targets";
import { RIGHT_PANEL_TOGGLE_ICON_NAME } from "@/components/secondary-panel/panelToggleControlState";

function preloadRightPanel(): void {
  void import("@/components/secondary-panel/lazySecondaryPanelComponents")
    .then((module) => module.preloadThreadSecondaryPanel())
    .catch(() => undefined);
}

export function useWindowRightPanel({
  isOpen,
  enabled,
}: {
  isOpen: boolean;
  enabled: boolean;
}): void {
  useDesktopMenuTitle(
    "panel.toggle",
    isOpen ? "Hide Panel" : "Show Panel",
    enabled,
  );
}

export function WindowRightPanelToggle({
  className,
  isOpen,
  onToggle,
}: {
  className?: string;
  isOpen: boolean;
  onToggle: () => void;
}) {
  const shortcut = useAppCommandShortcut("panel.toggle");
  const label = isOpen ? "Hide right panel" : "Show right panel";

  return (
    <div className={cn("relative flex items-center", className)}>
      <AppCommandShortcutHint
        shortcut={shortcut}
        className="absolute right-full mr-1"
      />
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            data-testid="window-right-panel-toggle"
            {...appCommandTarget("panel.toggle")}
            className={cn(
              COARSE_POINTER_HEADER_ICON_BUTTON_CLASS,
              CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
            )}
            aria-label={shortcut ? `${label} (${shortcut.label})` : label}
            aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
            aria-expanded={isOpen}
            onPointerEnter={preloadRightPanel}
            onFocus={preloadRightPanel}
            onPointerDown={preloadRightPanel}
            onClick={onToggle}
          >
            <Icon name={RIGHT_PANEL_TOGGLE_ICON_NAME} />
          </Button>
        </ContextMenuTrigger>
        <ContextMenuContent size="compact" aria-label="Right panel options">
          <ContextMenuItem onSelect={onToggle}>
            <Icon name={RIGHT_PANEL_TOGGLE_ICON_NAME} aria-hidden="true" />
            {label}
            {shortcut ? (
              <ContextMenuShortcut>{shortcut.label}</ContextMenuShortcut>
            ) : null}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
    </div>
  );
}
