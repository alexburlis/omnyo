import { useMemo } from "react";
import type { OpenInTargetContext } from "@omnyo/host-daemon-contract";
import type { SidebarProject } from "@/hooks/queries/project-queries";
import { findLocalPathProjectSourceForHost } from "@omnyo/domain";
import type { PluginFileOpenerSource } from "@omnyo/plugin-sdk";
import type { SecondaryFileFixedPanelTab } from "@/lib/fixed-panel-tabs-state";
import type { SecondaryPanelPaneRenderContext } from "@/components/secondary-panel/ThreadSecondaryPanel";
import {
  LazyFilePreview,
  LazyFilePreviewTabContent,
} from "@/components/secondary-panel/lazySecondaryPanelComponents";
import { SecondaryPanelTabContentSwitch } from "@/components/secondary-panel/SecondaryPanelTabContentSwitch";
import type { FileSearchSelection } from "@/components/secondary-panel/useThreadFileTabs";
import type { PluginPanelActionEntry } from "@/components/plugin/PluginPanelActions";
import {
  parseFileOpenerParams,
  type FileOpenerOriginalTab,
} from "@/components/plugin/file-opener-tabs";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import { useThreadStorageLocation } from "@/hooks/queries/thread-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { useLocalOpenTargets } from "@/hooks/useLocalOpenTargets";
import {
  buildOpenInEditorHandler,
  resolveEnvironmentOpenContext,
} from "./thread-detail/threadWorkspaceOpenPath";
import { getFilePreviewLineRangeStart } from "@omnyo/client-core";
import { resolveAbsoluteFilePath } from "@/lib/absolute-file-path";
import { useAppCommandHandler } from "@/components/commands/AppCommandProvider";
import type { MarkdownPreviewLinkHandler } from "@/components/ui/markdown-link";

export const ROOT_COMPOSE_FIXED_PANEL_STATE_ID = "root-compose";

export type RootComposeTerminalTarget =
  | { kind: "environment"; environmentId: string }
  | { kind: "host_path"; cwd: string | null; hostId: string };

interface RootComposePanelTabContentProps {
  panelTerminals?: Pick<
    import("@/components/secondary-panel/usePanelTerminals").PanelTerminals,
    "end" | "background"
  >;
  activeTabId: string | null;
  canCreateTerminal: boolean;
  currentProjectId: string;
  isPanelOpen: boolean;
  isPanelPersistedOpen: boolean;
  isProjectless: boolean;
  onActivateTab: (tabId: string) => void;
  onAutoFocusNewTabHandled: () => void;
  onAutoFocusTerminalHandled: () => void;
  onOpenBrowser: (() => void) | null;
  onOpenPanelLink: MarkdownPreviewLinkHandler;
  onSelectFileSearchResult: (selection: FileSearchSelection) => void;
  onSelectionAddToChat: (text: string) => void;
  onStartTerminal: () => void;
  pane: SecondaryPanelPaneRenderContext;
  primaryHostId: string | null;
  pluginActions: readonly PluginPanelActionEntry[];
  projectSources: SidebarProject["sources"];
  projects: readonly SidebarProject[] | undefined;
  rootPanelEnvironmentId: string | null;
  rootPanelThreadId: string | null;
  rootProjectHostId: string | null;
  shouldAutoFocusNewTab: boolean;
  autoFocusTerminalId: string | null;
  tab: SecondaryFileFixedPanelTab;
  terminalTarget: RootComposeTerminalTarget | null;
}

interface RootComposeFilePreviewTabContentProps {
  currentProjectId: string;
  isFocused: boolean;
  isPanelOpen: boolean;
  fileOpenerSource: PluginFileOpenerSource | null;
  onSelectionAddToChat: (text: string) => void;
  primaryHostId: string | null;
  projectSources: SidebarProject["sources"];
  projects: readonly SidebarProject[] | undefined;
  rootPanelEnvironmentId: string | null;
  rootPanelThreadId: string | null;
  rootProjectHostId: string | null;
  tab: FileOpenerOriginalTab;
}

function resolveHostOpenContext(args: {
  hostId: string | null;
  isLocal: boolean;
  serverOrigin: string;
}): OpenInTargetContext | null {
  if (args.hostId === null) return null;

  if (args.isLocal) return { kind: "local" };

  return {
    kind: "remote-ssh",
    serverOrigin: args.serverOrigin,
    hostId: args.hostId,
  };
}

export function resolveRootComposeProjectFileRouting({
  fileOpenerSource,
  selectedEnvironmentId,
  selectedHostId,
}: {
  fileOpenerSource: PluginFileOpenerSource | null;
  selectedEnvironmentId: string | null;
  selectedHostId: string | null;
}): { environmentId: string | null; hostId: string | null } {
  if (
    fileOpenerSource?.kind === "workspace" &&
    fileOpenerSource.environmentId === null &&
    fileOpenerSource.projectId !== null
  ) {
    return {
      environmentId: null,
      hostId: fileOpenerSource.experimental_hostId ?? null,
    };
  }

  return {
    environmentId: selectedEnvironmentId,
    hostId: selectedHostId,
  };
}

export function RootComposePanelTabContent({
  panelTerminals,
  activeTabId,
  canCreateTerminal,
  currentProjectId,
  isPanelOpen,
  isPanelPersistedOpen,
  isProjectless,
  onActivateTab,
  onAutoFocusNewTabHandled,
  onAutoFocusTerminalHandled,
  onOpenBrowser,
  onOpenPanelLink,
  onSelectFileSearchResult,
  onSelectionAddToChat,
  onStartTerminal,
  pane,
  primaryHostId,
  pluginActions,
  projectSources,
  projects,
  rootPanelEnvironmentId,
  rootPanelThreadId,
  rootProjectHostId,
  shouldAutoFocusNewTab,
  autoFocusTerminalId,
  tab,
  terminalTarget,
}: RootComposePanelTabContentProps) {
  return (
    <SecondaryPanelTabContentSwitch
      panelTerminals={panelTerminals}
      activeTabId={activeTabId}
      autoFocusTerminalId={autoFocusTerminalId}
      getTerminalTarget={() => terminalTarget}
      isPanelOpen={isPanelOpen}
      isPanelPersistedOpen={isPanelPersistedOpen}
      newTabProps={{
        autoFocus:
          pane.isFocused && tab.id === activeTabId && shouldAutoFocusNewTab,
        projectId: isProjectless ? undefined : currentProjectId,
        environmentId: rootPanelEnvironmentId,
        hostId: rootProjectHostId,
        currentThreadId: rootPanelThreadId ?? "",
        onAutoFocusHandled: onAutoFocusNewTabHandled,
        onSelect: (selection) => {
          onActivateTab(tab.id);
          onSelectFileSearchResult(selection);
        },
        recentItemsThreadId: ROOT_COMPOSE_FIXED_PANEL_STATE_ID,
        onOpenBrowser:
          onOpenBrowser === null
            ? undefined
            : () => {
                onActivateTab(tab.id);
                onOpenBrowser();
              },
        onStartTerminal: canCreateTerminal
          ? () => {
              onActivateTab(tab.id);
              onStartTerminal();
            }
          : undefined,
        pluginActions,
        showFileSearch: !isProjectless,
      }}
      onAutoFocusTerminalHandled={onAutoFocusTerminalHandled}
      onOpenLink={onOpenPanelLink}
      onSelectionAddToChat={onSelectionAddToChat}
      pluginContext={{
        kind: "new-thread",
        projectId: isProjectless ? null : currentProjectId,
      }}
      renderFilePreview={(fileTab, pluginPanelTab) => (
        <RootComposeFilePreviewTabContent
          currentProjectId={currentProjectId}
          fileOpenerSource={
            pluginPanelTab
              ? (parseFileOpenerParams(pluginPanelTab.paramsJson)?.source ??
                null)
              : null
          }
          isFocused={pane.isFocused}
          isPanelOpen={isPanelOpen}
          onSelectionAddToChat={onSelectionAddToChat}
          primaryHostId={primaryHostId}
          projectSources={projectSources}
          projects={projects}
          rootPanelEnvironmentId={rootPanelEnvironmentId}
          rootPanelThreadId={rootPanelThreadId}
          rootProjectHostId={rootProjectHostId}
          tab={fileTab}
        />
      )}
      tab={tab}
    />
  );
}

function RootComposeFilePreviewTabContent({
  currentProjectId,
  fileOpenerSource,
  isFocused,
  isPanelOpen,
  onSelectionAddToChat,
  primaryHostId,
  projectSources,
  projects,
  rootPanelEnvironmentId,
  rootPanelThreadId,
  rootProjectHostId,
  tab,
}: RootComposeFilePreviewTabContentProps) {
  const environmentId =
    fileOpenerSource === null
      ? (tab.environmentId ?? rootPanelEnvironmentId)
      : fileOpenerSource.environmentId;

  const environmentQuery = useEnvironment(environmentId, {
    enabled: environmentId !== null,
    staleTime: 5_000,
  });

  const environment = environmentQuery.data;
  const imageThreadId = fileOpenerSource?.threadId ?? rootPanelThreadId;

  const storageThreadId =
    tab.kind === "thread-storage-file-preview"
      ? fileOpenerSource === null
        ? (tab.threadId ?? rootPanelThreadId)
        : fileOpenerSource.threadId
      : null;

  const threadStorageLocationQuery = useThreadStorageLocation(
    storageThreadId ?? "",
    { enabled: storageThreadId !== null },
  );

  const threadStorageRootPath =
    threadStorageLocationQuery.data?.storageRootPath ?? null;

  const projectPreviewId =
    tab.kind === "workspace-file-preview" && tab.environmentId === null
      ? fileOpenerSource?.kind === "workspace"
        ? fileOpenerSource.projectId
        : (tab.projectId ?? currentProjectId)
      : null;

  const previewProjectSources =
    projectPreviewId === null
      ? []
      : projectPreviewId === currentProjectId
        ? projectSources
        : (projects?.find((project) => project.id === projectPreviewId)
            ?.sources ?? []);

  const projectFilePreviewRouting = resolveRootComposeProjectFileRouting({
    fileOpenerSource,
    selectedEnvironmentId: rootPanelEnvironmentId,
    selectedHostId: rootProjectHostId,
  });

  const projectSourceRoutingHostId =
    projectFilePreviewRouting.environmentId === null
      ? (projectFilePreviewRouting.hostId ?? primaryHostId)
      : null;

  const projectPreviewRootPath =
    projectPreviewId === null
      ? null
      : projectFilePreviewRouting.environmentId !== null
        ? (environment?.path ?? null)
        : projectSourceRoutingHostId !== null
          ? (findLocalPathProjectSourceForHost(
              previewProjectSources,
              projectSourceRoutingHostId,
            )?.path ?? null)
          : null;

  const projectPreviewHostId =
    projectPreviewRootPath === null
      ? null
      : projectFilePreviewRouting.environmentId !== null
        ? (environment?.hostId ?? null)
        : projectSourceRoutingHostId;

  const { isLocalDaemonHost } = useHostDaemon();
  const serverOrigin = window.location.origin;

  const environmentOpenContext = resolveEnvironmentOpenContext({
    environment,
    threadEnvironmentIsLocal: environment
      ? isLocalDaemonHost(environment.hostId)
      : false,
    serverOrigin,
  });

  const projectOpenContext = resolveHostOpenContext({
    hostId: projectPreviewHostId,
    isLocal: isLocalDaemonHost(projectPreviewHostId),
    serverOrigin,
  });

  const openContext =
    tab.kind === "workspace-file-preview" && tab.environmentId === null
      ? projectOpenContext
      : environmentOpenContext;

  const { canOpenPreferredFileTarget, openPathInPreferredFileTarget } =
    useLocalOpenTargets({
      enabled: openContext !== null,
      ...(openContext ? { openContext } : {}),
    });

  const workspaceRootPath = environment?.path ?? null;

  const relativeFileRootPath =
    tab.kind === "workspace-file-preview"
      ? tab.environmentId === null
        ? projectPreviewRootPath
        : workspaceRootPath
      : tab.kind === "thread-storage-file-preview"
        ? threadStorageRootPath
        : null;

  const openRelativeFileInEditor = useMemo(
    () =>
      buildOpenInEditorHandler({
        rootPath: relativeFileRootPath,
        canOpenPreferredTarget: canOpenPreferredFileTarget,
        openInPreferredTarget: openPathInPreferredFileTarget,
      }),
    [
      canOpenPreferredFileTarget,
      openPathInPreferredFileTarget,
      relativeFileRootPath,
    ],
  );

  const hostFileLineNumber = getFilePreviewLineRangeStart({
    lineRange: tab.kind === "host-file-preview" ? tab.lineRange : null,
  });

  const openHostFileInEditor =
    tab.kind === "host-file-preview" && canOpenPreferredFileTarget
      ? (path: string) => {
          void openPathInPreferredFileTarget({
            lineNumber: hostFileLineNumber,
            path,
          });
        }
      : undefined;

  const onOpenInEditor =
    tab.kind === "host-file-preview"
      ? openHostFileInEditor
      : openRelativeFileInEditor;

  useAppCommandHandler("workspace.openPreferred", () => {
    if (!isFocused || onOpenInEditor === undefined) return false;
    onOpenInEditor(tab.path);

    return true;
  });

  switch (tab.kind) {
    case "workspace-file-preview": {
      const copyPath = resolveAbsoluteFilePath({
        path: tab.path,
        rootPath:
          tab.environmentId === null
            ? projectPreviewRootPath
            : workspaceRootPath,
      });

      return tab.environmentId !== null ? (
        <LazyFilePreviewTabContent
          variant="workspace"
          activePath={tab.path}
          copyPath={copyPath}
          environmentId={tab.environmentId}
          isPanelOpen={isPanelOpen}
          lineRange={tab.lineRange}
          onOpenInEditor={onOpenInEditor}
          onSelectionAddToChat={onSelectionAddToChat}
          source={tab.source}
          statusLabel={tab.statusLabel}
          threadId={imageThreadId}
        />
      ) : projectPreviewId !== null ? (
        <LazyFilePreviewTabContent
          variant="project"
          activePath={tab.path}
          copyPath={copyPath}
          environmentId={projectFilePreviewRouting.environmentId}
          hostId={projectFilePreviewRouting.hostId}
          isPanelOpen={isPanelOpen}
          lineRange={tab.lineRange}
          onOpenInEditor={onOpenInEditor}
          onSelectionAddToChat={onSelectionAddToChat}
          projectId={projectPreviewId}
          rootPath={projectPreviewRootPath}
          threadId={imageThreadId}
        />
      ) : (
        <LazyFilePreview
          path={tab.path}
          copyPath={copyPath}
          onOpenInEditor={onOpenInEditor}
          state={{ kind: "loading" }}
        />
      );
    }

    case "host-file-preview": {
      const threadId =
        fileOpenerSource === null
          ? (tab.threadId ?? rootPanelThreadId)
          : fileOpenerSource.threadId;

      return threadId && environmentId ? (
        <LazyFilePreviewTabContent
          variant="host"
          activePath={tab.path}
          copyPath={tab.path}
          environmentId={environmentId}
          isPanelOpen={isPanelOpen}
          lineRange={tab.lineRange}
          onOpenInEditor={onOpenInEditor}
          onSelectionAddToChat={onSelectionAddToChat}
          threadId={threadId}
        />
      ) : (
        <LazyFilePreview
          path={tab.path}
          copyPath={tab.path}
          onOpenInEditor={onOpenInEditor}
          state={{ kind: "loading" }}
        />
      );
    }

    case "thread-storage-file-preview": {
      const copyPath = resolveAbsoluteFilePath({
        path: tab.path,
        rootPath: threadStorageRootPath,
      });

      return storageThreadId ? (
        <LazyFilePreviewTabContent
          variant="thread-storage"
          activePath={tab.path}
          copyPath={copyPath}
          isPanelOpen={isPanelOpen}
          lineRange={tab.lineRange}
          onOpenInEditor={onOpenInEditor}
          onSelectionAddToChat={onSelectionAddToChat}
          threadId={storageThreadId}
        />
      ) : (
        <LazyFilePreview
          path={tab.path}
          copyPath={copyPath}
          onOpenInEditor={onOpenInEditor}
          state={{ kind: "loading" }}
        />
      );
    }
  }
}
