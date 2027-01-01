import { Button } from "@omnyo/shared-ui/button";
import { ProjectSidebarItemsCollectors } from "@/lib/plugin-project-sidebar-items";
import { ConversationNavigationContext } from "./SidebarOverrides";
import { useCallback, useContext, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  PluginSlotMount,
  resetCrashedPluginSlots,
} from "@/components/plugin/PluginSlotMount";
import { useOptimisticPathname } from "@/components/ui/app-route-anchor";
import { useIsSidebarCompactViewport } from "@/components/ui/sidebar.js";
import { uiPreferencesQueryKey } from "@/hooks/queries/query-keys";
import { paneContentForPathname } from "@/views/thread-detail/splitThreadNavigation";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { useRouteState } from "@/hooks/useRouteState";
import { appToast } from "@/components/ui/app-toast";
import { formatErrorForDisplay } from "@/lib/http-error";
import { usePluginFrontendsSettled } from "@/lib/plugin-frontend-boot-state";
import { schedulePluginFrontendReconcile } from "@/lib/plugin-frontend-lazy";
import {
  BUNDLED_THREAD_LIST_PROVIDER,
  replacementProviderKey,
} from "@/lib/plugin-replacement-preference";
import { ChatListShownMark } from "./chatListShown";
import { ThreadListPlaceholder } from "./ThreadListPlaceholder";
import { useLocationProject, useSidebarScope } from "./sidebarScope";
import type { ThreadListReplacement } from "./threadListProvider";

const THREAD_LIST_SLOT_KIND = "threadList";

interface PluginThreadListProps {
  searchQuery?: string;
  replacement: ThreadListReplacement;
  onNavigate: () => void;
}

export function PluginThreadList({
  replacement,
  searchQuery = "",
  onNavigate,
}: PluginThreadListProps) {
  const navigation = useContext(ConversationNavigationContext);
  const { threadId } = useRouteState();
  const locationProject = useLocationProject();
  const optimisticPathname = useOptimisticPathname();

  const optimisticContent = useMemo(
    () =>
      optimisticPathname === null
        ? null
        : paneContentForPathname(optimisticPathname),
    [optimisticPathname],
  );

  const effectiveActiveThreadId =
    optimisticPathname === null
      ? (threadId ?? null)
      : optimisticContent?.kind === "thread"
        ? optimisticContent.threadId
        : null;

  const effectiveActiveProjectId =
    optimisticContent?.kind === "thread"
      ? optimisticContent.projectId
      : (locationProject?.projectId ?? null);

  const isCompactViewport = useIsSidebarCompactViewport();
  const scope = useSidebarScope();
  const { localDaemonHostId } = useHostDaemon();
  const bootSettled = usePluginFrontendsSettled();
  const queryClient = useQueryClient();
  const [attempt, setAttempt] = useState(0);

  const registration =
    replacement.kind === "plugin" ? replacement.registration : null;

  const pluginId = registration?.pluginId ?? null;
  const title = registration?.title ?? "Thread list";

  const handleCrash = useCallback(
    (crashedPluginId: string, thrown: Error) => {
      appToast.error(`Thread list plugin “${title}” crashed`, {
        description: `${formatErrorForDisplay(thrown, "The plugin threw an unknown error")} (${crashedPluginId})`,
      });
    },
    [title],
  );

  const handleReload = useCallback(() => {
    if (pluginId !== null) resetCrashedPluginSlots(pluginId);
    setAttempt((current) => current + 1);
  }, [pluginId]);

  const handleMissingReload = useCallback(() => {
    schedulePluginFrontendReconcile({ startIfUnrequested: true });

    if (
      queryClient.getQueryState(uiPreferencesQueryKey())?.status === "error"
    ) {
      void queryClient.refetchQueries({ queryKey: uiPreferencesQueryKey() });
    }
  }, [queryClient]);

  if (replacement.kind === "preferences-error") {
    return (
      <div role="alert" className="space-y-2 p-3 text-sm">
        <p>Couldn’t load chat list preferences.</p>
        <Button
          type="button"
          variant="soft"
          size="xs"
          onClick={() =>
            void queryClient.refetchQueries({
              queryKey: uiPreferencesQueryKey(),
            })
          }
        >
          Retry
        </Button>
      </div>
    );
  }

  if (replacement.kind === "loading") {
    return <ThreadListPlaceholder state={{ kind: "loading" }} />;
  }

  if (registration === null) {
    return (
      <ThreadListPlaceholder
        state={
          bootSettled
            ? { kind: "missing", onReload: handleMissingReload }
            : { kind: "loading" }
        }
      />
    );
  }

  const List = registration.component;

  return (
    <>
      <ProjectSidebarItemsCollectors />
      <PluginSlotMount
        key={`${registration.pluginId}/${registration.id}/${registration.generation}/${attempt}`}
        pluginId={registration.pluginId}
        slotKind={THREAD_LIST_SLOT_KIND}
        slotId={registration.id}
        crashFallback={(thrown) => (
          <ThreadListPlaceholder
            state={{
              kind: "crashed",
              pluginTitle: title,
              error: formatErrorForDisplay(
                thrown,
                "The plugin threw an unknown error",
              ),
              onReload: handleReload,
            }}
          />
        )}
        onCrash={handleCrash}
        pendingFallback={<ThreadListPlaceholder state={{ kind: "loading" }} />}
      >
        {replacementProviderKey(registration) ===
        BUNDLED_THREAD_LIST_PROVIDER ? (
          <ChatListShownMark />
        ) : null}
        <List
          activeThreadId={effectiveActiveThreadId}
          activeProjectId={effectiveActiveProjectId}
          isCompactViewport={isCompactViewport}
          experimental_scope={scope}
          experimental_localHostId={localDaemonHostId}
          onNavigate={onNavigate}
          experimental_conversationSpace={navigation?.space}
          searchQuery={searchQuery}
        />
      </PluginSlotMount>
    </>
  );
}
