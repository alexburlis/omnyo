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
import { PluginSidebarFooterCards } from "@/components/plugin/PluginSidebarFooterCards";
import { authorInitials } from "@/lib/initials";
import { usePluginSlots } from "@/lib/plugin-slots";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import { AccountCard } from "./AccountCard";
import { useAccountAttention } from "./accountAttention";

export function RailAccountButton({
  isSettingsActive = false,
  settingsToggleRoutePath = SETTINGS_ROUTE_PATH,
}: {
  isSettingsActive?: boolean;
  settingsToggleRoutePath?: string;
}) {
  const [open, setOpen] = useState(false);
  const suppressCloseFocusRef = useRef(false);
  const [confirmingUpdateNow, setConfirmingUpdateNow] = useState(false);

  const { account, appUpdate, hasConnectionLoss, hasAmberAttention } =
    useAccountAttention();

  const { sidebarFooterCards } = usePluginSlots();

  const hasAvatarRingCard = sidebarFooterCards.some(
    (card) => card.pluginId === "omnyo--account-usage" && card.id === "usage",
  );

  const dotTone = hasConnectionLoss
    ? "connection-lost"
    : hasAmberAttention
      ? "attention"
      : null;

  const statusNote = hasConnectionLoss
    ? "Connection lost"
    : hasAmberAttention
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
                      "relative flex size-9 shrink-0 items-center justify-center rounded-full transition-colors",
                      "hover:bg-state-hover",
                      FOCUS_RING_CLASS,
                    )}
                  >
                    {statusNote ? (
                      <span className="sr-only">{statusNote}</span>
                    ) : null}
                    <span
                      className={cn(
                        "relative inline-flex size-[30px] items-center justify-center rounded-full",
                        !hasAvatarRingCard &&
                          "ring-1 ring-[color-mix(in_oklab,var(--ink)_15%,transparent)]",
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
                        <AvatarFallback className="bg-state-active text-[9.5px] font-[650] text-foreground">
                          {authorInitials(account.data.displayName)}
                        </AvatarFallback>
                      </Avatar>
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 flex items-center justify-center"
                      >
                        <PluginSidebarFooterCards placement="avatar" />
                      </span>
                      {dotTone !== null ? (
                        <span
                          aria-hidden="true"
                          data-testid="rail-account-dot"
                          data-tone={dotTone}
                          className={cn(
                            "absolute right-0 bottom-0 size-[7px] rounded-full ring-2 ring-(--omnyo-rail-surface)",
                            dotTone === "connection-lost"
                              ? "bg-destructive"
                              : "bg-attention",
                          )}
                        />
                      ) : null}
                    </span>
                  </button>
                </PopoverTrigger>
              </TooltipTrigger>
              <TooltipContent side="right">{tooltipLabel}</TooltipContent>
            </Tooltip>
          </span>
        </AccountContextMenu>
        <PopoverContent
          side="right"
          align="end"
          sideOffset={12}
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
