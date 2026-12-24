import { InterfaceOptions } from "@/components/settings/InterfaceOptions";
import type { ReactNode } from "react";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  ActionMenuItem,
  ActionMenuLabel,
  ActionMenuRadioGroup,
  ActionMenuRadioItem,
  ActionMenuSeparator,
  ActionMenuSub,
  ActionMenuSubContent,
  ActionMenuSubTrigger,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { ResponsiveContextMenu } from "@omnyo/shared-ui/responsive-context-menu";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import {
  getSettingsSectionRoutePath,
  SETTINGS_NAV_SECTIONS,
  type SettingsSectionId,
} from "@/components/settings/settings-sections";
import {
  setPreferredTheme,
  useThemePreference,
  type ThemePreference,
} from "@/hooks/useTheme";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import { SETTINGS_ROUTE_PATH } from "@/lib/route-paths";
import { isMemberAllowedSettingsSection } from "@/lib/team";
import { useAccountConnection } from "./AccountAvatar";
import {
  useAccountNavigation,
  useAccountShortcutGuide,
} from "./useAccountNavigation";

const QUICK_SETTINGS_SECTION_IDS: readonly SettingsSectionId[] = [
  "general",
  "appearance",
  "keyboard",
  "projects",
  "machines",
  "providers",
  "team",
  "plugins",
  "updates",
];

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemePreference;
  label: string;
}> = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

export interface AccountContextMenuProps {
  children: ReactNode;
  isSettingsActive?: boolean;
  settingsToggleRoutePath?: string;
  mode?: "corner" | "settings-header";
}

export function AccountContextMenu({
  children,
  isSettingsActive = false,
  settingsToggleRoutePath = SETTINGS_ROUTE_PATH,
  mode = "corner",
}: AccountContextMenuProps) {
  const guide = useAccountShortcutGuide();
  const navigate = useAccountNavigation();
  const isCompactViewport = useIsCompactViewport();
  const { data, host, label } = useAccountConnection();
  const themePreference = useThemePreference();
  const settingsShortcut = useAppCommandShortcut("settings.open");
  const desktop = getOmnyoDesktopInfo();

  const headerLabel = truncateMenuLabel(`${data.displayName} · ${label}`);

  const sections = SETTINGS_NAV_SECTIONS.filter(
    ({ id }) =>
      QUICK_SETTINGS_SECTION_IDS.includes(id) &&
      (data.role === "owner" || isMemberAllowedSettingsSection(id, data.role)),
  );

  const renderItems = (surface: ActionMenuSurface) => (
    <>
      <ActionMenuLabel surface={surface}>{headerLabel}</ActionMenuLabel>
      <ActionMenuSeparator surface={surface} />
      {mode === "corner" ? (
        <>
          <ActionMenuItem
            surface={surface}
            icon="Settings"
            shortcut={settingsShortcut?.label}
            onSelect={() => navigate(settingsToggleRoutePath)}
          >
            {isSettingsActive ? "Close Settings" : "Open Settings"}
          </ActionMenuItem>
          <InterfaceOptions group="Sidebar" surface={surface} />
          <ActionMenuSub surface={surface}>
            <ActionMenuSubTrigger surface={surface} icon="SlidersHorizontal">
              Settings sections
            </ActionMenuSubTrigger>
            <ActionMenuSubContent surface={surface} size="default">
              {sections.map((section) => (
                <ActionMenuItem
                  key={section.id}
                  surface={surface}
                  icon={section.icon}
                  onSelect={() =>
                    navigate(
                      getSettingsSectionRoutePath(
                        section.id,
                        isCompactViewport,
                      ),
                    )
                  }
                >
                  {section.label}
                </ActionMenuItem>
              ))}
            </ActionMenuSubContent>
          </ActionMenuSub>
        </>
      ) : (
        <ActionMenuItem
          surface={surface}
          icon="Users"
          onSelect={() => navigate("/settings/team")}
        >
          Team settings
        </ActionMenuItem>
      )}
      <ActionMenuItem
        surface={surface}
        icon="Keyboard"
        shortcut={guide.shortcut.label}
        onSelect={guide.open}
      >
        Shortcut Guide
      </ActionMenuItem>
      <ActionMenuSub surface={surface}>
        <ActionMenuSubTrigger surface={surface} icon="Palette">
          Theme
        </ActionMenuSubTrigger>
        <ActionMenuSubContent surface={surface} size="compact">
          <ActionMenuRadioGroup
            surface={surface}
            value={themePreference}
            onValueChange={(value) => {
              if (value === "light" || value === "dark" || value === "system") {
                setPreferredTheme(value);
              }
            }}
          >
            {THEME_OPTIONS.map((option) => (
              <ActionMenuRadioItem
                key={option.value}
                surface={surface}
                value={option.value}
              >
                {option.label}
              </ActionMenuRadioItem>
            ))}
          </ActionMenuRadioGroup>
        </ActionMenuSubContent>
      </ActionMenuSub>
      <ActionMenuSeparator surface={surface} />
      <ActionMenuItem
        surface={surface}
        icon="Copy"
        onSelect={() => {
          void copyToClipboardWithToast(data.displayName, {
            successMessage: "Display name copied",
            errorMessage: "Failed to copy display name",
          });
        }}
      >
        Copy display name
      </ActionMenuItem>
      {host ? (
        <ActionMenuItem
          surface={surface}
          icon="Link"
          onSelect={() => {
            void copyToClipboardWithToast(host, {
              successMessage: "Server address copied",
              errorMessage: "Failed to copy server address",
            });
          }}
        >
          Copy server address
        </ActionMenuItem>
      ) : null}
      {desktop?.openDataDirectory ||
      desktop?.openServerDaemonLogs ||
      desktop?.reloadWindow ? (
        <>
          <ActionMenuSeparator surface={surface} />
          {desktop.openDataDirectory ? (
            <ActionMenuItem
              surface={surface}
              icon="Folder"
              onSelect={() => desktop.openDataDirectory?.()}
            >
              Open data folder
            </ActionMenuItem>
          ) : null}
          {desktop.openServerDaemonLogs ? (
            <ActionMenuItem
              surface={surface}
              icon="FileText"
              onSelect={() => desktop.openServerDaemonLogs?.()}
            >
              Open server logs
            </ActionMenuItem>
          ) : null}
          {desktop.reloadWindow ? (
            <ActionMenuItem
              surface={surface}
              icon="RefreshCw"
              onSelect={() => desktop.reloadWindow?.()}
            >
              Reload window
            </ActionMenuItem>
          ) : null}
        </>
      ) : null}
    </>
  );

  return (
    <ResponsiveContextMenu
      label={truncateMenuLabel(`${data.displayName} account menu`)}
      renderItems={({ surface }) => renderItems(surface)}
    >
      {children}
    </ResponsiveContextMenu>
  );
}
