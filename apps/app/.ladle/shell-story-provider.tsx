import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useStore } from "jotai";
import { useNavigate } from "react-router-dom";
import {
  shelvedThreadsListQueryKey,
  sidebarNavigationQueryKey,
  uiPreferencesQueryKey,
} from "@/hooks/queries/query-keys";
import { defaultUiPreferences } from "@omnyo/domain";
import { INBOX_SNAPSHOT_QUERY_KEY } from "@/hooks/cache-owners/inbox-snapshot-cache-owner";
import { markPluginFrontendsSettled } from "@/lib/plugin-frontend-boot-state";
import { collectPluginAppRegistrations } from "@/lib/plugin-app-definition";
import {
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { loadPluginAppDefinition } from "./plugin-app-module";
import {
  SHELL_STORY_HOST_FILES,
  SHELL_STORY_INBOX,
  SHELL_STORY_NAV_PANELS,
  SHELL_STORY_NAVIGATION,
  SHELL_STORY_PROJECT_FILE_IMAGES,
  SHELL_STORY_PROJECT_IDS,
  shellStoryResourcesOverview,
  shellStoryUsageSnapshot,
} from "./sidebar-shell-fixtures";
import {
  installStoryApiResponses,
  installStoryHostFiles,
  installStoryPluginRpc,
  installStoryProjectFileImages,
  installStoryRealtimeConnected,
} from "./story-shell-stubs";
import {
  sidebarScopeAtom,
  type SidebarScope,
} from "@/components/sidebar/sidebarScope";

function loadShellPlugins() {
  return Promise.all([
    loadPluginAppDefinition(
      import.meta.glob<unknown>(
        "../../../standalone-plugins/chat-topics/app.tsx",
      ),
    ),
    loadPluginAppDefinition(
      import.meta.glob<unknown>("../../../plugins/account-usage/app.tsx"),
    ),
  ]);
}

const PROJECT_ICON_CACHE_KEY_PREFIX = "omnyo.sidebar.project-icon:v2:";

function StoryPluginPage() {
  return (
    <main className="p-6 text-sm text-muted-foreground">
      Plugin page placeholder
    </main>
  );
}

function shellPluginRegistrations([threadListApp, accountUsageApp]: Awaited<
  ReturnType<typeof loadShellPlugins>
>): ReadonlyMap<string, PluginRegistrationSet> {
  const threadList = collectPluginAppRegistrations(threadListApp);
  const accountUsage = collectPluginAppRegistrations(accountUsageApp);
  const navPanelPlugins = new Map<string, PluginRegistrationSet>();

  for (const panel of SHELL_STORY_NAV_PANELS) {
    const current =
      navPanelPlugins.get(panel.pluginId) ?? makePluginRegistrationSet();

    navPanelPlugins.set(panel.pluginId, {
      ...current,
      navPanels: [
        ...current.navPanels,
        {
          id: panel.id,
          title: panel.title,
          icon: panel.icon,
          path: panel.path ?? panel.id,
          component: StoryPluginPage,
        },
      ],
    });
  }

  return new Map([
    [
      "chat-topics",
      makePluginRegistrationSet({
        threadLists: threadList.threadLists,
        sidebarFooterCards: threadList.sidebarFooterCards,
      }),
    ],
    [
      "omnyo--account-usage",
      makePluginRegistrationSet({
        sidebarFooterCards: accountUsage.sidebarFooterCards,
        navPanels: accountUsage.navPanels,
      }),
    ],
    ...navPanelPlugins,
  ]);
}

function registerShellPlugins(
  plugins: Awaited<ReturnType<typeof loadShellPlugins>>,
): () => void {
  const registrations = shellPluginRegistrations(plugins);

  for (const [pluginId, registration] of registrations) {
    setPluginSlotRegistrations(pluginId, registration);
  }

  return () => {
    for (const pluginId of registrations.keys()) {
      removePluginSlotRegistrations(pluginId);
    }
  };
}

function installShellPluginRpc(): () => void {
  return installStoryPluginRpc({
    "chat-topics": {
      "tags.list": () => ({ tags: [] }),
      "inbox.preferences.get": () => ({ sections: null, statusOrder: null }),
      "inbox.sections.set": (input) => ({ sections: input }),
      "inbox.statusOrder.set": (input) => input,
      "diagnostics.record": () => ({ stored: true }),
    },
    "omnyo--account-usage": {
      snapshot: () => shellStoryUsageSnapshot(Date.now()),
      refresh: () => shellStoryUsageSnapshot(Date.now()),
    },
    resources: {
      overview: () => shellStoryResourcesOverview(Date.now()),
    },
  });
}

function forgetFixtureProjectIcons(): void {
  for (const projectId of SHELL_STORY_PROJECT_IDS) {
    const prefix = `${PROJECT_ICON_CACHE_KEY_PREFIX}${projectId}:`;

    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(prefix)) window.localStorage.removeItem(key);
    }
  }
}

interface ShellStoryFixturesProps {
  scope: SidebarScope;
  routePath: string;
  loadPluginsAfter?: Promise<void>;
  children: ReactNode;
}

export function ShellStoryFixtures({
  scope,
  routePath,
  loadPluginsAfter,
  children,
}: ShellStoryFixturesProps) {
  const queryClient = useQueryClient();
  const store = useStore();
  const navigate = useNavigate();
  const [ready, setReady] = useState(false);
  const routedRef = useRef(false);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    queryClient.setQueryData(
      sidebarNavigationQueryKey(),
      SHELL_STORY_NAVIGATION,
    );
    queryClient.setQueryData(uiPreferencesQueryKey(), {
      preferences: Object.fromEntries(
        Object.entries(defaultUiPreferences).map(([key, value]) => [
          key,
          { value, revision: 0 },
        ]),
      ),
    });
    queryClient.setQueryData(INBOX_SNAPSHOT_QUERY_KEY, SHELL_STORY_INBOX);
    queryClient.setQueryData(shelvedThreadsListQueryKey(), {
      pages: [[]],
      pageParams: [0],
    });
    forgetFixtureProjectIcons();

    const restores = [
      installStoryRealtimeConnected(),
      installShellPluginRpc(),
      installStoryApiResponses({
        "/api/v1/inbox": SHELL_STORY_INBOX,
        "/api/v1/threads/plugin-metadata": { threads: [] },
      }),
      installStoryHostFiles(SHELL_STORY_HOST_FILES),
      installStoryProjectFileImages(SHELL_STORY_PROJECT_FILE_IMAGES),
    ];

    store.set(sidebarScopeAtom, scope);
    // INVARIANT: Ordinary stories wait for registered slots. The sample mounts the sidebar frame first.
    let active = true;

    if (loadPluginsAfter) setReady(true);

    async function install() {
      if (loadPluginsAfter) await loadPluginsAfter;

      if (!active) return;
      const plugins = await loadShellPlugins();

      if (!active) return;
      restores.push(registerShellPlugins(plugins));
      markPluginFrontendsSettled();
      setReady(true);
    }

    void install().catch(() => {
      if (!active) return;
      markPluginFrontendsSettled();
      setReady(true);
      setFailed(true);
    });

    return () => {
      active = false;

      for (const restore of restores.reverse()) restore();
    };
  }, [loadPluginsAfter, queryClient, scope, store]);

  useEffect(() => {
    if (routedRef.current) return;
    routedRef.current = true;
    void navigate(routePath, { replace: true });
  }, [navigate, routePath]);

  return ready ? (
    <>
      {failed && (
        <div role="alert">
          Sidebar controls failed to load. Reload to try again.
        </div>
      )}
      {children}
    </>
  ) : null;
}
