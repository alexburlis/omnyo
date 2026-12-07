import {
  ProjectSidebarItems,
  SidebarCoworkersSection,
  projectSidebarClaims,
} from "./ProjectSidebarItems.js";
import { experimental_useProjectSidebarItems } from "@omnyo/plugin-sdk/app";
import {
  ThreadListVisibility,
  ThreadListMore,
  ThreadListVisibilityGroupScope,
  ThreadListVisibilityMenuItems,
  type ThreadListVisibilityGroup,
} from "./ThreadListVisibility.js";
import { SidebarThreadSelection } from "./SidebarThreadSelection.js";
import { chatGroupRenameId } from "./ChatGroupRow.js";
import { SidebarDraftPresenceSync } from "./sidebarDraftPresence.js";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { toast } from "sonner";
import type { SidebarThread } from "../model/sidebar-thread.js";
import {
  createHandoffLineageStore,
  HandoffLineageContext,
} from "../model/handoff-lineage.js";
import {
  experimental_useProviders,
  experimental_useAppNavigate,
  useSdk,
  type PluginSidebarThreadsState,
} from "@omnyo/plugin-sdk/app";
import {
  SidebarRenameProvider,
  useSidebarRename,
  useSidebarRenameState,
} from "../rows/SidebarInlineRename.js";
import { useDialogState } from "@/components/ui/use-dialog-state";
import { ThreadRowNavigationProvider } from "../rows/threadRowNavigation.js";
import { SidebarProvidersContext } from "../rows/ThreadRow.js";
import {
  buildProjectThreadGroups,
  getProjectThreadItemDescendants,
  type ProjectThreadNode,
} from "../model/project-thread-groups.js";
import { getCollapsedChildActivity } from "../model/thread-activity.js";
import { useSectionThreadDnd } from "../dnd/useSectionThreadDnd.js";
import { useNestDropPreview } from "../dnd/useNestDropPreview.js";
import {
  getErrorCode,
  getMutationErrorMessage,
} from "../ui/mutation-errors.js";
import { cn } from "@/lib/utils";
import { ThreadSectionCreateDialog } from "./ThreadSectionCreateDialog.js";
import { ThreadListNotice } from "./ThreadListNotice.js";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@/components/ui/confirm-delete-dialog";
import { Button } from "@/components/ui/button";
import { COARSE_POINTER_ROW_ACTION_SIZE_CLASS } from "@/components/ui/coarse-pointer-sizing";
import { Skeleton } from "@/components/ui/skeleton";
import {
  SidebarContentElementProvider,
  SidebarStickyStack,
} from "../ui/sidebar.js";
import {
  ChronologicalSectionThreadSections,
  ProjectThreadTree,
} from "./ProjectRow.js";
import type { ProjectThreadListState } from "./ProjectRow.js";
import { buildMachineThreadGroups } from "../model/machine-thread-groups.js";
import { buildPinnedSidebarState } from "../model/pinned-sidebar-threads.js";
import { buildShelfRootNodes } from "../model/sidebar-thread-lifecycle.js";
import {
  CHRONOLOGICAL_CONTAINER_ID,
  compareByCreatedAtDescending,
  compareStandardThreads,
  isRunningThread,
  createSidebarProjectIdResolver,
  isSidebarProjectThread,
  type ChatGroupDefinition,
  type ProjectThreadItem,
  type SidebarSectionDefinition,
  type ThreadComparator,
} from "../model/project-thread-groups.js";
import type {
  CollapsibleSidebarSectionId,
  SidebarSectionId,
} from "../model/sidebar-section-id.js";
import {
  buildSidebarEntitySectionId,
  insertSidebarSectionAfter,
} from "../model/sidebar-section-order.js";
import {
  SortableProjectRow,
  type ProjectListRowModel,
} from "./ProjectListProjects.js";
import {
  PinnedThreadTree,
  type PinnedThreadTreeProps,
} from "./PinnedThreadTree.js";
import {
  collapsedEnvironmentIdsAtom,
  collapsedProjectIdsAtom,
  collapsedSidebarSectionIdsAtom,
  sidebarChronologicalSortAtom,
  sidebarGroupThreadsByEnvironmentAtom,
  sidebarSortDirectionAtom,
  sidebarCollapsedMachinesAtom,
  sidebarManualSectionOrderAtom,
  sidebarOrganizationModeAtom,
  sidebarShelfExpandedAtom,
  sidebarShowEmptyProjectsAtom,
} from "../preferences/atoms.js";
import type {
  ChronologicalSort as SidebarChronologicalSort,
  OrganizationMode as SidebarOrganizationMode,
  PreferenceValue,
  SortDirection as SidebarSortDirection,
} from "../../shared/preferences.js";
import { usePreferencesReady } from "../preferences/PreferencesSync.js";
import {
  SidebarHeaderActionsProvider,
  SidebarHeaderControls,
  SidebarSectionMenuItems,
} from "./SidebarHeaderControls.js";
import {
  renderBuiltInSidebarSection,
  SortableSidebarSection,
  type BuiltInSidebarSectionOptions,
  type BuiltInSidebarSectionOptionsById,
} from "./BuiltInSidebarSection.js";
import { ReorderableSidebarSectionOrderList } from "./ReorderableSidebarSectionOrderList.js";
import {
  ShelfThreadTree,
  type ShelfThreadTreeProps,
} from "./ShelfThreadTree.js";
import { useSidebarModeSectionOrder } from "./useSidebarModeSectionOrder.js";
import { useReadStatusGrouping } from "./useReadStatusGrouping.js";
import { haveSameOrder } from "../model/stored-order.js";
import {
  SidebarProjectNamesContext,
  useSidebarProjectNames,
  useSidebarData,
  useSidebarMachineHosts,
  type SidebarProject,
} from "../model/use-sidebar-data.js";

export interface ProjectListProps {
  activeThreadId: string | null;
  scopeProjectId: string | null;
  onProjectSelect?: () => void;
}

interface ProjectListShellProps {
  activeThreadId?: string;
  children: ReactNode;
}

interface ProjectListNavigationLoadingRowProps {
  textWidthClassName: string;
}

type ThreadListStatus = "loading" | "ready" | "unavailable";

interface ProjectThreadListStateArgs {
  status: ThreadListStatus;
  threads: SidebarThread[] | undefined;
}

interface ToggleCollapsedIdListArgs {
  current: string[];
  id: string;
}

type ToggleCollapsedId = (id: string) => void;

type ToggleCollapsedSidebarSectionId = (
  id: CollapsibleSidebarSectionId,
) => void;

type OpenSidebarMenu = `displayOptions:${string}` | null;

type CollapsedSectionsEntry = PreferenceValue<"collapsedSections">[number];

function isCollapsedSectionsEntry(
  value: string,
): value is CollapsedSectionsEntry {
  return value === "pinned" || value === "threads";
}

const EMPTY_PROJECT_THREAD_LIST_STATE: ProjectThreadListState = {
  status: "loading",
};

const EMPTY_THREAD_LIST: SidebarThread[] = [];

const EMPTY_SECTION_DEFINITIONS: readonly SidebarSectionDefinition[] = [];

function getProjectThreadListState({
  status,
  threads,
}: ProjectThreadListStateArgs): ProjectThreadListState {
  switch (status) {
    case "ready":
      return {
        status: "ready",
        threads: threads ?? [],
      };
    case "unavailable":
      return { status: "unavailable" };
    case "loading":
      return EMPTY_PROJECT_THREAD_LIST_STATE;
  }
}

function toggleCollapsedIdList({
  current,
  id,
}: ToggleCollapsedIdListArgs): string[] {
  const next = new Set(current);

  if (next.has(id)) {
    next.delete(id);
  } else {
    next.add(id);
  }

  return Array.from(next);
}

function normalizeCollapsedSidebarSectionIds(
  sectionIds: readonly CollapsedSectionsEntry[],
): CollapsedSectionsEntry[] {
  const seen = new Set<CollapsedSectionsEntry>();
  const normalized: CollapsedSectionsEntry[] = [];

  for (const sectionId of sectionIds) {
    if (!isCollapsedSectionsEntry(sectionId) || seen.has(sectionId)) {
      continue;
    }

    seen.add(sectionId);
    normalized.push(sectionId);
  }

  return normalized;
}

type ActiveRename = ReturnType<typeof useSidebarRenameState>;

function getThreadSortTitle(
  thread: SidebarThread,
  rename: ActiveRename,
): string {
  return rename?.kind === "thread" && rename.id === thread.id
    ? rename.name
    : thread.displayTitle;
}

function compareByTitleAscending(
  left: SidebarThread,
  right: SidebarThread,
  rename: ActiveRename = null,
): number {
  const titleDelta = getThreadSortTitle(left, rename).localeCompare(
    getThreadSortTitle(right, rename),
  );

  if (titleDelta !== 0) {
    return titleDelta;
  }

  return left.id.localeCompare(right.id);
}

function getProjectThreadItemAlphaLabel(
  item: ProjectThreadItem,
  rename: ActiveRename = null,
): string {
  switch (item.kind) {
    case "thread":
      return getThreadSortTitle(item.node.thread, rename);
    case "environment":
      return getThreadSortTitle(item.group.nodes[0].thread, rename);
    case "section":
      return rename?.kind === "section" && rename.id === item.group.id
        ? rename.name
        : item.group.name;
    case "chatGroup":
      return rename?.kind === "section" &&
        rename.id === chatGroupRenameId(item.group.id)
        ? rename.name
        : item.group.name;
  }
}

function compareProjectThreadItemsByTitleAscending(
  left: ProjectThreadItem,
  right: ProjectThreadItem,
  rename: ActiveRename = null,
): number {
  const labelDelta = getProjectThreadItemAlphaLabel(left, rename).localeCompare(
    getProjectThreadItemAlphaLabel(right, rename),
  );

  if (labelDelta !== 0) {
    return labelDelta;
  }

  if (
    (left.kind === "thread" || left.kind === "environment") &&
    (right.kind === "thread" || right.kind === "environment")
  ) {
    const leftThread =
      left.kind === "thread" ? left.node.thread : left.group.nodes[0].thread;

    const rightThread =
      right.kind === "thread" ? right.node.thread : right.group.nodes[0].thread;

    const threadIdDelta = leftThread.id.localeCompare(rightThread.id);

    if (threadIdDelta !== 0) {
      return threadIdDelta;
    }
  }

  const kindDelta = left.kind.localeCompare(right.kind);

  if (kindDelta !== 0) {
    return kindDelta;
  }

  if (left.kind === "section" && right.kind === "section") {
    return left.group.key.localeCompare(right.group.key);
  }

  return left.kind === "chatGroup" && right.kind === "chatGroup"
    ? left.group.id.localeCompare(right.group.id)
    : 0;
}

export function getSidebarThreadComparator(
  sort: SidebarChronologicalSort,
  direction: SidebarSortDirection = "default",
  rename: ActiveRename = null,
): ThreadComparator {
  const normalizedSort = sort === "none" ? "updated" : sort;

  const multiplier =
    direction === "default" ||
    direction === (normalizedSort === "alpha" ? "ascending" : "descending")
      ? 1
      : -1;

  if (normalizedSort === "alpha") {
    const comparator: ThreadComparator = (left, right) =>
      multiplier * compareByTitleAscending(left, right, rename);

    comparator.compareItems = (left, right) =>
      multiplier *
      compareProjectThreadItemsByTitleAscending(left, right, rename);

    return comparator;
  }

  const base =
    normalizedSort === "created"
      ? compareByCreatedAtDescending
      : compareStandardThreads;

  return (left, right, level) => {
    const comparison = base(left, right, level);

    if (
      normalizedSort === "updated" &&
      isRunningThread(left) !== isRunningThread(right)
    ) {
      return comparison;
    }

    return multiplier * comparison;
  };
}

function getSectionMutationErrorMessage(
  error: unknown,
  fallbackMessage: string,
): string {
  if (getErrorCode(error) === "section_name_conflict") {
    return "Section name already exists.";
  }

  return getMutationErrorMessage({ error, fallbackMessage });
}

export function ProjectListNavigationLoadingState() {
  return (
    <div
      aria-label="Loading sidebar navigation"
      className="space-y-1.5 px-2 pt-1"
    >
      <ProjectListNavigationLoadingRow textWidthClassName="w-2/3" />
      <ProjectListNavigationLoadingRow textWidthClassName="w-1/2" />
    </div>
  );
}

function ProjectListNavigationLoadingRow({
  textWidthClassName,
}: ProjectListNavigationLoadingRowProps) {
  return (
    <div
      data-sidebar="navigation-loading-row"
      className="flex h-7 items-center gap-2 rounded-md"
    >
      <Skeleton className="size-4 shrink-0 rounded-md bg-sidebar-border/60" />
      <Skeleton
        className={cn(
          "h-3 rounded-sm bg-sidebar-border/50",
          textWidthClassName,
        )}
      />
    </div>
  );
}

function LoadMoreThreadsButton({
  label,
  paging,
}: {
  label: string;
  paging: NonNullable<PluginSidebarThreadsState["experimental_archived"]>;
}) {
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={paging.isFetchingNextPage}
      onClick={() => void paging.fetchNextPage()}
      aria-label={label}
    >
      {paging.isFetchingNextPage
        ? "Loading…"
        : paging.isFetchNextPageError
          ? "Retry loading"
          : "Show more"}
    </Button>
  );
}

export function ProjectListShell({
  activeThreadId,
  children,
}: ProjectListShellProps) {
  return (
    <ThreadRowNavigationProvider>
      <SidebarContentElementProvider>
        <SidebarStickyStack data-sidebar-sticky-density="compact-actions">
          <SidebarThreadSelection activeThreadId={activeThreadId}>
            {children}
          </SidebarThreadSelection>
        </SidebarStickyStack>
      </SidebarContentElementProvider>
    </ThreadRowNavigationProvider>
  );
}

interface BuiltInSectionRenderState {
  collapsedSectionIds: ReadonlySet<CollapsibleSidebarSectionId>;
  onToggleCollapsed: (id: CollapsibleSidebarSectionId) => void;
  showPinnedSection: boolean;
  shelfSection: BuiltInSidebarSectionOptions;
  showShelfSection: boolean;
}

interface ActiveSidebarModeSectionsProps {
  mode: SidebarOrganizationMode;
  renderChronological: () => ReactNode;
  renderMachine: () => ReactNode;
  renderProject: () => ReactNode;
}

export function ActiveSidebarModeSections({
  mode,
  renderChronological,
  renderMachine,
  renderProject,
}: ActiveSidebarModeSectionsProps) {
  if (mode === "machine") return renderMachine();

  if (mode === "chronological") return renderChronological();

  return renderProject();
}

interface GroupedModePinnedProps {
  pinnedReorderPending: boolean;
  pinnedRootItems: readonly ProjectThreadItem[];
  pinnedRootNodes: readonly ProjectThreadNode[];
  pinnedThreads: readonly SidebarThread[];
  onReorderPinnedThread: NonNullable<
    PinnedThreadTreeProps["onReorderPinnedRoot"]
  >;
}

function buildGroupSectionItem(
  id: string,
  key: SidebarSectionId,
  name: string,
  threads: readonly SidebarThread[],
  compareThreads: ThreadComparator,
  groupThreadsByEnvironment: boolean,
  chatGroups: readonly ChatGroupDefinition[] = [],
): Extract<ProjectThreadItem, { kind: "section" }> {
  const items = buildProjectThreadGroups(
    threads,
    compareThreads,
    groupThreadsByEnvironment,
    chatGroups,
  );

  return {
    kind: "section",
    group: {
      id,
      key,
      name,
      items,
      threadCount: getProjectThreadItemDescendants(items).length,
      activity: getCollapsedChildActivity(threads),
    },
  };
}

function useGroupedModeThreadDnd({
  containerProjectId,
  compareThreads,
  order,
  onOrderChange,
  pinned,
  rootItems,
  threads,
}: {
  containerProjectId?: string;
  compareThreads: ThreadComparator;
  order: readonly SidebarSectionId[];
  onOrderChange: (order: SidebarSectionId[]) => void;
  pinned: GroupedModePinnedProps;
  rootItems: readonly ProjectThreadItem[];
  threads: readonly SidebarThread[];
}) {
  const threadDnd = useSectionThreadDnd({
    containerId: CHRONOLOGICAL_CONTAINER_ID,
    containerProjectId,
    enabled: true,
    rootItems,
    topLevelSectionOrder: order,
    onTopLevelSectionOrderChange: onOrderChange,
    groups: true,
    pinnedReorderPending: pinned.pinnedReorderPending,
    pinnedThreads: pinned.pinnedThreads,
    pinnedRootItems: pinned.pinnedRootItems,
    pinnedRootNodes: pinned.pinnedRootNodes,
    onReorderPinnedThread: pinned.onReorderPinnedThread,
  });

  return useNestDropPreview({
    compareThreads,
    pinnedRootNodes: pinned.pinnedRootNodes,
    sectionDnd: threadDnd,
    sections: EMPTY_SECTION_DEFINITIONS,
    threads,
  });
}

function GroupedModeSections({
  visibilityGroups,
  order,
  persistedOrder,
  onOrderChange,
  label,
  selectedThreadId,
  threadDnd,
  builtInSections,
  reorderDisabled,
  collapsedSectionIds,
  onToggleCollapsed,
  showPinnedSection,
  renderEntitySection,
}: {
  visibilityGroups: ThreadListVisibilityGroup[];
  order: readonly SidebarSectionId[];
  persistedOrder: readonly SidebarSectionId[];
  onOrderChange: (order: SidebarSectionId[]) => void;
  label: string;
  selectedThreadId?: string;
  threadDnd: ReturnType<typeof useGroupedModeThreadDnd>;
  builtInSections: BuiltInSidebarSectionOptionsById;
  reorderDisabled: boolean;
  collapsedSectionIds: BuiltInSectionRenderState["collapsedSectionIds"];
  onToggleCollapsed: BuiltInSectionRenderState["onToggleCollapsed"];
  showPinnedSection: boolean;
  renderEntitySection: (
    sectionId: SidebarSectionId,
    consumeClickSuppression: () => boolean,
  ) => ReactNode;
}) {
  return (
    <ThreadListVisibility
      groups={visibilityGroups}
      order={persistedOrder}
      onOrderChange={onOrderChange}
      label={label}
      selectedThreadId={selectedThreadId}
    >
      <ReorderableSidebarSectionOrderList order={order} threadDnd={threadDnd}>
        {(sectionId, consumeClickSuppression) => {
          const builtInSection = renderBuiltInSidebarSection({
            sectionId,
            sections: builtInSections,
            disabled: reorderDisabled,
            collapsedSectionIds,
            onToggleCollapsed,
            consumeClickSuppression,
            showPinnedSection,
          });

          if (builtInSection !== undefined) {
            return sectionId === "threads" ? (
              <ThreadListVisibilityGroupScope key={sectionId} id={sectionId}>
                {builtInSection}
              </ThreadListVisibilityGroupScope>
            ) : (
              builtInSection
            );
          }

          return renderEntitySection(sectionId, consumeClickSuppression);
        }}
      </ReorderableSidebarSectionOrderList>
      <ThreadListMore />
    </ThreadListVisibility>
  );
}

interface ProjectModeSectionsProps
  extends BuiltInSectionRenderState, GroupedModePinnedProps {
  collapsedEnvironmentIds: Set<string>;
  compareThreads: ThreadComparator;
  effectivePinnedThreadIds: ReadonlySet<string>;
  onCreateProjectThread: (projectId: string) => void;
  onProjectSelect?: () => void;
  onToggleEnvironmentCollapsed: ToggleCollapsedId;
  personalProjectId: string | null;
  pinnedSection: BuiltInSidebarSectionOptions;
  projects: readonly SidebarProject[];
  selectedThreadId?: string;
  status: ThreadListStatus;
  threads: SidebarThread[];
  threadsSection: Omit<BuiltInSidebarSectionOptions, "content">;
}

function ProjectModeSections({
  collapsedEnvironmentIds,
  collapsedSectionIds,
  compareThreads,
  effectivePinnedThreadIds,
  onCreateProjectThread,
  onProjectSelect,
  onToggleCollapsed,
  onToggleEnvironmentCollapsed,
  pinnedReorderPending,
  pinnedRootItems,
  pinnedRootNodes,
  pinnedSection,
  pinnedThreads,
  onReorderPinnedThread,
  personalProjectId,
  projects,
  selectedThreadId,
  shelfSection,
  showPinnedSection,
  showShelfSection,
  status,
  threads,
  threadsSection,
}: ProjectModeSectionsProps) {
  const sidebarItems = experimental_useProjectSidebarItems();
  const { chatGroups } = useSidebarData();

  const hasPersonalItems = sidebarItems.some(
    (group) => group.projectId === personalProjectId && group.items.length > 0,
  );

  const groupThreadsByEnvironment = useAtomValue(
    sidebarGroupThreadsByEnvironmentAtom,
  );

  const [collapsedProjectIdList, setCollapsedProjectIdList] = useAtom(
    collapsedProjectIdsAtom,
  );

  const collapsedProjectIds = useMemo(
    () => new Set(collapsedProjectIdList),
    [collapsedProjectIdList],
  );

  const toggleProjectCollapsed = useCallback<ToggleCollapsedId>(
    (projectId) => {
      setCollapsedProjectIdList((current) =>
        toggleCollapsedIdList({ current, id: projectId }),
      );
    },
    [setCollapsedProjectIdList],
  );

  const threadsByProject = useMemo(() => {
    const grouped = new Map<string, SidebarThread[]>();

    const resolveSidebarProjectId = createSidebarProjectIdResolver(
      new Map(threads.map((thread) => [thread.id, thread])),
    );

    for (const thread of threads) {
      if (effectivePinnedThreadIds.has(thread.id)) continue;
      const sidebarProjectId = resolveSidebarProjectId(thread);
      const existing = grouped.get(sidebarProjectId);

      if (existing) {
        existing.push(thread);
      } else {
        grouped.set(sidebarProjectId, [thread]);
      }
    }

    return grouped;
  }, [effectivePinnedThreadIds, threads]);

  const projectRows = useMemo<ProjectListRowModel[]>(
    () =>
      projects
        .filter((project) => !project.isPersonal)
        .map((project) => ({
          project,
          threadListState: getProjectThreadListState({
            status,
            threads: threadsByProject.get(project.id),
          }),
          isActive: false,
        })),
    [projects, status, threadsByProject],
  );

  const projectSectionIds = useMemo(
    () =>
      projectRows.map((row) =>
        buildSidebarEntitySectionId("project", row.project.id),
      ),
    [projectRows],
  );

  const projectRowsBySectionId = useMemo(() => {
    const rows = new Map<SidebarSectionId, ProjectListRowModel>();

    for (const row of projectRows) {
      rows.set(buildSidebarEntitySectionId("project", row.project.id), row);
    }

    return rows;
  }, [projectRows]);

  const personalThreads = useMemo(() => {
    if (personalProjectId === null) return EMPTY_THREAD_LIST;

    return (
      threadsByProject.get(personalProjectId)?.filter(isSidebarProjectThread) ??
      EMPTY_THREAD_LIST
    );
  }, [personalProjectId, threadsByProject]);

  const { onOrderChange, order, persistedOrder } = useSidebarModeSectionOrder({
    mode: "project",
    entitySectionIds: projectSectionIds,
    hasThreadsSection:
      personalThreads.length > 0 ||
      hasPersonalItems ||
      projectRows.length === 0,
    showPinnedSection,
    showShelfSection,
  });

  const reorderDisabled = order.length < 2;

  const personalItems = useMemo(
    () =>
      buildProjectThreadGroups(
        personalThreads,
        compareThreads,
        groupThreadsByEnvironment,
        chatGroups,
      ),
    [chatGroups, compareThreads, groupThreadsByEnvironment, personalThreads],
  );

  const projectGroups = useMemo(
    () =>
      projectRows.map((row) =>
        buildGroupSectionItem(
          row.project.id,
          buildSidebarEntitySectionId("project", row.project.id),
          row.project.name,
          row.threadListState.status === "ready"
            ? row.threadListState.threads
            : EMPTY_THREAD_LIST,
          compareThreads,
          groupThreadsByEnvironment,
          chatGroups,
        ),
      ),
    [chatGroups, compareThreads, groupThreadsByEnvironment, projectRows],
  );

  const projectItemsByProjectId = useMemo(
    () =>
      new Map(
        projectGroups.map((group) => [group.group.id, group.group.items]),
      ),
    [projectGroups],
  );

  const groupRootItems = useMemo<ProjectThreadItem[]>(
    () => [...personalItems, ...projectGroups],
    [personalItems, projectGroups],
  );

  const nonPinnedThreads = useMemo(
    () => threads.filter((thread) => !effectivePinnedThreadIds.has(thread.id)),
    [effectivePinnedThreadIds, threads],
  );

  const threadDnd = useGroupedModeThreadDnd({
    containerProjectId: personalProjectId ?? undefined,
    compareThreads,
    order,
    onOrderChange,
    pinned: {
      pinnedReorderPending,
      pinnedRootItems,
      pinnedRootNodes,
      pinnedThreads,
      onReorderPinnedThread,
    },
    rootItems: groupRootItems,
    threads: nonPinnedThreads,
  });

  const builtInSections: BuiltInSidebarSectionOptionsById = {
    pinned: pinnedSection,
    threads: {
      ...threadsSection,
      activity: getCollapsedChildActivity(personalThreads),
      collapsedThreads: personalThreads,
      content: (
        <>
          {personalProjectId !== null && (
            <ProjectSidebarItems
              projectId={personalProjectId}
              filter="non-coworkers"
              onNavigate={onProjectSelect}
            />
          )}
          <ProjectThreadTree
            projectId={personalProjectId ?? undefined}
            dndParentKey={CHRONOLOGICAL_CONTAINER_ID}
            rootItems={personalItems}
            threadListState={getProjectThreadListState({
              status,
              threads: personalThreads,
            })}
            selectedThreadId={selectedThreadId}
            collapsedEnvironmentIds={collapsedEnvironmentIds}
            compareThreads={compareThreads}
            onProjectSelect={onProjectSelect}
            onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
          />
        </>
      ),
    },
    shelf: shelfSection,
  };

  const visibilityGroups: ThreadListVisibilityGroup[] = [
    {
      id: "threads",
      title: "Threads",
      threads: personalThreads,
      onNewThread:
        personalProjectId === null
          ? undefined
          : () => onCreateProjectThread(personalProjectId),
      renderContent: (close: () => void) => (
        <>
          {personalProjectId !== null && (
            <ProjectSidebarItems
              projectId={personalProjectId}
              filter="non-coworkers"
              onNavigate={() => {
                close();
                onProjectSelect?.();
              }}
            />
          )}
          <ProjectThreadTree
            projectId={personalProjectId ?? undefined}
            rootItems={personalItems}
            threadListState={getProjectThreadListState({
              status,
              threads: personalThreads,
            })}
            selectedThreadId={selectedThreadId}
            collapsedEnvironmentIds={collapsedEnvironmentIds}
            compareThreads={compareThreads}
            onProjectSelect={() => {
              close();
              onProjectSelect?.();
            }}
            onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
          />
        </>
      ),
    },
    ...projectRows.map((row) => {
      const id = buildSidebarEntitySectionId("project", row.project.id);
      const items = projectItemsByProjectId.get(row.project.id) ?? [];

      return {
        id,
        title: row.project.name,
        threads: getProjectThreadItemDescendants(items),
        onNewThread: () => onCreateProjectThread(row.project.id),
        renderContent: (close: () => void) => (
          <>
            <ProjectSidebarItems
              projectId={row.project.id}
              filter="non-coworkers"
              onNavigate={() => {
                close();
                onProjectSelect?.();
              }}
            />
            <ProjectThreadTree
              projectId={row.project.id}
              rootItems={items}
              threadListState={row.threadListState}
              selectedThreadId={selectedThreadId}
              collapsedEnvironmentIds={collapsedEnvironmentIds}
              compareThreads={compareThreads}
              onProjectSelect={() => {
                close();
                onProjectSelect?.();
              }}
              onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
            />
          </>
        ),
      };
    }),
  ];

  return (
    <>
      <SidebarCoworkersSection
        projects={projects}
        onNavigate={onProjectSelect}
      />
      <GroupedModeSections
        visibilityGroups={visibilityGroups}
        order={order}
        persistedOrder={persistedOrder}
        onOrderChange={onOrderChange}
        label="Projects"
        selectedThreadId={selectedThreadId}
        threadDnd={threadDnd}
        builtInSections={builtInSections}
        reorderDisabled={reorderDisabled}
        collapsedSectionIds={collapsedSectionIds}
        onToggleCollapsed={onToggleCollapsed}
        showPinnedSection={showPinnedSection}
        renderEntitySection={(sectionId, consumeClickSuppression) => {
          const row = projectRowsBySectionId.get(sectionId);

          if (!row) return null;

          return (
            <ThreadListVisibilityGroupScope key={sectionId} id={sectionId}>
              <SortableProjectRow
                sortableId={sectionId}
                project={row.project}
                rootItems={projectItemsByProjectId.get(row.project.id)}
                threadListState={row.threadListState}
                selectedThreadId={selectedThreadId}
                isActive={row.isActive}
                isCollapsed={collapsedProjectIds.has(row.project.id)}
                collapsedEnvironmentIds={collapsedEnvironmentIds}
                compareThreads={compareThreads}
                onProjectSelect={onProjectSelect}
                onCreateProjectThread={onCreateProjectThread}
                onToggleProjectCollapsed={toggleProjectCollapsed}
                onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
                reorderDisabled={reorderDisabled}
                consumeProjectClickSuppression={consumeClickSuppression}
              />
            </ThreadListVisibilityGroupScope>
          );
        }}
      />
    </>
  );
}

interface SectionModeSectionsProps extends BuiltInSectionRenderState {
  collapsedEnvironmentIds: Set<string>;
  compareThreads: ThreadComparator;
  sections: readonly SidebarSectionDefinition[];
  onCreateThread: () => void;
  onCreateThreadInSection: (sectionId: string) => void;
  onProjectSelect?: () => void;
  onRemoveSection: (section: SidebarSectionDefinition) => void;
  onToggleEnvironmentCollapsed: ToggleCollapsedId;
  pinnedSection: BuiltInSidebarSectionOptions;
  pinnedReorderPending: boolean;
  pinnedRootItems: readonly ProjectThreadItem[];
  pinnedRootNodes: readonly ProjectThreadNode[];
  pinnedThreads: readonly SidebarThread[];
  onReorderPinnedThread: NonNullable<
    PinnedThreadTreeProps["onReorderPinnedRoot"]
  >;
  selectedThreadId?: string;
  status: ThreadListStatus;
  threads: SidebarThread[];
  threadsSection: Omit<BuiltInSidebarSectionOptions, "content">;
  effectivePinnedThreadIds: ReadonlySet<string>;
}

function SectionModeSections({
  collapsedEnvironmentIds,
  collapsedSectionIds,
  compareThreads,
  effectivePinnedThreadIds,
  sections,
  onCreateThread,
  onCreateThreadInSection,
  onProjectSelect,
  onRemoveSection,
  onToggleCollapsed,
  onToggleEnvironmentCollapsed,
  pinnedSection,
  pinnedReorderPending,
  pinnedRootItems,
  pinnedRootNodes,
  pinnedThreads,
  onReorderPinnedThread,
  selectedThreadId,
  shelfSection,
  showPinnedSection,
  showShelfSection,
  status,
  threads,
  threadsSection,
}: SectionModeSectionsProps) {
  const nonPinnedThreads = useMemo(
    () => threads.filter((thread) => !effectivePinnedThreadIds.has(thread.id)),
    [effectivePinnedThreadIds, threads],
  );

  const threadListState = getProjectThreadListState({
    status,
    threads: nonPinnedThreads,
  });

  const threadSectionIds = useMemo(
    () =>
      sections.map((section) =>
        buildSidebarEntitySectionId("section", section.id),
      ),
    [sections],
  );

  const { onOrderChange, order, persistedOrder } = useSidebarModeSectionOrder({
    mode: "chronological",
    entitySectionIds: threadSectionIds,
    showPinnedSection,
    showShelfSection,
  });

  return (
    <ChronologicalSectionThreadSections
      threadListState={threadListState}
      compareThreads={compareThreads}
      sections={sections}
      selectedThreadId={selectedThreadId}
      collapsedEnvironmentIds={collapsedEnvironmentIds}
      onProjectSelect={onProjectSelect}
      onCreateThread={onCreateThread}
      onCreateThreadInSection={onCreateThreadInSection}
      onRemoveSection={onRemoveSection}
      onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
      fullSectionOrder={persistedOrder}
      topLevelSectionOrder={order}
      onTopLevelSectionOrderChange={onOrderChange}
      pinnedReorderPending={pinnedReorderPending}
      pinnedRootItems={pinnedRootItems}
      pinnedRootNodes={pinnedRootNodes}
      pinnedThreads={pinnedThreads}
      onReorderPinnedThread={onReorderPinnedThread}
      builtInSections={{
        pinned: pinnedSection,
        threads: threadsSection,
        shelf: shelfSection,
        collapsedSectionIds,
        onToggleCollapsed,
      }}
    />
  );
}

interface MachineModeSectionsProps
  extends BuiltInSectionRenderState, GroupedModePinnedProps {
  collapsedEnvironmentIds: Set<string>;
  compareThreads: ThreadComparator;
  effectivePinnedThreadIds: ReadonlySet<string>;
  onCreateThread?: () => void;
  onProjectSelect?: () => void;
  onToggleEnvironmentCollapsed: ToggleCollapsedId;
  pinnedSection: BuiltInSidebarSectionOptions;
  renderSectionDisplayOptions: (
    sectionId: SidebarSectionId,
    label: string,
    renameActions?: {
      onRename: () => void;
      onCloseAutoFocus: (event: Event) => void;
    },
    hostId?: string,
  ) => ReactNode;
  isSectionDisplayOptionsOpen: (sectionId: SidebarSectionId) => boolean;
  selectedThreadId?: string;
  status: ThreadListStatus;
  threads: SidebarThread[];
  threadsSection: Omit<BuiltInSidebarSectionOptions, "content">;
}

function MachineSidebarSection({
  hostId,
  canRename,
  renderActions,
  ...props
}: ComponentProps<typeof SortableSidebarSection> & {
  hostId: string;
  canRename: boolean;
  renderActions: MachineModeSectionsProps["renderSectionDisplayOptions"];
}) {
  const sdk = useSdk();

  const rename = useSidebarRename({
    kind: "machine",
    id: hostId,
    ownerKey: `machine:${hostId}`,
    name: props.label,
    label: "Machine name",
    maxLength: 100,
    onSave: (name) => sdk.hosts.update({ hostId, name }),
  });

  if (!canRename) return <SortableSidebarSection {...props} />;

  return (
    <SortableSidebarSection
      {...props}
      disabled={props.disabled || rename.isEditing}
      labelEditor={rename.editor}
      onRename={rename.startEditingFromDoubleClick}
      actions={renderActions(
        props.id,
        props.label,
        {
          onRename: rename.startEditingFromMenu,
          onCloseAutoFocus: rename.onCloseAutoFocus,
        },
        hostId,
      )}
    />
  );
}

export function MachineModeSections({
  collapsedEnvironmentIds,
  collapsedSectionIds,
  compareThreads,
  effectivePinnedThreadIds,
  isSectionDisplayOptionsOpen,
  onCreateThread,
  onProjectSelect,
  onToggleCollapsed,
  onToggleEnvironmentCollapsed,
  pinnedReorderPending,
  pinnedRootItems,
  pinnedRootNodes,
  pinnedSection,
  pinnedThreads,
  onReorderPinnedThread,
  renderSectionDisplayOptions,
  selectedThreadId,
  shelfSection,
  showPinnedSection,
  showShelfSection,
  status,
  threads,
  threadsSection,
}: MachineModeSectionsProps) {
  const groupThreadsByEnvironment = useAtomValue(
    sidebarGroupThreadsByEnvironmentAtom,
  );

  const { hostsById } = useSidebarData();
  const hosts = useSidebarMachineHosts(hostsById);

  const [collapsedMachineKeyList, setCollapsedMachineKeyList] = useAtom(
    sidebarCollapsedMachinesAtom,
  );

  const collapsedMachineKeys = useMemo(
    () => new Set(collapsedMachineKeyList),
    [collapsedMachineKeyList],
  );

  const toggleMachineCollapsed = useCallback<ToggleCollapsedId>(
    (machineKey) => {
      setCollapsedMachineKeyList((current) =>
        toggleCollapsedIdList({ current, id: machineKey }),
      );
    },
    [setCollapsedMachineKeyList],
  );

  const nonPinnedThreads = useMemo(
    () =>
      threads.filter(
        (thread) =>
          !effectivePinnedThreadIds.has(thread.id) &&
          isSidebarProjectThread(thread),
      ),
    [effectivePinnedThreadIds, threads],
  );

  const allThreadsListState = getProjectThreadListState({
    status,
    threads: nonPinnedThreads,
  });

  const machineSections = useMemo(
    () =>
      buildMachineThreadGroups(nonPinnedThreads, hosts).map((group) => ({
        activity: getCollapsedChildActivity(group.threads),
        key: group.key,
        label: group.label,
        threadListState: {
          status: "ready",
          threads: group.threads,
        } satisfies ProjectThreadListState,
      })),
    [hosts, nonPinnedThreads],
  );

  const machineSectionIds = useMemo(
    () =>
      machineSections.map((section) =>
        buildSidebarEntitySectionId("machine", section.key),
      ),
    [machineSections],
  );

  const machineSectionsById = useMemo(
    () =>
      new Map(
        machineSections.map((section) => [
          buildSidebarEntitySectionId("machine", section.key),
          section,
        ]),
      ),
    [machineSections],
  );

  const { onOrderChange, order, persistedOrder } = useSidebarModeSectionOrder({
    mode: "machine",
    entitySectionIds: machineSectionIds,
    hasThreadsSection: machineSections.length === 0,
    showPinnedSection,
    showShelfSection,
  });

  const reorderDisabled = order.length < 2;

  const allThreadItems = useMemo(
    () =>
      machineSections.length === 0
        ? buildProjectThreadGroups(
            nonPinnedThreads,
            compareThreads,
            groupThreadsByEnvironment,
          )
        : [],
    [
      compareThreads,
      groupThreadsByEnvironment,
      machineSections.length,
      nonPinnedThreads,
    ],
  );

  const machineGroups = useMemo(
    () =>
      machineSections.map((section) =>
        buildGroupSectionItem(
          section.key,
          buildSidebarEntitySectionId("machine", section.key),
          section.label,
          section.threadListState.threads,
          compareThreads,
          groupThreadsByEnvironment,
        ),
      ),
    [compareThreads, groupThreadsByEnvironment, machineSections],
  );

  const machineItemsBySectionId = useMemo(
    () =>
      new Map(
        machineGroups.map((group) => [group.group.key, group.group.items]),
      ),
    [machineGroups],
  );

  const groupRootItems = useMemo<ProjectThreadItem[]>(
    () => [...allThreadItems, ...machineGroups],
    [allThreadItems, machineGroups],
  );

  const threadDnd = useGroupedModeThreadDnd({
    compareThreads,
    order,
    onOrderChange,
    pinned: {
      pinnedReorderPending,
      pinnedRootItems,
      pinnedRootNodes,
      pinnedThreads,
      onReorderPinnedThread,
    },
    rootItems: groupRootItems,
    threads: nonPinnedThreads,
  });

  const builtInSections: BuiltInSidebarSectionOptionsById = {
    pinned: pinnedSection,
    threads: {
      ...threadsSection,
      activity: getCollapsedChildActivity(nonPinnedThreads),
      collapsedThreads: nonPinnedThreads,
      content: (
        <ProjectThreadTree
          dndParentKey={CHRONOLOGICAL_CONTAINER_ID}
          rootItems={allThreadItems}
          threadListState={allThreadsListState}
          compareThreads={compareThreads}
          selectedThreadId={selectedThreadId}
          collapsedEnvironmentIds={collapsedEnvironmentIds}
          onProjectSelect={onProjectSelect}
          onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
        />
      ),
    },
    shelf: shelfSection,
  };

  const visibilityGroups: ThreadListVisibilityGroup[] = [
    {
      id: "threads",
      title: "Threads",
      threads: nonPinnedThreads,
      onNewThread: onCreateThread,
      renderContent: (close: () => void) => (
        <ProjectThreadTree
          dndParentKey={CHRONOLOGICAL_CONTAINER_ID}
          rootItems={allThreadItems}
          threadListState={allThreadsListState}
          compareThreads={compareThreads}
          selectedThreadId={selectedThreadId}
          collapsedEnvironmentIds={collapsedEnvironmentIds}
          onProjectSelect={() => {
            close();
            onProjectSelect?.();
          }}
          onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
        />
      ),
    },
    ...machineSections.map((section) => {
      const id = buildSidebarEntitySectionId("machine", section.key);
      const items = machineItemsBySectionId.get(id) ?? [];

      return {
        id,
        title: section.label,
        threads: getProjectThreadItemDescendants(items),
        renderContent: (close: () => void) => (
          <ProjectThreadTree
            rootItems={items}
            threadListState={section.threadListState}
            selectedThreadId={selectedThreadId}
            collapsedEnvironmentIds={collapsedEnvironmentIds}
            compareThreads={compareThreads}
            onProjectSelect={() => {
              close();
              onProjectSelect?.();
            }}
            onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
          />
        ),
      };
    }),
  ];

  return (
    <GroupedModeSections
      visibilityGroups={visibilityGroups}
      order={order}
      persistedOrder={persistedOrder}
      onOrderChange={onOrderChange}
      label="Machines"
      selectedThreadId={selectedThreadId}
      threadDnd={threadDnd}
      builtInSections={builtInSections}
      reorderDisabled={reorderDisabled}
      collapsedSectionIds={collapsedSectionIds}
      onToggleCollapsed={onToggleCollapsed}
      showPinnedSection={showPinnedSection}
      renderEntitySection={(sectionId, consumeClickSuppression) => {
        const section = machineSectionsById.get(sectionId);

        if (!section) return null;

        return (
          <ThreadListVisibilityGroupScope key={sectionId} id={sectionId}>
            <MachineSidebarSection
              hostId={section.key}
              canRename={hostsById.has(section.key)}
              renderActions={renderSectionDisplayOptions}
              id={sectionId}
              label={section.label}
              disabled={reorderDisabled}
              actions={renderSectionDisplayOptions(
                sectionId,
                section.label,
                undefined,
                hostsById.has(section.key) ? section.key : undefined,
              )}
              actionsOpen={isSectionDisplayOptionsOpen(sectionId)}
              actionsMobileAlways
              collapsedActivity={section.activity}
              collapsedThreads={section.threadListState.threads}
              collapseControl={{
                isCollapsed: collapsedMachineKeys.has(section.key),
                onToggleCollapsed: () => toggleMachineCollapsed(section.key),
              }}
              consumeClickSuppression={consumeClickSuppression}
              dropParentKey={sectionId}
            >
              <ProjectThreadTree
                dndParentKey={sectionId}
                rootItems={machineItemsBySectionId.get(sectionId)}
                threadListState={section.threadListState}
                compareThreads={compareThreads}
                selectedThreadId={selectedThreadId}
                collapsedEnvironmentIds={collapsedEnvironmentIds}
                onProjectSelect={onProjectSelect}
                onToggleEnvironmentCollapsed={onToggleEnvironmentCollapsed}
              />
            </MachineSidebarSection>
          </ThreadListVisibilityGroupScope>
        );
      }}
    />
  );
}

function toThreadListStatus(
  status: ReturnType<typeof useSidebarData>["status"],
): ThreadListStatus {
  return status === "error" ? "unavailable" : status;
}

function ProjectListComponent({
  activeThreadId,
  scopeProjectId,
  onProjectSelect,
}: ProjectListProps) {
  const sdk = useSdk();
  const navigate = experimental_useAppNavigate();
  const { providers } = experimental_useProviders();

  const {
    status,
    sections,
    projects: catalogProjects,
    personalProject,
    archived,
    shelved,
  } = useSidebarData();

  const projectNames = useSidebarProjectNames(catalogProjects);
  const [handoffLineage] = useState(createHandoffLineageStore);

  useLayoutEffect(() => {
    handoffLineage.setThreads(
      catalogProjects.flatMap((project) => [
        ...project.threads,
        ...project.shelvedThreads,
      ]),
      activeThreadId,
    );
  }, [activeThreadId, catalogProjects, handoffLineage]);

  const projects = useMemo(
    () =>
      scopeProjectId === null
        ? catalogProjects
        : catalogProjects.filter((project) => project.id === scopeProjectId),
    [catalogProjects, scopeProjectId],
  );

  const personalProjectId = personalProject?.id ?? null;
  const composeProjectId = scopeProjectId ?? personalProjectId;

  const sourceThreads = useMemo<SidebarThread[]>(
    () => projects.flatMap((project) => project.threads),
    [projects],
  );

  const shelvedThreads = useMemo<SidebarThread[]>(
    () => projects.flatMap((project) => project.shelvedThreads),
    [projects],
  );

  const loadedThreads = useMemo(
    () => [...sourceThreads, ...shelvedThreads],
    [shelvedThreads, sourceThreads],
  );

  const preferencesReady = usePreferencesReady();
  const threadListStatus = toThreadListStatus(status);
  const selectedThreadId = activeThreadId ?? undefined;
  const [isPinnedReorderPending, setIsPinnedReorderPending] = useState(false);
  const [isShelfReorderPending, setIsShelfReorderPending] = useState(false);

  const [isCreateThreadSectionPending, setIsCreateThreadSectionPending] =
    useState(false);

  const [isDeleteThreadSectionPending, setIsDeleteThreadSectionPending] =
    useState(false);

  const handleReorderPinnedRoot = useCallback<
    NonNullable<PinnedThreadTreeProps["onReorderPinnedRoot"]>
  >(
    (request, callbacks) => {
      setIsPinnedReorderPending(true);
      void sdk.threads
        .reorderPinned({
          threadId: request.itemId,
          previousThreadId: request.previousItemId,
          nextThreadId: request.nextItemId,
        })
        .catch((error: unknown) => {
          toast.error(
            getMutationErrorMessage({
              error,
              fallbackMessage: "Failed to reorder pinned thread.",
            }),
          );
        })
        .finally(() => {
          setIsPinnedReorderPending(false);
          callbacks.onSettled();
        });
    },
    [sdk],
  );

  const handleReorderShelfRoot = useCallback<ShelfThreadTreeProps["onReorder"]>(
    (request, callbacks) => {
      setIsShelfReorderPending(true);
      void sdk.threads
        .experimental_reorderShelved({
          threadId: request.itemId,
          previousThreadId: request.previousItemId,
          nextThreadId: request.nextItemId,
        })
        .catch((error: unknown) => {
          toast.error(
            getMutationErrorMessage({
              error,
              fallbackMessage: "Failed to reorder the Shelf.",
            }),
          );
        })
        .finally(() => {
          setIsShelfReorderPending(false);
          callbacks.onSettled();
        });
    },
    [sdk],
  );

  const openRootComposeForProject = useCallback(
    (
      projectId: string | null,
      sectionId?: string,
      hostId?: string,
      pinned = false,
    ) => {
      onProjectSelect?.();
      navigate.toCompose({
        ...(projectId !== null ? { projectId } : {}),
        placement: { sectionId: sectionId ?? null, pinned },
        ...(hostId ? { hostId } : {}),
        focusPrompt: true,
      });
    },
    [navigate, onProjectSelect],
  );

  const handleCreateProjectThread = useCallback(
    (projectId: string) => {
      openRootComposeForProject(projectId);
    },
    [openRootComposeForProject],
  );

  const handleCreateProjectlessThread = useCallback(() => {
    openRootComposeForProject(composeProjectId);
  }, [composeProjectId, openRootComposeForProject]);

  const handleCreateThreadInSection = useCallback(
    (sectionId: string) => {
      openRootComposeForProject(scopeProjectId, sectionId);
    },
    [openRootComposeForProject, scopeProjectId],
  );

  const [isSectionCreateDialogOpen, setIsSectionCreateDialogOpen] =
    useState(false);

  const [sectionCreateErrorMessage, setSectionCreateErrorMessage] = useState<
    string | null
  >(null);

  const [sectionCreateAnchorId, setSectionCreateAnchorId] =
    useState<SidebarSectionId | null>(null);

  const sectionDeleteDialog = useDialogState<SidebarSectionDefinition>();
  const setManualSectionOrder = useSetAtom(sidebarManualSectionOrderAtom);

  const handleOpenCreateSectionDialog = useCallback(
    (anchorSectionId?: SidebarSectionId) => {
      setSectionCreateErrorMessage(null);
      setSectionCreateAnchorId(anchorSectionId ?? null);
      setIsSectionCreateDialogOpen(true);
    },
    [],
  );

  const handleCreateSectionDialogOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setSectionCreateErrorMessage(null);
      setIsSectionCreateDialogOpen(false);
    }
  }, []);

  const placeCreatedSectionNextToAnchor = useCallback(
    (createdSectionId: string) => {
      const anchorSectionId = sectionCreateAnchorId;

      if (!anchorSectionId) {
        return;
      }

      const sectionId = buildSidebarEntitySectionId(
        "section",
        createdSectionId,
      );

      setManualSectionOrder(
        (current) =>
          insertSidebarSectionAfter({
            storedOrder: current,
            entitySectionIds: sections.map((section) =>
              buildSidebarEntitySectionId("section", section.id),
            ),
            legacyEntityAnchor: "sections",
            anchorSectionId,
            sectionId,
          }) ?? current,
      );
    },
    [sectionCreateAnchorId, sections, setManualSectionOrder],
  );

  const handleCreateThreadSection = useCallback(
    (name: string) => {
      setSectionCreateErrorMessage(null);
      setIsCreateThreadSectionPending(true);
      void sdk.threadSections
        .create({ name })
        .then((section) => {
          placeCreatedSectionNextToAnchor(section.id);
          setIsSectionCreateDialogOpen(false);
        })
        .catch((error: unknown) =>
          setSectionCreateErrorMessage(
            getSectionMutationErrorMessage(error, "Failed to create section."),
          ),
        )
        .finally(() => setIsCreateThreadSectionPending(false));
    },
    [placeCreatedSectionNextToAnchor, sdk],
  );

  const handleRemoveThreadSection = useCallback(
    (section: SidebarSectionDefinition) => {
      sectionDeleteDialog.onOpen(section);
    },
    [sectionDeleteDialog],
  );

  const handleConfirmRemoveThreadSection = useCallback(() => {
    const section = sectionDeleteDialog.target;

    if (!section) {
      return;
    }

    setIsDeleteThreadSectionPending(true);
    sectionDeleteDialog.onClose();
    void sdk.threadSections
      .delete({ id: section.id })
      .then(() => sectionDeleteDialog.onClose())
      .catch((error: unknown) => {
        toast.error(
          getSectionMutationErrorMessage(error, "Failed to remove section."),
        );
      })
      .finally(() => setIsDeleteThreadSectionPending(false));
  }, [sdk, sectionDeleteDialog]);

  const handleSectionDeleteDialogOpenChange = useCallback(
    (open: boolean) => {
      if (open) {
        return;
      }

      sectionDeleteDialog.onClose();
    },
    [sectionDeleteDialog],
  );

  const [collapsedEnvironmentIdList, setCollapsedEnvironmentIdList] = useAtom(
    collapsedEnvironmentIdsAtom,
  );

  const [collapsedSidebarSectionIdList, setCollapsedSidebarSectionIdList] =
    useAtom(collapsedSidebarSectionIdsAtom);

  const [shelfExpanded, setShelfExpanded] = useAtom(sidebarShelfExpandedAtom);
  const [openSidebarMenu, setOpenSidebarMenu] = useState<OpenSidebarMenu>(null);

  const setSidebarMenuOpen = useCallback(
    (menu: Exclude<OpenSidebarMenu, null>, open: boolean) => {
      setOpenSidebarMenu((current) =>
        open ? menu : current === menu ? null : current,
      );
    },
    [],
  );

  const renderSectionDisplayOptions = (
    sectionId: SidebarSectionId,
    label: string,
    renameActions?: {
      onRename: () => void;
      onCloseAutoFocus: (event: Event) => void;
    },
    hostId?: string,
  ) => {
    const menuId = `displayOptions:${sectionId}` as const;

    return (
      <SidebarHeaderControls
        label={label}
        sectionId={sectionId}
        onNewThread={
          hostId
            ? () =>
                openRootComposeForProject(composeProjectId, undefined, hostId)
            : () =>
                openRootComposeForProject(
                  sectionId === "pinned" ? scopeProjectId : composeProjectId,
                  undefined,
                  undefined,
                  sectionId === "pinned",
                )
        }
        open={openSidebarMenu === menuId}
        onOpenChange={(open) => setSidebarMenuOpen(menuId, open)}
        onCloseAutoFocus={renameActions?.onCloseAutoFocus}
      >
        {renameActions ? (
          <SidebarSectionMenuItems onRename={renameActions.onRename} />
        ) : (
          <ThreadListVisibilityMenuItems leadingSeparator={false} />
        )}
      </SidebarHeaderControls>
    );
  };

  const isSectionDisplayOptionsOpen = (sectionId: SidebarSectionId) =>
    openSidebarMenu === `displayOptions:${sectionId}`;

  const organizationMode = useAtomValue(sidebarOrganizationModeAtom);

  const groupThreadsByEnvironment = useAtomValue(
    sidebarGroupThreadsByEnvironmentAtom,
  );

  const [chronologicalSort, setChronologicalSort] = useAtom(
    sidebarChronologicalSortAtom,
  );

  const sortDirection = useAtomValue(sidebarSortDirectionAtom);
  const activeRename = useSidebarRenameState();

  const baseThreadComparator = useMemo<ThreadComparator>(
    () =>
      getSidebarThreadComparator(
        chronologicalSort,
        sortDirection,
        activeRename,
      ),
    [chronologicalSort, sortDirection, activeRename],
  );

  const { comparator: sidebarThreadComparator } = useReadStatusGrouping({
    threads: loadedThreads,
    selectedThreadId,
    comparator: baseThreadComparator,
  });

  const collapsedEnvironmentIds = useMemo(
    () => new Set(collapsedEnvironmentIdList),
    [collapsedEnvironmentIdList],
  );

  const normalizedCollapsedSidebarSectionIds = useMemo(
    () => normalizeCollapsedSidebarSectionIds(collapsedSidebarSectionIdList),
    [collapsedSidebarSectionIdList],
  );

  const collapsedSidebarSectionIds = useMemo(
    () =>
      new Set<CollapsibleSidebarSectionId>(
        shelfExpanded
          ? normalizedCollapsedSidebarSectionIds
          : [...normalizedCollapsedSidebarSectionIds, "shelf"],
      ),
    [normalizedCollapsedSidebarSectionIds, shelfExpanded],
  );

  useEffect(() => {
    if (
      haveSameOrder(
        collapsedSidebarSectionIdList,
        normalizedCollapsedSidebarSectionIds,
      )
    ) {
      return;
    }

    setCollapsedSidebarSectionIdList(normalizedCollapsedSidebarSectionIds);
  }, [
    collapsedSidebarSectionIdList,
    normalizedCollapsedSidebarSectionIds,
    setCollapsedSidebarSectionIdList,
  ]);
  useEffect(() => {
    if (chronologicalSort === "none") {
      setChronologicalSort("updated");
    }
  }, [chronologicalSort, setChronologicalSort]);

  const projectSidebarGroups = experimental_useProjectSidebarItems();

  const showEmptyProjects = useAtomValue(sidebarShowEmptyProjectsAtom);

  const sourcePinnedSidebarState = useMemo(
    () =>
      buildPinnedSidebarState({
        groupEnvironmentThreads: groupThreadsByEnvironment,
        threads: sourceThreads,
      }),
    [groupThreadsByEnvironment, sourceThreads],
  );

  const projectModeProjects = useMemo(() => {
    if (
      organizationMode !== "project" ||
      showEmptyProjects ||
      threadListStatus !== "ready"
    )
      return projects;

    const resolveProject = createSidebarProjectIdResolver(
      new Map(sourceThreads.map((thread) => [thread.id, thread])),
    );

    const populatedProjects = new Set(
      sourceThreads
        .filter(
          (thread) =>
            !sourcePinnedSidebarState.effectivePinnedThreadIds.has(thread.id) &&
            isSidebarProjectThread(thread),
        )
        .map(resolveProject),
    );

    const contributedContent = new Set(
      projectSidebarGroups
        .filter((group) =>
          group.items.some(
            (item) =>
              item.threadId !== undefined || (item.children?.length ?? 0) > 0,
          ),
        )
        .map((group) => group.projectId),
    );

    return projects.filter(
      (project) =>
        project.isPersonal ||
        populatedProjects.has(project.id) ||
        contributedContent.has(project.id),
    );
  }, [
    projects,
    organizationMode,
    projectSidebarGroups,
    showEmptyProjects,
    threadListStatus,
    sourceThreads,
    sourcePinnedSidebarState,
  ]);

  const threads = useMemo(() => {
    if (organizationMode !== "project") return sourceThreads;

    const claims = projectSidebarClaims(
      projectSidebarGroups,
      new Set(projectModeProjects.map((project) => project.id)),
    );

    const filtered = sourceThreads.filter(
      (thread) => !claims.get(thread.projectId)?.has(thread.id),
    );

    return filtered.length === sourceThreads.length ? sourceThreads : filtered;
  }, [
    organizationMode,
    sourceThreads,
    projectSidebarGroups,
    projectModeProjects,
  ]);

  const pinnedSidebarState = useMemo(
    () =>
      threads === sourceThreads
        ? sourcePinnedSidebarState
        : buildPinnedSidebarState({
            groupEnvironmentThreads: groupThreadsByEnvironment,
            threads,
          }),
    [
      groupThreadsByEnvironment,
      threads,
      sourceThreads,
      sourcePinnedSidebarState,
    ],
  );

  const pinnedRootThreads = useMemo(
    () => pinnedSidebarState.rootNodes.map((node) => node.thread),
    [pinnedSidebarState.rootNodes],
  );

  const hasPinnedSection = pinnedSidebarState.rootNodes.length > 0;

  const shelfRootNodes = useMemo(
    () => buildShelfRootNodes(shelvedThreads),
    [shelvedThreads],
  );

  const hasShelfSection = shelfRootNodes.length > 0;

  const toggleEnvironmentCollapsed = useCallback<ToggleCollapsedId>(
    (environmentId) => {
      setCollapsedEnvironmentIdList((current) => {
        return toggleCollapsedIdList({ current, id: environmentId });
      });
    },
    [setCollapsedEnvironmentIdList],
  );

  const toggleSidebarSectionCollapsed =
    useCallback<ToggleCollapsedSidebarSectionId>(
      (sectionId) => {
        if (sectionId === "shelf") {
          setShelfExpanded((expanded) => !expanded);

          return;
        }

        setCollapsedSidebarSectionIdList((current) => {
          return toggleCollapsedIdList({ current, id: sectionId }).filter(
            isCollapsedSectionsEntry,
          );
        });
      },
      [setCollapsedSidebarSectionIdList, setShelfExpanded],
    );

  const pinnedSectionContent = (
    <PinnedThreadTree
      rootItems={pinnedSidebarState.rootItems}
      rootNodes={pinnedSidebarState.rootNodes}
      selectedThreadId={selectedThreadId}
      collapsedEnvironmentIds={collapsedEnvironmentIds}
      onProjectSelect={onProjectSelect}
      onToggleEnvironmentCollapsed={toggleEnvironmentCollapsed}
      isPinnedReorderPending={isPinnedReorderPending}
      onReorderPinnedRoot={handleReorderPinnedRoot}
    />
  );

  const pinnedSectionThreads = threads.filter(
    (thread) =>
      pinnedSidebarState.effectivePinnedThreadIds.has(thread.id) &&
      isSidebarProjectThread(thread),
  );

  const pinnedSection: BuiltInSidebarSectionOptions = {
    activity: getCollapsedChildActivity(pinnedSectionThreads),
    collapsedThreads: pinnedSectionThreads,
    label: "Pinned",
    content: pinnedSectionContent,
    actions: renderSectionDisplayOptions("pinned", "Pinned"),
    actionsOpen: isSectionDisplayOptionsOpen("pinned"),
  };

  const threadsSection = {
    label: "Threads",
    actions: renderSectionDisplayOptions("threads", "Threads"),
    actionsOpen: isSectionDisplayOptionsOpen("threads"),
  } satisfies Omit<BuiltInSidebarSectionOptions, "content">;

  const shelfSection: BuiltInSidebarSectionOptions = {
    label: "Shelf",
    status: (
      <span
        className={cn(
          "inline-flex shrink-0 items-center justify-center text-2xs tabular-nums text-subtle-foreground",
          COARSE_POINTER_ROW_ACTION_SIZE_CLASS,
        )}
      >
        {shelfRootNodes.length}
      </span>
    ),
    content: (
      <>
        <ShelfThreadTree
          rootNodes={shelfRootNodes}
          selectedThreadId={selectedThreadId}
          collapsedEnvironmentIds={collapsedEnvironmentIds}
          onProjectSelect={onProjectSelect}
          onToggleEnvironmentCollapsed={toggleEnvironmentCollapsed}
          isReorderPending={isShelfReorderPending}
          onReorder={handleReorderShelfRoot}
        />
        {shelved?.hasNextPage && (
          <LoadMoreThreadsButton
            label="Load more shelved threads"
            paging={shelved}
          />
        )}
      </>
    ),
  };

  const sectionCreateDialog = (
    <ThreadSectionCreateDialog
      errorMessage={sectionCreateErrorMessage}
      open={isSectionCreateDialogOpen}
      pending={isCreateThreadSectionPending}
      onOpenChange={handleCreateSectionDialogOpenChange}
      onCreate={handleCreateThreadSection}
    />
  );

  const sectionDeleteDialogContent = (
    <ConfirmDeleteDialog
      open={sectionDeleteDialog.target !== null}
      onOpenChange={handleSectionDeleteDialogOpenChange}
    >
      {sectionDeleteDialog.target ? (
        <ConfirmDeleteDialogContent
          title="Remove section?"
          description="Threads in this section will move back to Threads."
          confirmLabel="Remove section"
          pending={isDeleteThreadSectionPending}
          onConfirm={handleConfirmRemoveThreadSection}
          onCancel={sectionDeleteDialog.onClose}
        />
      ) : null}
    </ConfirmDeleteDialog>
  );

  if (threadListStatus === "loading" || !preferencesReady) {
    return (
      <ProjectListShell>
        <ProjectListNavigationLoadingState />
      </ProjectListShell>
    );
  }

  const content = (
    <SidebarHeaderActionsProvider
      value={{
        onNewSection: handleOpenCreateSectionDialog,
        isCreatingSection: isCreateThreadSectionPending,
      }}
    >
      <ProjectListShell activeThreadId={selectedThreadId}>
        <SidebarDraftPresenceSync />
        <ActiveSidebarModeSections
          mode={organizationMode}
          renderMachine={() => (
            <MachineModeSections
              threads={threads}
              effectivePinnedThreadIds={
                pinnedSidebarState.effectivePinnedThreadIds
              }
              status={threadListStatus}
              showPinnedSection={hasPinnedSection}
              pinnedSection={pinnedSection}
              pinnedReorderPending={isPinnedReorderPending}
              pinnedRootItems={pinnedSidebarState.rootItems}
              pinnedRootNodes={pinnedSidebarState.rootNodes}
              pinnedThreads={pinnedRootThreads}
              onReorderPinnedThread={handleReorderPinnedRoot}
              threadsSection={threadsSection}
              shelfSection={shelfSection}
              showShelfSection={hasShelfSection}
              selectedThreadId={selectedThreadId}
              collapsedSectionIds={collapsedSidebarSectionIds}
              collapsedEnvironmentIds={collapsedEnvironmentIds}
              compareThreads={sidebarThreadComparator}
              renderSectionDisplayOptions={renderSectionDisplayOptions}
              isSectionDisplayOptionsOpen={isSectionDisplayOptionsOpen}
              onCreateThread={handleCreateProjectlessThread}
              onProjectSelect={onProjectSelect}
              onToggleCollapsed={toggleSidebarSectionCollapsed}
              onToggleEnvironmentCollapsed={toggleEnvironmentCollapsed}
            />
          )}
          renderChronological={() => (
            <SectionModeSections
              threads={threads}
              effectivePinnedThreadIds={
                pinnedSidebarState.effectivePinnedThreadIds
              }
              status={threadListStatus}
              showPinnedSection={hasPinnedSection}
              sections={sections}
              pinnedSection={pinnedSection}
              pinnedReorderPending={isPinnedReorderPending}
              pinnedRootItems={pinnedSidebarState.rootItems}
              pinnedRootNodes={pinnedSidebarState.rootNodes}
              pinnedThreads={pinnedRootThreads}
              onReorderPinnedThread={handleReorderPinnedRoot}
              threadsSection={threadsSection}
              shelfSection={shelfSection}
              showShelfSection={hasShelfSection}
              selectedThreadId={selectedThreadId}
              collapsedSectionIds={collapsedSidebarSectionIds}
              collapsedEnvironmentIds={collapsedEnvironmentIds}
              compareThreads={sidebarThreadComparator}
              onProjectSelect={onProjectSelect}
              onCreateThread={handleCreateProjectlessThread}
              onCreateThreadInSection={handleCreateThreadInSection}
              onRemoveSection={handleRemoveThreadSection}
              onToggleCollapsed={toggleSidebarSectionCollapsed}
              onToggleEnvironmentCollapsed={toggleEnvironmentCollapsed}
            />
          )}
          renderProject={() => (
            <ProjectModeSections
              personalProjectId={
                projects.some((project) => project.id === personalProjectId)
                  ? personalProjectId
                  : null
              }
              projects={projectModeProjects}
              threads={threads}
              effectivePinnedThreadIds={
                pinnedSidebarState.effectivePinnedThreadIds
              }
              status={threadListStatus}
              showPinnedSection={hasPinnedSection}
              pinnedSection={pinnedSection}
              pinnedReorderPending={isPinnedReorderPending}
              pinnedRootItems={pinnedSidebarState.rootItems}
              pinnedRootNodes={pinnedSidebarState.rootNodes}
              pinnedThreads={pinnedRootThreads}
              onReorderPinnedThread={handleReorderPinnedRoot}
              threadsSection={threadsSection}
              shelfSection={shelfSection}
              showShelfSection={hasShelfSection}
              selectedThreadId={selectedThreadId}
              collapsedSectionIds={collapsedSidebarSectionIds}
              collapsedEnvironmentIds={collapsedEnvironmentIds}
              compareThreads={sidebarThreadComparator}
              onProjectSelect={onProjectSelect}
              onCreateProjectThread={handleCreateProjectThread}
              onToggleCollapsed={toggleSidebarSectionCollapsed}
              onToggleEnvironmentCollapsed={toggleEnvironmentCollapsed}
            />
          )}
        />
        {archived !== null && (
          <>
            {status === "ready" && archived.status !== "ready" && (
              <ThreadListNotice
                tone={archived.status === "error" ? "error" : "loading"}
              >
                {archived.status === "error"
                  ? "Couldn’t load archived threads"
                  : "Loading archived threads…"}
              </ThreadListNotice>
            )}
            {archived.hasNextPage && (
              <LoadMoreThreadsButton
                label="Load more archived threads"
                paging={archived}
              />
            )}
          </>
        )}
        {status === "ready" && shelved?.status === "error" && (
          <ThreadListNotice
            tone="error"
            detail="Your other threads are unaffected."
          >
            Couldn’t load shelved threads
          </ThreadListNotice>
        )}
      </ProjectListShell>
      {sectionCreateDialog}
      {sectionDeleteDialogContent}
    </SidebarHeaderActionsProvider>
  );

  return (
    <SidebarProjectNamesContext.Provider value={projectNames}>
      <SidebarProvidersContext.Provider value={providers}>
        <HandoffLineageContext.Provider value={handoffLineage}>
          {content}
        </HandoffLineageContext.Provider>
      </SidebarProvidersContext.Provider>
    </SidebarProjectNamesContext.Provider>
  );
}

export const ProjectList = memo(function ProjectList(props: ProjectListProps) {
  return (
    <SidebarRenameProvider>
      <ProjectListComponent {...props} />
    </SidebarRenameProvider>
  );
});
