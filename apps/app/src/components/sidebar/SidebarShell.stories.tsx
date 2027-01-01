import { ActionHistoryProvider } from "@/components/layout/ActionHistoryProvider";
import { matchPath, useLocation } from "react-router-dom";
import { useAppSettingsRouteMemory } from "@/hooks/useAppSettingsRouteMemory";
import { AppShellFrame } from "@/components/layout/AppShellFrame";
import type { AppLayoutSidebarMode } from "@/components/layout/AppLayoutSidebar";
import { ProjectActionsProvider } from "@/components/project/ProjectActionsProvider";
import { ThreadActionsProvider } from "@/components/thread/ThreadActionsProvider";
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar";
import { useSidebarNavigation as useSidebarCatalog } from "@/hooks/queries/sidebar-navigation-query";
import { useRouteState } from "@/hooks/useRouteState";
import { QuickCreateProjectProvider } from "@/hooks/useQuickCreateProject";
import {
  getRootComposeRoutePath,
  getSettingsRoutePath,
  getThreadRoutePath,
  isPluginsRoutePath,
} from "@/lib/route-paths";
import { SidebarThreadEntriesProvider } from "@/lib/sidebar-thread-entries";
import { SettingsStoryFixtures } from "../../../.ladle/settings-story-fixtures";
import {
  SHELL_STORY_HOSTS,
  SHELL_STORY_OPEN_THREAD_ID,
  SHELL_STORY_SCOPED_PROJECT_ID,
} from "../../../.ladle/sidebar-shell-fixtures";
import {
  INBOX_SIDEBAR_SCOPE,
  useSidebarScope,
  type SidebarScope,
} from "./sidebarScope";
import { ShellStoryFixtures } from "../../../.ladle/shell-story-provider";

export default { title: "sidebar/Shell" };

const SETTINGS_ROUTE_PATH = getSettingsRoutePath();

function shellModeForPath(pathname: string): AppLayoutSidebarMode {
  if (matchPath(`${SETTINGS_ROUTE_PATH}/*`, pathname) !== null) {
    return "settings";
  }

  if (isPluginsRoutePath(pathname)) return "plugins";

  return "app";
}

function useScopeLabel(): string {
  const scope = useSidebarScope();
  const { data } = useSidebarCatalog();

  if (scope.kind === "inbox") return "All projects";

  const project = [
    ...(data?.projects ?? []),
    ...(data === undefined ? [] : [data.personalProject]),
  ].find((candidate) => candidate.id === scope.projectId);

  return project?.name ?? scope.projectId;
}

function useOpenChatTitle(): string {
  const { threadId } = useRouteState();
  const { data } = useSidebarCatalog();

  if (threadId === undefined) return "New chat";

  const thread = [
    ...(data?.projects ?? []),
    ...(data === undefined ? [] : [data.personalProject]),
  ]
    .flatMap((project) => project.threads)
    .find((candidate) => candidate.id === threadId);

  return thread?.title ?? threadId;
}

function ShellStoryContent({ note }: { note: string }) {
  const scopeLabel = useScopeLabel();
  const title = useOpenChatTitle();

  return (
    <div
      data-app-content-shell=""
      className="flex h-full min-h-0 w-full min-w-0 flex-col"
    >
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-border-seam px-4">
        <SidebarTrigger />
        <h1 className="min-w-0 truncate text-sm font-semibold">{title}</h1>
      </header>
      <main className="flex min-h-0 flex-1 flex-col gap-3 p-5 text-sm text-muted-foreground">
        <p className="max-w-lg">{note}</p>
        <p data-testid="sidebar-shell-story-scope">
          List scope:{" "}
          <span className="font-medium text-foreground">{scopeLabel}</span>
        </p>
      </main>
    </div>
  );
}

function SidebarShellStory({
  scope,
  routePath,
  note,
}: {
  scope: SidebarScope;
  routePath: string;
  note: string;
}) {
  return (
    <SettingsStoryFixtures hosts={SHELL_STORY_HOSTS}>
      <ShellStoryFixtures scope={scope} routePath={routePath}>
        <QuickCreateProjectProvider>
          <ShellStoryFrame note={note} />
        </QuickCreateProjectProvider>
      </ShellStoryFixtures>
    </SettingsStoryFixtures>
  );
}

function ShellStoryFrame({ note }: { note: string }) {
  const { pathname } = useLocation();
  const { data: navigation } = useSidebarCatalog();
  const { appRoutePath, settingsRoutePath } = useAppSettingsRouteMemory();
  const mode = shellModeForPath(pathname);

  return (
    <SidebarThreadEntriesProvider navigation={navigation}>
      <ProjectActionsProvider>
        <ActionHistoryProvider>
          <ThreadActionsProvider>
            <SidebarProvider
              framed
              className="h-(--omnyo-shell-height) bg-background"
            >
              <AppShellFrame
                mode={mode}
                onResizeMouseDown={() => {}}
                isResizing={false}
                settingsToggleRoutePath={
                  mode === "settings" ? appRoutePath : settingsRoutePath
                }
              >
                <ShellStoryContent note={note} />
              </AppShellFrame>
            </SidebarProvider>
          </ThreadActionsProvider>
        </ActionHistoryProvider>
      </ProjectActionsProvider>
    </SidebarThreadEntriesProvider>
  );
}

const PROJECT_SCOPE: SidebarScope = {
  kind: "project",
  projectId: SHELL_STORY_SCOPED_PROJECT_ID,
};

export function Spaces() {
  return (
    <SidebarShellStory
      scope={INBOX_SIDEBAR_SCOPE}
      routePath={getRootComposeRoutePath()}
      note="The app strip switches Chats, Bots, Team, Work and Canvas; Tools holds the rest. The project switcher below it scopes the list. At 390 wide, open the sidebar to see the drawer with its tab bar."
    />
  );
}

export function Project() {
  return (
    <SidebarShellStory
      scope={PROJECT_SCOPE}
      routePath={getThreadRoutePath({
        projectId: SHELL_STORY_SCOPED_PROJECT_ID,
        threadId: SHELL_STORY_OPEN_THREAD_ID,
      })}
      note="Project scope on an open chat: the list shows only omnyo. Sub-chats follow the bundled list's own collapse preference; Chat Topics starts them collapsed in the installed app."
    />
  );
}
