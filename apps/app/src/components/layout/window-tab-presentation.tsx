import { useMemo, type ReactNode } from "react";
import type { ThreadListEntry } from "@omnyo/domain";
import {
  resolveThreadListIndicator,
  threadListIndicatorStateForThread,
} from "@omnyo/client-core";
import { stripRoutePathSuffix } from "@omnyo/client-core/route-paths";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { PluginItemIcon } from "@/components/plugin/PluginIcon";
import { ThreadStatusGlyph } from "@/components/thread/ThreadStatusGlyph";
import { useResolveThreadTitle } from "@/components/thread/ThreadTitleMentions";
import { useSidebarNavigationThreadSelection } from "@/hooks/queries/sidebar-navigation-query";
import {
  usePluginNavPanelChrome,
  type PluginNavPanelChromeEntry,
} from "@/lib/plugin-nav-panel-chrome";
import { getThreadDisplayTitle } from "@/lib/thread-title";
import type { WindowTab } from "@/lib/window-tabs/types";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";

export interface WindowTabPresentation {
  title: string;
  leading: ReactNode;
}

interface PresentationSources {
  threads: ReadonlyMap<string, ThreadListEntry> | undefined;
  navPanelChrome: readonly PluginNavPanelChromeEntry[];
  resolveThreadTitle: (title: string) => string;
}

const LEADING_ICON_CLASS = "size-3.5 shrink-0";

function threadsById(
  threads: ThreadListEntry[],
): ReadonlyMap<string, ThreadListEntry> {
  return new Map(threads.map((thread) => [thread.id, thread]));
}

function neutralLeading(name: IconName): ReactNode {
  return <Icon name={name} className={LEADING_ICON_CLASS} aria-hidden="true" />;
}

function snapshotTitle(tab: WindowTab, fallback: string): string {
  return tab.title.length > 0 ? tab.title : fallback;
}

function presentWindowTab(
  tab: WindowTab,
  sources: PresentationSources,
): WindowTabPresentation {
  const content = paneContentForPathname(stripRoutePathSuffix(tab.url));

  switch (content?.kind) {
    case "thread": {
      const thread = sources.threads?.get(content.threadId);

      if (thread === undefined) {
        return {
          title: snapshotTitle(tab, "Chat"),
          leading: neutralLeading("MessageSquare"),
        };
      }

      return {
        title: sources.resolveThreadTitle(getThreadDisplayTitle(thread)),
        leading: (
          <ThreadStatusGlyph
            indicator={resolveThreadListIndicator(
              threadListIndicatorStateForThread(thread, false),
            )}
            size="compact"
          />
        ),
      };
    }

    case "plugin-panel": {
      const chrome = sources.navPanelChrome.find(
        (entry) =>
          entry.chrome.pluginId === content.pluginId &&
          entry.chrome.path === content.panelPath,
      )?.chrome;

      return {
        title: snapshotTitle(tab, chrome?.title ?? "Tool"),
        leading:
          chrome === undefined ? (
            neutralLeading("AppWindow")
          ) : (
            <PluginItemIcon
              pluginId={chrome.pluginId}
              icon={chrome.icon}
              className={LEADING_ICON_CLASS}
            />
          ),
      };
    }

    case "new-thread":
      return {
        title: "New chat",
        leading: neutralLeading("MessageSquarePlus"),
      };

    default:
      return {
        title: snapshotTitle(tab, "Untitled"),
        leading: neutralLeading("AppWindow"),
      };
  }
}

export function useWindowTabPresentations(
  tabs: readonly WindowTab[],
): ReadonlyMap<string, WindowTabPresentation> {
  const { data: threads } = useSidebarNavigationThreadSelection(threadsById);
  const navPanelChrome = usePluginNavPanelChrome();
  const resolveThreadTitle = useResolveThreadTitle();

  return useMemo(
    () =>
      new Map(
        tabs.map((tab) => [
          tab.id,
          presentWindowTab(tab, {
            threads,
            navPanelChrome,
            resolveThreadTitle,
          }),
        ]),
      ),
    [navPanelChrome, resolveThreadTitle, tabs, threads],
  );
}
