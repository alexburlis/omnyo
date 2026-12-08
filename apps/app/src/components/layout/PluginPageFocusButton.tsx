import { useEffect } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS } from "@omnyo/shared-ui/chrome-style-tokens";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { HEADER_PANE_ACTION_ICON_BUTTON_CLASS } from "./AppPageHeader";
import { usePluginPageFocus } from "./usePluginPageSidebar";

function isEscapeOwnedElsewhere(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return true;

  const target = event.target;

  if (!(target instanceof Element)) return false;

  return (
    target.closest(
      'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]',
    ) !== null
  );
}

/**
 * Hides the sidebar for this plugin page only. Plugin pages open beside the
 * sidebar; Focus is the one way to give a page the whole window, and Escape
 * leaves it.
 */
export function PluginPageFocusButton() {
  const { available, focused, setFocused } = usePluginPageFocus();

  useEffect(() => {
    if (!focused) return;

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || isEscapeOwnedElsewhere(event)) return;
      event.preventDefault();
      setFocused(false);
    }

    window.addEventListener("keydown", handleKeyDown);

    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [focused, setFocused]);

  if (!available) return null;

  const label = focused ? "Exit focus" : "Focus";

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn(
            HEADER_PANE_ACTION_ICON_BUTTON_CLASS,
            CHROME_SUBTLE_ICON_BUTTON_FOREGROUND_CLASS,
          )}
          aria-label={label}
          aria-pressed={focused}
          onClick={() => setFocused(!focused)}
        >
          <Icon name={focused ? "Minimize2" : "Maximize2"} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">
        {focused ? "Exit focus (Esc)" : "Focus: hide the sidebar"}
      </TooltipContent>
    </Tooltip>
  );
}
