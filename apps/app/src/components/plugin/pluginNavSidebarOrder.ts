import { arrangeByStoredOrder } from "@/lib/stored-order";

interface PluginNavPanelIdentity {
  pluginId: string;
  id: string;
}

export const BUILT_IN_SIDEBAR_NAVIGATION_KEYS = {
  newThread: "__core__/new-thread",
  searchThreads: "__core__/search-threads",
  extensions: "__core__/extensions",
  skills: "__core__/skills",
  automations: "__core__/automations",
} as const;

export const DEFAULT_HIDDEN_SIDEBAR_NAVIGATION_KEYS = [
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.searchThreads,
] as const;

export const DEFAULT_BUILT_IN_SIDEBAR_NAVIGATION_ORDER = [
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.newThread,
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.searchThreads,
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.extensions,
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.skills,
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.automations,
] as const;

export const DEFAULT_PINNED_TOOL_KEYS = [
  "workspace-github/github",
  "sentry/sentry",
] as const;

export const INBOX_NAVIGATION_ITEM_ID = "chat-topics/inbox";

const NON_TOOL_KEYS = new Set([
  INBOX_NAVIGATION_ITEM_ID,
  "automations/automations",
  "team-chat/chat",
  "tasks/tasks",
  "canvas/project-canvas",
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.newThread,
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.searchThreads,
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.extensions,
  BUILT_IN_SIDEBAR_NAVIGATION_KEYS.automations,
]);

export function isRailToolKey(key: string): boolean {
  return !NON_TOOL_KEYS.has(key);
}

export function defaultPinnedToolKeys(
  storedVisible: readonly string[] | null,
  primaryToolKeys: readonly string[],
): string[] {
  if (storedVisible !== null) {
    return [...new Set(storedVisible.filter(isRailToolKey))].slice(0, 3);
  }

  return [
    ...new Set([
      ...DEFAULT_PINNED_TOOL_KEYS,
      ...primaryToolKeys.filter(isRailToolKey),
    ]),
  ];
}

export function seedSkillsNavigationPreference(
  order: readonly string[],
  visibleKeys: readonly string[] | null,
): { order: string[]; visibleKeys: string[] | null } {
  const { extensions, skills } = BUILT_IN_SIDEBAR_NAVIGATION_KEYS;
  const pluginsIndex = order.indexOf(extensions);
  const nextOrder = [...order];
  const nextVisibleKeys = visibleKeys === null ? null : [...visibleKeys];

  if (pluginsIndex !== -1 && !order.includes(skills)) {
    nextOrder.splice(pluginsIndex + 1, 0, skills);

    if (
      nextVisibleKeys?.includes(extensions) &&
      !nextVisibleKeys.includes(skills)
    ) {
      nextVisibleKeys.splice(
        nextVisibleKeys.indexOf(extensions) + 1,
        0,
        skills,
      );
    }
  }

  return { order: nextOrder, visibleKeys: nextVisibleKeys };
}

export function getPluginNavPanelKey(panel: PluginNavPanelIdentity): string {
  return `${panel.pluginId}/${panel.id}`;
}

interface ArrangePluginNavPanelPreferencesArgs<
  TPanel extends PluginNavPanelIdentity,
> {
  panels: readonly TPanel[];
  storedOrder: readonly string[];
  storedVisibleKeys: readonly string[] | null;
  defaultHiddenKeys: readonly string[];
}

interface ArrangedPluginNavPanelPreferences<
  TPanel extends PluginNavPanelIdentity,
> {
  ordered: TPanel[];
  normalizedOrder: string[];
  visible: TPanel[];
  visibleKeys: string[];
  normalizedVisibleKeys: string[] | null;
}

export function arrangePluginNavPanelPreferences<
  TPanel extends PluginNavPanelIdentity,
>({
  panels,
  storedOrder,
  storedVisibleKeys,
  defaultHiddenKeys,
}: ArrangePluginNavPanelPreferencesArgs<TPanel>): ArrangedPluginNavPanelPreferences<TPanel> {
  const { ordered, normalizedOrder } = arrangeByStoredOrder({
    items: panels,
    getId: getPluginNavPanelKey,
    storedOrder,
  });

  const normalizedVisibleKeys =
    storedVisibleKeys === null
      ? null
      : [...new Set(storedVisibleKeys.filter((key) => key.length > 0))];

  const defaultHiddenKeySet = new Set(defaultHiddenKeys);

  const visibleKeys =
    normalizedVisibleKeys ??
    ordered
      .map(getPluginNavPanelKey)
      .filter((key) => !defaultHiddenKeySet.has(key));

  const visibleSet = new Set(visibleKeys);

  return {
    ordered,
    normalizedOrder,
    visible: ordered.filter((panel) =>
      visibleSet.has(getPluginNavPanelKey(panel)),
    ),
    visibleKeys: ordered
      .map(getPluginNavPanelKey)
      .filter((key) => visibleSet.has(key)),
    normalizedVisibleKeys,
  };
}

export function togglePluginNavPanelVisibility(
  visibleKeys: readonly string[],
  key: string,
  visible: boolean,
): string[] {
  const normalized = [
    ...new Set(visibleKeys.filter((item) => item.length > 0)),
  ];

  if (visible) {
    return normalized.includes(key) ? normalized : [...normalized, key];
  }

  return normalized.filter((item) => item !== key);
}
