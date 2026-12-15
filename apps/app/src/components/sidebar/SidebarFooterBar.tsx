import { useNavigate } from "react-router-dom";
import { Icon } from "@omnyo/shared-ui/icon";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { AccountContextMenu } from "@/components/layout/AccountContextMenu";
import { FooterStatusLine } from "@/components/plugin/FooterStatusLine";
import { PluginSidebarFooterCards } from "@/components/plugin/PluginSidebarFooterCards";
import { appCommandTarget } from "@/lib/app-command-targets";
import { getSettingsRoutePath } from "@/lib/route-paths";
import { useIsChatOnlyMember } from "@/lib/team";
import { getSettingsRouteIntent } from "@/views/settings-view-split";
import { useUpdateAttention } from "./accountAttention";
import { RailAccountButton } from "./RailAccountButton";
import { RailButton } from "./RailButton";

/** The foot of the desktop sidebar: who you are, what is left, what needs care. */
export function SidebarFooterBar({
  isSettingsActive,
  settingsToggleRoutePath,
}: {
  isSettingsActive: boolean;
  settingsToggleRoutePath: string;
}) {
  const isChatOnlyMember = useIsChatOnlyMember();

  return (
    <div
      data-testid="sidebar-footer-bar"
      className="@container/app-footer flex h-12 shrink-0 items-center gap-0.5 pr-2 pl-2 text-xs text-muted-foreground select-none [--omnyo-rail-surface:var(--window-backdrop)]"
    >
      <RailAccountButton
        isSettingsActive={isSettingsActive}
        settingsToggleRoutePath={settingsToggleRoutePath}
      />
      <FooterStatusLine fadePx={12}>
        {isChatOnlyMember ? null : (
          <PluginSidebarFooterCards placement="usage" />
        )}
      </FooterStatusLine>
      {isChatOnlyMember ? null : (
        <>
          <PluginSidebarFooterCards placement="feedback" />
          <UpdatesAndMachinesButtons />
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
  const navigate = useNavigate();
  const settingsShortcut = useAppCommandShortcut("settings.open");

  return (
    <AccountContextMenu
      isSettingsActive={isSettingsActive}
      settingsToggleRoutePath={settingsToggleRoutePath}
    >
      <span className="flex">
        <RailButton
          tooltipSide="top"
          label={
            settingsShortcut
              ? `Settings (${settingsShortcut.label})`
              : "Settings"
          }
          active={isSettingsActive}
          aria-pressed={isSettingsActive}
          {...appCommandTarget("settings.open")}
          aria-keyshortcuts={settingsShortcut?.ariaKeyshortcuts}
          {...getSettingsRouteIntent(settingsToggleRoutePath)}
          onClick={() => void navigate(settingsToggleRoutePath)}
        >
          <Icon name="Settings" aria-hidden="true" />
        </RailButton>
      </span>
    </AccountContextMenu>
  );
}

/** Updates show only when one is waiting; Machines turns amber when one needs attention. */
function UpdatesAndMachinesButtons() {
  const navigate = useNavigate();

  const {
    machineAttention,
    desktopUpdateReady,
    omnyoUpdateAvailable,
    staleProviders,
  } = useUpdateAttention();

  const hasAttention = machineAttention.label !== null;

  return (
    <>
      {(desktopUpdateReady ||
        omnyoUpdateAvailable ||
        staleProviders.length > 0) && (
        <RailButton
          tooltipSide="top"
          label="View updates"
          className="text-attention-text"
          onClick={() => void navigate(getSettingsRoutePath("updates"))}
        >
          <Icon name="Download" aria-hidden />
        </RailButton>
      )}
      <RailButton
        tooltipSide="top"
        label={machineAttention.label ?? "Machines"}
        data-testid="rail-machines-button"
        className="relative"
        onClick={() => {
          machineAttention.acknowledge();
          void navigate(
            machineAttention.targetPath ?? getSettingsRoutePath("machines"),
          );
        }}
      >
        <Icon
          name="Laptop"
          aria-hidden="true"
          className={hasAttention ? "text-attention-text" : undefined}
        />
        {hasAttention ? (
          <span
            aria-hidden="true"
            data-testid="rail-machines-dot"
            className="pointer-events-none absolute top-0.5 right-0.5 size-[7px] rounded-full bg-attention ring-2 ring-(--omnyo-rail-surface)"
          />
        ) : null}
      </RailButton>
    </>
  );
}
