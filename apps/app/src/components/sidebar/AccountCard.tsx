import { useRef, useState } from "react";
import {
  useAccountNavigation,
  useAccountShortcutGuide,
} from "@/components/layout/useAccountNavigation";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { useInterfaceOption } from "@/lib/interface-detail";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  DISCLOSURE_CHEVRON_TRANSITION,
  LIST_HOVER_TRANSITION,
} from "@omnyo/shared-ui/motion";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { useAppCommandShortcut } from "@/components/commands/AppCommandProvider";
import { openAppUpdateResultDetails } from "@/components/app-update/app-update-details-store";
import { relaunchIntoDesktopUpdate } from "@/components/app-update/DesktopUpdatePromptHost";
import { FooterStatusLine } from "@/components/plugin/FooterStatusLine";
import { PluginSidebarFooterCards } from "@/components/plugin/PluginSidebarFooterCards";
import {
  FooterItemIcon,
  runContainedFooterCallback,
} from "@/components/plugin/PluginSidebarFooterItems";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import {
  useSidebarFooterPreferences,
  type FooterItem,
} from "@/components/sidebar/sidebarFooterPreferences";
import {
  setPreferredTheme,
  useThemePreference,
  type ThemePreference,
} from "@/hooks/useTheme";
import { pluginAttentionLabel } from "@/hooks/usePluginAttention";
import { nativeShellServerSummary } from "@/lib/native-shell";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import {
  usePluginSlots,
  type PluginSidebarFooterItemSlot,
} from "@/lib/plugin-slots";
import {
  getPluginConfigurationRoutePath,
  SETTINGS_ROUTE_PATH,
} from "@/lib/route-paths";
import { useAccountAttention } from "./accountAttention";

const THEME_OPTIONS: readonly { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const CARD_ROW_CLASS = cn(
  "flex w-full items-center gap-2 rounded-[8px] px-2.5 py-1.5 pointer-coarse:min-h-9 text-left text-xs text-foreground hover:bg-state-hover",
  LIST_HOVER_TRANSITION,
  INSET_FOCUS_RING_CLASS,
);

function isReportBugSlot(slot: PluginSidebarFooterItemSlot): boolean {
  return slot.pluginId === "omnyo--report-bug" || slot.id === "report-bug";
}

export function useReportBug() {
  const { sidebarFooterItems } = usePluginSlots();
  const slot = sidebarFooterItems.find(isReportBugSlot);
  const navigate = useAccountNavigation();

  if (slot?.kind !== "action") return null;

  return () =>
    runContainedFooterCallback(
      slot.pluginId,
      `experimental_sidebarFooter item "${slot.id}"`,
      () =>
        slot.onActivate({
          openPluginDetails: () => {
            void navigate(
              getPluginConfigurationRoutePath({ pluginId: slot.pluginId }),
            );
          },
        }),
    );
}

export function AccountCard({
  onClose,
  onOpenServerUpdate,
  isSettingsActive = false,
  settingsToggleRoutePath = SETTINGS_ROUTE_PATH,
}: {
  onClose: () => void;
  onOpenServerUpdate?: () => void;
  isSettingsActive?: boolean;
  settingsToggleRoutePath?: string;
}) {
  const guide = useAccountShortcutGuide();
  const navigate = useAccountNavigation();
  const attention = useAccountAttention();
  const themePreference = useThemePreference();
  const settingsShortcut = useAppCommandShortcut("settings.open");
  const reportBug = useReportBug();
  const isCompactViewport = useIsCompactViewport();
  const usageInCard = !useInterfaceOption("usage");
  const feedbackInCard = !useInterfaceOption("feedback");
  const footerPreferences = useSidebarFooterPreferences("footer");

  const [openDisclosureKey, setOpenDisclosureKey] = useState<string | null>(
    null,
  );

  const themeButtonRef = useRef<HTMLButtonElement>(null);

  const [themeOpen, setThemeOpen] = useState(false);

  const {
    account,
    inventory,
    appUpdate,
    updateNowState,
    failure,
    progressLabel,
    omnyoUpdateAvailable,
    desktopUpdateReady,
    desktopVersion,
    staleProviders,
    attentionPlugins,
    hasConnectionLoss,
  } = attention;

  const pluginRows = footerPreferences.items.filter(
    (item): item is Extract<FooterItem, { kind: "plugin" }> =>
      item.kind === "plugin" &&
      !footerPreferences.hidden.includes(item.key) &&
      !isReportBugSlot(item.slot),
  );

  const desktopApi = inventory.desktopApi ?? getOmnyoDesktopInfo();

  const hasAttentionRows =
    desktopUpdateReady ||
    omnyoUpdateAvailable ||
    staleProviders.length > 0 ||
    attentionPlugins.length > 0;

  const openRoute = (path: string) => {
    onClose();
    navigate(path);
  };

  const openDetailsForPlugin = (pluginId: string) =>
    openRoute(getPluginConfigurationRoutePath({ pluginId }));

  const canOpenDirectUpdate =
    updateNowState === "offer" &&
    onOpenServerUpdate !== undefined &&
    nativeShellServerSummary()?.mode !== "connect";

  return (
    <div className="flex flex-col divide-y divide-border-hairline text-xs">
      {}
      <div className="px-2.5 py-2">
        <div className="truncate text-[13px] font-semibold text-foreground">
          {account.data.displayName}
        </div>
        <div
          className={cn(
            "mt-0.5 text-xs",
            hasConnectionLoss
              ? "font-medium text-destructive-text"
              : "text-muted-foreground",
          )}
        >
          {hasConnectionLoss ? account.label : "Connected"}
        </div>
      </div>

      {}
      {isCompactViewport || feedbackInCard || usageInCard ? (
        <div className="flex h-11 items-center gap-1 px-1.5">
          <FooterStatusLine fadePx={12}>
            <PluginSidebarFooterCards
              placement={isCompactViewport || usageInCard ? "status" : "footer"}
            />
          </FooterStatusLine>
          {isCompactViewport || feedbackInCard ? (
            <span className="contents" onClick={onClose}>
              <PluginSidebarFooterCards placement="feedback" />
            </span>
          ) : null}
        </div>
      ) : (
        <div className="px-1.5 py-1.5 empty:hidden">
          <PluginSidebarFooterCards placement="footer" />
        </div>
      )}

      {}
      {hasAttentionRows ? (
        <div className="flex flex-col gap-0.5 p-1">
          {desktopUpdateReady ? (
            <button
              type="button"
              className={CARD_ROW_CLASS}
              onClick={() => {
                if (desktopApi !== null) relaunchIntoDesktopUpdate(desktopApi);
                onClose();
              }}
            >
              <Icon
                name="ArrowReloadHorizontal"
                className="size-3.5 shrink-0 text-attention-text"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">
                {desktopVersion === null
                  ? "An update is ready"
                  : `Desktop ${desktopVersion} is ready`}
              </span>
              <span className="shrink-0 font-semibold text-foreground">
                Restart
              </span>
            </button>
          ) : null}

          {omnyoUpdateAvailable ? (
            account.data.role !== "owner" ? (
              <div className={CARD_ROW_CLASS}>
                {failure !== null
                  ? "Server update failed"
                  : (progressLabel ?? "Server update available")}
              </div>
            ) : failure !== null ? (
              <button
                type="button"
                className={CARD_ROW_CLASS}
                onClick={() => {
                  openAppUpdateResultDetails(failure);
                  onClose();
                }}
              >
                <Icon
                  name="AlertTriangle"
                  className="size-3.5 shrink-0 text-warning-text"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">
                  Server update failed
                </span>
                <span className="shrink-0 font-semibold text-muted-foreground">
                  Details
                </span>
              </button>
            ) : updateNowState === "updating" && appUpdate ? (
              <button
                type="button"
                className={CARD_ROW_CLASS}
                onClick={() => openRoute("/settings/updates")}
              >
                <Icon
                  name="Loading"
                  className="size-3.5 shrink-0 animate-spin text-attention-text"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">
                  {progressLabel ?? "Updating server"}
                </span>
                <span className="shrink-0 font-semibold text-muted-foreground">
                  Details
                </span>
              </button>
            ) : (
              <button
                type="button"
                className={CARD_ROW_CLASS}
                onClick={() => {
                  if (canOpenDirectUpdate) {
                    onOpenServerUpdate();
                  } else {
                    openRoute("/settings/updates");
                  }
                }}
              >
                <Icon
                  name="Download"
                  className="size-3.5 shrink-0 text-attention-text"
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate">
                  Server update available
                </span>
                <span className="shrink-0 font-semibold text-foreground">
                  {canOpenDirectUpdate ? "Update" : "View"}
                </span>
              </button>
            )
          ) : null}

          {staleProviders.map((stale) => (
            <button
              key={stale.provider}
              type="button"
              className={CARD_ROW_CLASS}
              onClick={() => openRoute("/settings/updates")}
            >
              <Icon
                name="Download"
                className="size-3.5 shrink-0 text-attention-text"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">
                {stale.displayName} update available
              </span>
              <span className="shrink-0 font-semibold text-muted-foreground">
                Update
              </span>
            </button>
          ))}

          {attentionPlugins.map((plugin) => (
            <button
              key={plugin.id}
              type="button"
              className={CARD_ROW_CLASS}
              onClick={() => openDetailsForPlugin(plugin.id)}
            >
              <Icon
                name="AlertTriangle"
                className="size-3.5 shrink-0 text-attention-text"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">
                {pluginAttentionLabel([plugin])}
              </span>
              <span className="shrink-0 font-semibold text-muted-foreground">
                Open
              </span>
            </button>
          ))}
        </div>
      ) : null}

      {}
      {pluginRows.length > 0 ? (
        <div className="flex flex-col gap-0.5 p-1">
          {pluginRows.map((item) => {
            const slot = item.slot;
            const isDisclosure = slot.kind === "disclosure";
            const isExpanded = isDisclosure && openDisclosureKey === item.key;

            return (
              <div key={item.key}>
                <button
                  type="button"
                  className={CARD_ROW_CLASS}
                  aria-expanded={isDisclosure ? isExpanded : undefined}
                  onClick={() => {
                    if (slot.kind === "disclosure") {
                      setOpenDisclosureKey((current) =>
                        current === item.key ? null : item.key,
                      );

                      return;
                    }

                    runContainedFooterCallback(
                      slot.pluginId,
                      slot.source === "sidebarFooterAction"
                        ? `sidebarFooterAction "${slot.id}"`
                        : `experimental_sidebarFooter item "${slot.id}"`,
                      () =>
                        slot.onActivate({
                          openPluginDetails: () =>
                            openDetailsForPlugin(slot.pluginId),
                        }),
                    );
                    onClose();
                  }}
                >
                  <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-foreground">
                    <FooterItemIcon item={item} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {isDisclosure ? (
                    <Icon
                      name="ChevronRight"
                      className={cn(
                        DISCLOSURE_CHEVRON_TRANSITION,
                        isExpanded && "rotate-90",
                        "size-3.5 shrink-0 text-muted-foreground",
                      )}
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
                {isExpanded && item.slot.kind === "disclosure" ? (
                  <div className="mt-1 max-h-60 overflow-auto rounded-[8px] border border-border-hairline bg-card/70 p-2">
                    <PluginSlotMount
                      pluginId={item.slot.pluginId}
                      slotKind="experimental_sidebarFooter"
                      slotId={item.slot.id}
                    >
                      <item.slot.component
                        dismiss={() => setOpenDisclosureKey(null)}
                      />
                    </PluginSlotMount>
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      <div className="flex flex-col gap-0.5 p-1">
        <button
          type="button"
          className={CARD_ROW_CLASS}
          onClick={() => openRoute(settingsToggleRoutePath)}
        >
          <Icon
            name="Settings"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">
            {isSettingsActive ? "Close Settings" : "Settings"}
          </span>
          {settingsShortcut ? (
            <kbd className="font-sans text-[11px] text-muted-foreground">
              {settingsShortcut.label}
            </kbd>
          ) : null}
        </button>

        <button
          type="button"
          className={CARD_ROW_CLASS}
          aria-keyshortcuts={guide.shortcut.ariaKeyshortcuts}
          onClick={() => {
            onClose();
            guide.open();
          }}
        >
          <Icon
            name="Keyboard"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">Shortcut Guide</span>
          <kbd
            aria-hidden="true"
            className="font-sans text-[11px] text-muted-foreground"
          >
            {guide.shortcut.label}
          </kbd>
        </button>

        <div>
          <button
            ref={themeButtonRef}
            type="button"
            className={CARD_ROW_CLASS}
            aria-haspopup="menu"
            aria-expanded={themeOpen}
            onClick={() => setThemeOpen((current) => !current)}
          >
            <Icon
              name="Palette"
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <span className="min-w-0 flex-1 truncate">Theme</span>
            <span className="text-[11px] text-muted-foreground">
              {THEME_OPTIONS.find((option) => option.value === themePreference)
                ?.label ?? "System"}
            </span>
            <Icon
              name="ChevronRight"
              className={cn(
                DISCLOSURE_CHEVRON_TRANSITION,
                themeOpen && "rotate-90",
                "size-3.5 shrink-0 text-muted-foreground",
              )}
              aria-hidden="true"
            />
          </button>
          {themeOpen ? (
            <div
              role="menu"
              aria-label="Theme"
              className="mt-0.5 flex flex-col gap-0.5 pl-6 pr-1 pb-1"
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setThemeOpen(false);
                  themeButtonRef.current?.focus();

                  return;
                }

                const items = Array.from(
                  event.currentTarget.querySelectorAll<HTMLButtonElement>(
                    '[role="menuitemradio"]:not(:disabled)',
                  ),
                );

                if (items.length === 0) return;

                const index = items.indexOf(
                  document.activeElement as HTMLButtonElement,
                );

                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  items[(index + 1) % items.length]?.focus();
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  items[(index - 1 + items.length) % items.length]?.focus();
                } else if (event.key === "Home") {
                  event.preventDefault();
                  items[0]?.focus();
                } else if (event.key === "End") {
                  event.preventDefault();
                  items[items.length - 1]?.focus();
                }
              }}
            >
              {THEME_OPTIONS.map((option) => {
                const selected = themePreference === option.value;

                return (
                  <button
                    key={option.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={selected}
                    className={cn(
                      CARD_ROW_CLASS,
                      "py-1",
                      selected && "font-medium",
                    )}
                    onClick={() => {
                      setPreferredTheme(option.value);
                    }}
                  >
                    <Icon
                      name="Check"
                      className={cn(
                        "size-3 shrink-0",
                        selected ? "opacity-100" : "opacity-0",
                      )}
                      aria-hidden="true"
                    />
                    <span>{option.label}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>

        <button
          type="button"
          className={CARD_ROW_CLASS}
          onClick={() => openRoute("/settings/mobile")}
        >
          <Icon
            name="Smartphone"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">Mobile app</span>
        </button>

        <button
          type="button"
          className={CARD_ROW_CLASS}
          onClick={() => {
            if (reportBug !== null) {
              reportBug();
              onClose();

              return;
            }

            openDetailsForPlugin("omnyo--report-bug");
          }}
        >
          <Icon
            name="Bug"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span className="min-w-0 flex-1 truncate">Report a bug</span>
        </button>
      </div>
    </div>
  );
}
