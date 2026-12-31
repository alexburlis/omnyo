import { useMinimalist, useInterfaceOption } from "@/lib/interface-detail";
import { useNavigate } from "react-router-dom";
import { Icon } from "@omnyo/shared-ui/icon";
import { NavAction } from "@omnyo/shared-ui/nav-strip";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { useAccountNavigation } from "@/components/layout/useAccountNavigation";
import { AccountContextMenu } from "@/components/layout/AccountContextMenu";
import { FooterStatusLine } from "@/components/plugin/FooterStatusLine";
import { PluginSidebarFooterCards } from "@/components/plugin/PluginSidebarFooterCards";
import { appCommandTarget } from "@/lib/app-command-targets";
import { getSettingsRoutePath } from "@/lib/route-paths";
import {
  DEFAULT_SOLO_TEAM_ME,
  useIsChatOnlyMember,
  useTeamMe,
} from "@/lib/team";
import { getSettingsRouteIntent } from "@/views/settings-view-split";
import { useUpdateAttention } from "./accountAttention";
import { RailAccountButton } from "./RailAccountButton";

/** The foot of the desktop sidebar: who you are, what is left, what needs care. */
export function SidebarFooterBar({
  isSettingsActive,
  settingsToggleRoutePath,
}: {
  isSettingsActive: boolean;
  settingsToggleRoutePath: string;
}) {
  const isChatOnlyMember = useIsChatOnlyMember();
  const presence = useInterfaceOption("presence");
  const minimalist = useMinimalist();
  const usage = useInterfaceOption("usage");
  const feedback = useInterfaceOption("feedback");

  const canOpenUpdates =
    (useTeamMe().data ?? DEFAULT_SOLO_TEAM_ME).role === "owner";

  return (
    <div
      data-testid="sidebar-footer-bar"
      className="sidebar-tray @container/app-footer flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground select-none"
    >
      <div className="relative flex shrink-0">
        <RailAccountButton
          isSettingsActive={isSettingsActive}
          settingsToggleRoutePath={settingsToggleRoutePath}
          hasUpdatesButton={canOpenUpdates}
        />
        {presence ? (
          <div className="pointer-events-none absolute top-1 left-1 flex">
            <PluginSidebarFooterCards placement="presence" />
          </div>
        ) : null}
      </div>
      <FooterStatusLine fadePx={12}>
        {isChatOnlyMember || (!usage && !minimalist) ? null : usage ? (
          <PluginSidebarFooterCards placement="usage" />
        ) : (
          <div className="hidden has-[[data-usage-attention]]:flex">
            <PluginSidebarFooterCards placement="usage" />
          </div>
        )}
      </FooterStatusLine>
      {isChatOnlyMember ? null : (
        <>
          {!feedback ? null : <PluginSidebarFooterCards placement="feedback" />}
          <UpdatesAndMachinesButtons canOpenUpdates={canOpenUpdates} />
        </>
      )}
      <SettingsButton
        isSettingsActive={isSettingsActive}
        settingsToggleRoutePath={settingsToggleRoutePath}
      />
    </div>
  );
}

function SettingsButton({
  isSettingsActive,
  settingsToggleRoutePath,
}: {
  isSettingsActive: boolean;
  settingsToggleRoutePath: string;
}) {
  const navigate = useAccountNavigation();
  const label = isSettingsActive ? "Close Settings" : "Settings";
  const settingsShortcut = useAppCommandShortcut("settings.open");

  return (
    <AccountContextMenu
      isSettingsActive={isSettingsActive}
      settingsToggleRoutePath={settingsToggleRoutePath}
    >
      <span className="flex">
        <NavAction
          icon={<Icon name="Settings" aria-hidden="true" />}
          tooltipSide="top"
          label={
            settingsShortcut ? `${label} (${settingsShortcut.label})` : label
          }
          active={isSettingsActive}
          aria-pressed={isSettingsActive}
          {...appCommandTarget("settings.open")}
          aria-keyshortcuts={settingsShortcut?.ariaKeyshortcuts}
          {...getSettingsRouteIntent(settingsToggleRoutePath)}
          onClick={() => navigate(settingsToggleRoutePath)}
        />
      </span>
    </AccountContextMenu>
  );
}

/** Updates show only when one is waiting; Machines gets a dot when one needs attention. */
function UpdatesAndMachinesButtons({
  canOpenUpdates,
}: {
  canOpenUpdates: boolean;
}) {
  const hideHealthyMachines = !useInterfaceOption("machines");
  const navigate = useNavigate();

  const { machineAttention, serviceRestart, hasAnyUpdate, serviceOnlyIcon } =
    useUpdateAttention();

  const machineLabel = hideHealthyMachines
    ? machineAttention.issueLabel
    : machineAttention.label;

  const hasAttention = machineLabel !== null;

  return (
    <>
      {canOpenUpdates && hasAnyUpdate ? (
        <NavAction
          icon={
            <Icon name={serviceOnlyIcon ?? "Download"} aria-hidden="true" />
          }
          tooltipSide="top"
          tooltip={serviceRestart?.label}
          label={
            serviceRestart
              ? `View updates · ${serviceRestart.label}`
              : "View updates"
          }
          badge={
            serviceRestart && !serviceRestart.queued
              ? { tone: "attention" }
              : undefined
          }
          onClick={() => void navigate(getSettingsRoutePath("updates"))}
        />
      ) : null}
      {!hideHealthyMachines || hasAttention ? (
        <NavAction
          icon={<Icon name="Laptop" aria-hidden="true" />}
          tooltipSide="top"
          label={machineLabel ?? "Machines"}
          badge={hasAttention ? { tone: "neutral" } : undefined}
          data-testid="rail-machines-button"
          onClick={() => {
            machineAttention.acknowledge();
            void navigate(
              machineAttention.targetPath ?? getSettingsRoutePath("machines"),
            );
          }}
        />
      ) : null}
    </>
  );
}
