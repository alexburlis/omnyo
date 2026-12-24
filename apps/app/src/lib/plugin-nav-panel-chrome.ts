import { useEffect, useMemo } from "react";
import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { z } from "zod";
import { createLastKnownCache } from "@/lib/last-known-cache";
import {
  usePluginFrontendBootComplete,
  usePluginFrontendsSettled,
} from "@/lib/plugin-frontend-boot-state";
import { usePluginSlots, type PluginNavPanelSlot } from "@/lib/plugin-slots";

const pluginNavPanelChromeSchema = z
  .object({
    pluginId: z.string().min(1),
    id: z.string().min(1),
    path: z.string().min(1),
    title: z.string(),
    icon: z.string(),
    sidebarEntry: z.boolean().optional(),
    railPlacement: z.enum(["primary", "destinations"]).optional(),
    hasSidebar: z.boolean().optional(),
  })
  .passthrough();

export type PluginNavPanelChrome = z.infer<typeof pluginNavPanelChromeSchema>;

export interface PluginNavPanelChromeEntry {
  chrome: PluginNavPanelChrome;
  panel: PluginNavPanelSlot | null;
}

const chromeCache = createLastKnownCache({
  prefix: "omnyo.plugin-nav-panels",
  version: "1",
  schema: z.array(pluginNavPanelChromeSchema),
});

const CHROME_CACHE_KEY = chromeCache.key("all");

const panelIcons = new Map<string, string>([
  ["chat-topics/inbox", NAVIGATION_ICONS.inbox],
  ["automations/automations", NAVIGATION_ICONS.bots],
  ["team-chat/chat", NAVIGATION_ICONS.team],
  ["tasks/tasks", NAVIGATION_ICONS.work],
  ["canvas/project-canvas", NAVIGATION_ICONS.canvas],
  ["skill-discovery/browse", NAVIGATION_ICONS.skills],
  ["omnyo--storage-retention/storage", NAVIGATION_ICONS.storage],
]);

function panelIcon(
  panel: Pick<PluginNavPanelChrome, "pluginId" | "id" | "icon">,
) {
  return panelIcons.get(chromeKey(panel)) ?? panel.icon;
}

function pluginNavPanelChromeOf(
  panel: PluginNavPanelSlot,
  sidebarEntryPanels: ReadonlySet<string>,
): PluginNavPanelChrome {
  return {
    pluginId: panel.pluginId,
    id: panel.id,
    path: panel.path,
    title: panel.title,
    icon: panelIcon(panel),
    sidebarEntry: sidebarEntryPanels.has(chromeKey(panel)),
    ...(panel.experimental_railPlacement !== undefined
      ? { railPlacement: panel.experimental_railPlacement }
      : {}),
    ...(panel.experimental_sidebar !== undefined ? { hasSidebar: true } : {}),
  };
}

function chromeKey(chrome: Pick<PluginNavPanelChrome, "pluginId" | "id">) {
  return `${chrome.pluginId}/${chrome.id}`;
}

export function readLastKnownPluginNavPanelChrome(): PluginNavPanelChrome[] {
  return (chromeCache.read(CHROME_CACHE_KEY) ?? []).map((chrome) => ({
    ...chrome,
    icon: panelIcon(chrome),
  }));
}

export function writeLastKnownPluginNavPanelChrome(
  chrome: readonly PluginNavPanelChrome[],
): void {
  chromeCache.write(CHROME_CACHE_KEY, [...chrome]);
}

function useSidebarEntryPanelKeys(): ReadonlySet<string> {
  const { sidebarEntries } = usePluginSlots();

  return useMemo(
    () =>
      new Set(
        sidebarEntries.map((entry) =>
          chromeKey({ pluginId: entry.pluginId, id: entry.panel }),
        ),
      ),
    [sidebarEntries],
  );
}

export function usePluginNavPanelChrome(): PluginNavPanelChromeEntry[] {
  const settled = usePluginFrontendsSettled();
  const { navPanels } = usePluginSlots();
  const sidebarEntryPanels = useSidebarEntryPanelKeys();

  const remembered = useMemo(
    () => (settled ? [] : readLastKnownPluginNavPanelChrome()),
    [settled],
  );

  return useMemo(() => {
    const live = navPanels.map((panel) => ({
      chrome: pluginNavPanelChromeOf(panel, sidebarEntryPanels),
      panel,
    }));

    if (remembered.length === 0) return live;

    const liveByKey = new Map(
      live.map((entry) => [chromeKey(entry.chrome), entry]),
    );

    const entries: PluginNavPanelChromeEntry[] = remembered.map(
      (chrome) => liveByKey.get(chromeKey(chrome)) ?? { chrome, panel: null },
    );

    const rememberedKeys = new Set(remembered.map(chromeKey));

    for (const entry of live) {
      if (!rememberedKeys.has(chromeKey(entry.chrome))) entries.push(entry);
    }

    return entries;
  }, [navPanels, remembered, sidebarEntryPanels]);
}

export function useRememberPluginNavPanelChrome(): void {
  const bootComplete = usePluginFrontendBootComplete();
  const { navPanels } = usePluginSlots();
  const sidebarEntryPanels = useSidebarEntryPanelKeys();
  useEffect(() => {
    if (!bootComplete) return;
    writeLastKnownPluginNavPanelChrome(
      navPanels.map((panel) =>
        pluginNavPanelChromeOf(panel, sidebarEntryPanels),
      ),
    );
  }, [navPanels, bootComplete, sidebarEntryPanels]);
}
