import { useInterfaceOption } from "@/lib/interface-detail";
import { Link, useNavigate } from "react-router-dom";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { ServiceRestart } from "@/hooks/useMachineAttention";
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
  const usage = useInterfaceOption("usage");
  const feedback = useInterfaceOption("feedback");

  const { data: team } = useTeamMe();
  const canOpenUpdates = (team ?? DEFAULT_SOLO_TEAM_ME).role === "owner";
  const attention = useUpdateAttention();

  return (
    <div
      data-testid="sidebar-footer-bar"
      className="flex min-w-0 shrink-0 flex-col"
    >
      {team?.role === "owner" ? (
        <ServiceRestartNotice
          restarts={attention.machineAttention.serviceRestarts}
        />
      ) : null}
      <div className="sidebar-tray @container/app-footer flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground select-none">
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
          {isChatOnlyMember || !usage ? null : (
            <PluginSidebarFooterCards placement="usage" />
          )}
        </FooterStatusLine>
        {isChatOnlyMember ? null : (
          <>
            {!feedback ? null : (
              <PluginSidebarFooterCards placement="feedback" />
            )}
            <UpdatesAndMachinesButtons
              canOpenUpdates={canOpenUpdates}
              attention={attention}
            />
          </>
        )}
        <SettingsButton
          isSettingsActive={isSettingsActive}
          settingsToggleRoutePath={settingsToggleRoutePath}
        />
      </div>
    </div>
  );
}

function ServiceRestartNotice({ restarts }: { restarts: ServiceRestart[] }) {
  if (restarts.length === 0) return null;
  const single = restarts.length === 1 ? restarts[0] : undefined;
  const queued = restarts.every((restart) => restart.queued);

  return (
    <Link
      to={single?.targetPath ?? getSettingsRoutePath("machines")}
      className={cn(
        "mx-2 mt-2 flex min-w-0 items-center gap-2 rounded-row px-2 py-1.5 text-xs text-sidebar-foreground hover:bg-state-hover",
        INSET_FOCUS_RING_CLASS,
      )}
    >
      <Icon
        name={queued ? "Clock" : "ArrowReloadHorizontal"}
        aria-hidden
        className={cn(
          "size-4 shrink-0",
          queued ? "text-muted-foreground" : "text-warning-text",
        )}
      />
      <span className="min-w-0 flex-1">
        <span className="block font-medium">
          {queued ? "Restart queued" : "Update requires restart"}
        </span>
        <span className="block truncate text-muted-foreground">
          {single
            ? `${single.hostName} · Omnyo service`
            : `Omnyo service on ${restarts.length} Macs`}
        </span>
      </span>
      <Icon
        name="ChevronRight"
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground"
      />
    </Link>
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
  attention,
}: {
  canOpenUpdates: boolean;
  attention: ReturnType<typeof useUpdateAttention>;
}) {
  const hideHealthyMachines = !useInterfaceOption("machines");
  const navigate = useNavigate();

  const {
    machineAttention,
    desktopUpdateReady,
    omnyoUpdateAvailable,
    staleProviders,
  } = attention;

  const machineLabel = hideHealthyMachines
    ? machineAttention.issueLabel
    : machineAttention.label;

  const hasAttention = machineLabel !== null;

  return (
    <>
      {canOpenUpdates &&
        (desktopUpdateReady ||
          omnyoUpdateAvailable ||
          staleProviders.length > 0) && (
          <NavAction
            icon={<Icon name="Download" aria-hidden="true" />}
            tooltipSide="top"
            label="View updates"
            onClick={() => void navigate(getSettingsRoutePath("updates"))}
          />
        )}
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
