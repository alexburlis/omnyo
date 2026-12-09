import { useNavigate } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { AccountAvatar, useAccountConnection } from "./AccountAvatar";
import { useId } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { appCommandTarget } from "@/lib/app-command-targets";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { getSettingsRouteIntent } from "@/views/settings-view-split";
import { AccountContextMenu } from "./AccountContextMenu";

export function AccountCornerButton({
  isSettingsActive,
  settingsToggleRoutePath,
}: {
  isSettingsActive: boolean;
  settingsToggleRoutePath: string;
}) {
  const navigate = useNavigate();
  const { data, label } = useAccountConnection();
  const descriptionId = useId();
  const shortcut = useAppCommandShortcut("settings.open");

  return (
    <AccountContextMenu
      isSettingsActive={isSettingsActive}
      settingsToggleRoutePath={settingsToggleRoutePath}
    >
      <span className="inline-flex">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Settings"
              aria-describedby={descriptionId}
              data-testid="account-corner-button"
              {...appCommandTarget("settings.open")}
              aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
              aria-pressed={isSettingsActive}
              className="size-(--omnyo-sidebar-control-size) shrink-0 rounded-[10px] p-0 text-muted-foreground ring-sidebar-ring hover:bg-state-hover hover:text-sidebar-foreground focus-visible:ring-2 [&_[data-icon-root]]:size-(--omnyo-sidebar-control-icon-size)"
              {...getSettingsRouteIntent(settingsToggleRoutePath)}
              onClick={() => {
                const desktop = getOmnyoDesktopInfo();

                if (desktop?.platform === "macos" && desktop.openSettingsWindow)
                  desktop.openSettingsWindow();
                else void navigate(settingsToggleRoutePath);
              }}
            >
              <AccountAvatar />
              <span id={descriptionId} className="sr-only">
                {data.displayName}, {label.toLowerCase()}
              </span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top">
            {isSettingsActive
              ? "Close Settings"
              : shortcut
                ? `${data.displayName} · ${label} · Settings ${shortcut.label}`
                : `${data.displayName} · ${label} · Settings`}
          </TooltipContent>
        </Tooltip>
      </span>
    </AccountContextMenu>
  );
}
