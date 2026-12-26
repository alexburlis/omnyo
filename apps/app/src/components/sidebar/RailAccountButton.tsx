import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import { useRef, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage } from "@omnyo/shared-ui/avatar";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { UpdateOmnyoNowDialog } from "@/components/app-update/UpdateOmnyoNowDialog";
import { AccountContextMenu } from "@/components/layout/AccountContextMenu";
import { authorInitials } from "@/lib/initials";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import { AccountCard } from "./AccountCard";
import { useAccountAttention } from "./accountAttention";

export function RailAccountButton({
  isSettingsActive = false,
  settingsToggleRoutePath = SETTINGS_ROUTE_PATH,
  hasUpdatesButton = false,
}: {
  isSettingsActive?: boolean;
  settingsToggleRoutePath?: string;
  /** Updates have their own button next to this one, so the dot leaves them out. */
  hasUpdatesButton?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const suppressCloseFocusRef = useRef(false);
  const [confirmingUpdateNow, setConfirmingUpdateNow] = useState(false);

  const {
    account,
    appUpdate,
    attentionPlugins,
    hasConnectionLoss,
    hasUpdates,
  } = useAccountAttention();

  const hasNotice =
    attentionPlugins.length > 0 || (hasUpdates && !hasUpdatesButton);

  const dotTone = hasConnectionLoss
    ? "connection-lost"
    : hasNotice
      ? "notice"
      : null;

  const statusNote = hasConnectionLoss
    ? "Connection lost"
    : hasNotice
      ? "Needs attention"
      : null;

  const tooltipLabel = statusNote
    ? `${account.data.displayName} (${statusNote})`
    : `${account.data.displayName} account`;

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <AccountContextMenu
          isSettingsActive={isSettingsActive}
          settingsToggleRoutePath={settingsToggleRoutePath}
        >
          <span className="flex">
            <Tooltip>
              <TooltipTrigger asChild>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    data-testid="rail-account-button"
                    aria-label={`${account.data.displayName} account`}
                    aria-expanded={open}
                    className={cn(
                      "relative flex h-9 min-w-9 shrink-0 items-center justify-center gap-1.5 rounded-full transition-colors",
                      "hover:bg-state-hover",
                      FOCUS_RING_CLASS,
                    )}
                  >
                    {statusNote ? (
                      <span className="sr-only">{statusNote}</span>
                    ) : null}
                    <span className="relative inline-flex">
                      <span
                        className={cn(
                          "rail-avatar inline-flex size-[30px] items-center justify-center rounded-full border border-[color-mix(in_oklab,var(--ink)_15%,transparent)]",
                          dotTone !== null &&
                            "[mask-image:radial-gradient(circle_at_calc(100%-3.5px)_calc(100%-3.5px),transparent_5px,black_5.5px)]",
                        )}
                      >
                        <Avatar
                          className={cn(
                            "size-[26px]",
                            hasConnectionLoss && "grayscale",
                          )}
                        >
                          <AvatarImage
                            src={account.data.avatarUrl ?? undefined}
                            alt=""
                          />
                          <AvatarFallback className="rail-avatar-fallback bg-state-active text-[9.5px] font-[650] text-foreground">
                            {authorInitials(account.data.displayName)}
                          </AvatarFallback>
                        </Avatar>
                      </span>
                      {dotTone !== null ? (
                        <span
                          aria-hidden="true"
                          data-testid="rail-account-dot"
                          data-tone={dotTone}
                          className={cn(
                            "absolute right-0 bottom-0 size-[7px] rounded-full",
                            dotTone === "connection-lost"
                              ? "bg-destructive"
                              : "bg-(--chrome-foreground)",
                          )}
                        />
                      ) : null}
                    </span>
                    <span
                      data-redact-bug-report=""
                      className="hidden max-w-28 truncate pr-2 text-[13px] font-medium text-foreground @[25rem]/app-footer:block"
                    >
                      {account.data.displayName}
                    </span>
                  </button>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent side="top">{tooltipLabel}</TooltipContent>
            </Tooltip>
          </span>
        </AccountContextMenu>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={FLOATING_PLACEMENT.gap.detached}
          aria-label={`${account.data.displayName} account`}
          data-testid="account-card"
          className="w-[300px] p-0"
          onCloseAutoFocus={(event) => {
            if (!suppressCloseFocusRef.current) return;
            suppressCloseFocusRef.current = false;
            event.preventDefault();
          }}
        >
          <AccountCard
            isSettingsActive={isSettingsActive}
            onClose={() => {
              suppressCloseFocusRef.current = true;
              setOpen(false);
            }}
            onOpenServerUpdate={() => {
              suppressCloseFocusRef.current = true;
              setOpen(false);
              setConfirmingUpdateNow(true);
            }}
            settingsToggleRoutePath={settingsToggleRoutePath}
          />
        </PopoverContent>
      </Popover>
      {appUpdate !== undefined ? (
        <UpdateOmnyoNowDialog
          open={confirmingUpdateNow}
          status={appUpdate}
          onOpenChange={setConfirmingUpdateNow}
        />
      ) : null}
    </>
  );
}
