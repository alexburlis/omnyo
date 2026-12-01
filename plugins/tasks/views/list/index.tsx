import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import type { Label, Task, TaskStatus } from "../../shared/contract.js";
import { useCollapsedSections } from "../../shared/collapsed-sections.js";
import { getStaggerItemProps } from "@/components/ui/motion";
import { errorMessage } from "../../shared/errors.js";
import { useProjects, useTasksRpc } from "../../shell/data.js";
import { useTasksNavigation } from "../../shell/routes.js";
import { NewTaskDialog } from "../manage/new-task-dialog.js";
import { EmptyState } from "../../components/empty-state.js";
import { Button } from "@/components/ui/button";
import { DelayedLoading } from "@/components/ui/delayed-loading";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import { useLabels, useListTasks, useTaskListMeta } from "./data.js";
import {
  EMPTY_FILTERS,
  hasActiveFilters,
  ListFilterBar,
  type ListFilterState,
} from "./filter-bar.js";
import {
  listPreferenceScope,
  loadListPreference,
  storeListPreference,
  type ListPreference,
} from "./list-preference.js";
import { sortTasks } from "../../shared/sort.js";
import type { TaskSort } from "../../shared/pagination.js";
import { StatusGroupHeader } from "./status-group.js";
import {
  listScrollScopeKey,
  useListScrollRestoration,
} from "./scroll-restoration.js";
import {
  groupTasksByStatus,
  labelFilterOptions,
  selectedLabelIds,
  STATUS_LABELS,
} from "./lib.js";
import { editedTasks, matchesFilters } from "./optimistic.js";
import { useListTaskEdits } from "./use-task-edits.js";
import { TaskRow } from "./row.js";
import { rowWindows, useRowWindowViewport } from "./row-window.js";

const NO_LABELS: readonly Label[] = [];

interface ListViewProps {
  projectId: string | null;
  activeOnly?: boolean;
}

function LoadingRows() {
  return (
    <DelayedLoading>
      <div className="px-3.5 pt-3">
        <Skeleton className="mb-3 h-4 w-28" />
        {Array.from({ length: 7 }, (_, index) => (
          <div
            key={index}
            className="flex h-[34px] items-center gap-2 border-b border-border-hairline"
          >
            <Skeleton className="size-3.5 rounded-full" />
            <Skeleton className="h-3 w-12" />
            <Skeleton className="size-3.5 rounded-full" />
            <Skeleton className="h-3 w-3/5" />
          </div>
        ))}
      </div>
    </DelayedLoading>
  );
}

export function ListView({ projectId, activeOnly = false }: ListViewProps) {
  const navigation = useTasksNavigation();
  const rpc = useTasksRpc();

  const openTask = useCallback(
    (taskKey: string) => navigation.go({ kind: "task", taskKey }),
    [navigation],
  );

  const projects = useProjects();
  const preferenceScope = listPreferenceScope(projectId, activeOnly);

  const [preference, setPreference] = useState<ListPreference>(() =>
    loadListPreference(preferenceScope),
  );

  useEffect(() => {
    setPreference(loadListPreference(preferenceScope));
  }, [preferenceScope]);
  const filters = preference.filters;
  const sort = preference.sort;

  const setFilters = (next: ListFilterState) => {
    setPreference((current) => {
      const updated: ListPreference = { filters: next, sort: current.sort };
      storeListPreference(preferenceScope, updated);

      return updated;
    });
  };

  const setSort = (next: TaskSort) => {
    setPreference((current) => {
      const updated: ListPreference = { filters: current.filters, sort: next };
      storeListPreference(preferenceScope, updated);

      return updated;
    });
  };

  const [newTaskOpen, setNewTaskOpen] = useState(false);
  const sections = useCollapsedSections(`list:${preferenceScope}`);
  const [revealing, setRevealing] = useState<TaskStatus | null>(null);
  const revealTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (revealTimer.current !== null) clearTimeout(revealTimer.current);
    },
    [],
  );

  const setGroupOpen = (status: TaskStatus, open: boolean) => {
    sections.setOpen(status, open);

    if (revealTimer.current !== null) clearTimeout(revealTimer.current);
    revealTimer.current = null;

    if (!open) {
      setRevealing(null);

      return;
    }

    setRevealing(status);
    revealTimer.current = setTimeout(() => setRevealing(null), 600);
  };

  const labelProjectIds = useMemo(
    () =>
      projectId !== null
        ? [projectId]
        : (projects.data ?? []).map((project) => project.id),
    [projectId, projects.data],
  );

  const labels = useLabels(labelProjectIds);

  const labelOptions = useMemo(
    () => labelFilterOptions(labels.data ?? []),
    [labels.data],
  );

  const labelIds = useMemo((): readonly string[] | null => {
    if (filters.labelNames.length === 0) return null;

    if (labels.data === undefined) return null;

    return selectedLabelIds(labelOptions, filters.labelNames);
  }, [filters.labelNames, labelOptions, labels.data]);

  const tasksQuery = useListTasks(projectId, activeOnly, {
    statuses: filters.statuses,
    priorities: filters.priorities,
    labelIds,
  });

  const meta = useTaskListMeta(projectId);

  const edits = useListTaskEdits(tasksQuery.data, (message) =>
    toast.error(message),
  );

  const labelsById = useMemo(
    () => new Map((labels.data ?? []).map((label) => [label.id, label])),
    [labels.data],
  );

  const labelsByProject = useMemo(() => {
    const map = new Map<string, Label[]>();

    for (const label of labels.data ?? []) {
      const bucket = map.get(label.projectId);

      if (bucket) bucket.push(label);
      else map.set(label.projectId, [label]);
    }

    return map;
  }, [labels.data]);

  const moveToProject = useCallback(
    (task: Task, targetProjectId: string) => {
      const previous = tasksQuery.data;
      const gen = tasksQuery.beginMutation();

      tasksQuery.mutate((current) => {
        if (!current) return current;

        if (projectId !== null && targetProjectId !== projectId) {
          return current.filter((entry) => entry.id !== task.id);
        }

        return current.map((entry) =>
          entry.id === task.id
            ? { ...entry, projectId: targetProjectId }
            : entry,
        );
      });

      rpc
        .call("moveTaskToProject", {
          taskId: task.id,
          projectId: targetProjectId,
        })
        .then(
          (result) => {
            if (!result.ok) {
              if (tasksQuery.currentMutationGen() === gen) {
                tasksQuery.mutate(() => previous);
              }

              toast.error(result.error.message);

              return;
            }

            if (tasksQuery.currentMutationGen() === gen) {
              tasksQuery.mutate((current) =>
                current?.map((entry) =>
                  entry.id === task.id ? result.task : entry,
                ),
              );
            }
          },
          (error: unknown) => {
            if (tasksQuery.currentMutationGen() === gen) {
              tasksQuery.mutate(() => previous);
            }

            toast.error(errorMessage(error));
          },
        )
        .finally(() => {
          tasksQuery.endMutation();
        });
    },
    [projectId, rpc, tasksQuery],
  );

  const projectsById = useMemo(
    () =>
      new Map((projects.data ?? []).map((project) => [project.id, project])),
    [projects.data],
  );

  const displayTasks = useMemo(() => {
    if (tasksQuery.data === undefined) return undefined;

    return editedTasks(tasksQuery.data, edits.entries).filter((task) =>
      matchesFilters(
        task,
        filters.statuses,
        filters.priorities,
        labelIds ?? [],
      ),
    );
  }, [
    tasksQuery.data,
    edits.entries,
    filters.statuses,
    filters.priorities,
    labelIds,
  ]);

  const groups = useMemo(
    () => groupTasksByStatus(sortTasks(displayTasks ?? [], sort)),
    [displayTasks, sort],
  );

  const showProject = projectId === null;
  const filtered = hasActiveFilters(filters);

  const scrollRef = useRef<HTMLDivElement>(null);
  const scopeKey = listScrollScopeKey({ projectId, activeOnly, filters, sort });
  const settledScope = useRef(scopeKey);
  const scopeChanged = settledScope.current !== scopeKey;
  useEffect(() => {
    if (!tasksQuery.isLoading) settledScope.current = scopeKey;
  }, [scopeKey, tasksQuery.isLoading, tasksQuery.data]);
  const routeScope = `${projectId ?? "-"}/${activeOnly}`;
  const [settledRouteScope, setSettledRouteScope] = useState(routeScope);
  const routeScopeChanged = settledRouteScope !== routeScope;
  const previousRouteScope = useRef(routeScope);
  useEffect(() => {
    const routeScopeJustChanged = previousRouteScope.current !== routeScope;
    previousRouteScope.current = routeScope;

    if (!routeScopeJustChanged && !tasksQuery.isLoading) {
      setSettledRouteScope(routeScope);
    }
  }, [routeScope, tasksQuery.isLoading, tasksQuery.data]);
  useListScrollRestoration(scrollRef, scopeKey, {
    contentReady: tasksQuery.data !== undefined && tasksQuery.data.length > 0,
    loading: tasksQuery.isLoading || scopeChanged,
    revision: tasksQuery.data?.length ?? 0,
  });

  const viewport = useRowWindowViewport(scrollRef, groups);

  const ranges = rowWindows({
    counts: groups.map((group) =>
      sections.isOpen(group.status) ? group.tasks.length : 0,
    ),
    headerHeight: viewport.headerHeight,
    rowHeight: viewport.rowHeight,
    scrollTop: viewport.scrollTop,
    viewportHeight: viewport.height,
  });

  let body: React.ReactNode;

  if (
    routeScopeChanged ||
    tasksQuery.data === undefined ||
    displayTasks === undefined
  ) {
    body =
      !routeScopeChanged && tasksQuery.error !== null ? (
        <EmptyState
          icon="AlertCircle"
          tone="error"
          title="Couldn't load tasks"
          description={tasksQuery.error}
          action={
            <Button size="sm" variant="outline" onClick={tasksQuery.refresh}>
              <Icon name="RotateCcw" className="size-3.5" />
              Try again
            </Button>
          }
        />
      ) : (
        <LoadingRows />
      );
  } else if (displayTasks.length === 0) {
    if (filtered) {
      body = (
        <EmptyState
          icon="Search"
          title="No tasks match these filters"
          action={
            <Button
              variant="outline"
              size="sm"
              onClick={() => setFilters(EMPTY_FILTERS)}
            >
              Clear filters
            </Button>
          }
        />
      );
    } else if (activeOnly) {
      body = (
        <EmptyState
          icon="Zap"
          title="No agents working right now"
          description="Dispatch a task to an agent preset and it will show up here while it runs."
        />
      );
    } else {
      body = (
        <EmptyState
          icon="ListTodo"
          title="No tasks yet"
          description="Create the first task to start tracking work."
          action={
            <Button size="sm" onClick={() => setNewTaskOpen(true)}>
              <Icon name="Plus" className="size-3.5" />
              New task
            </Button>
          }
        />
      );
    }
  } else {
    body = groups.map((group, groupIndex) => {
      const open = sections.isOpen(group.status);

      const [start, end] = open
        ? (ranges[groupIndex] ?? [0, group.tasks.length])
        : [0, 0];

      const hiddenAbove = start * viewport.rowHeight;
      const hiddenBelow = (group.tasks.length - end) * viewport.rowHeight;
      const visibleTasks = open ? group.tasks.slice(start, end) : [];
      const staggerCount = Math.min(visibleTasks.length, 12);
      const staggering = revealing === group.status;
      const bodyId = `tasks-status-group-${group.status}`;

      return (
        <section key={group.status} aria-label={STATUS_LABELS[group.status]}>
          <StatusGroupHeader
            status={group.status}
            count={group.tasks.length}
            open={open}
            onOpenChange={(next) => setGroupOpen(group.status, next)}
            controlsId={bodyId}
          />
          <div id={bodyId} hidden={!open}>
            {hiddenAbove > 0 ? (
              <div aria-hidden style={{ height: hiddenAbove }} />
            ) : null}
            {visibleTasks.map((task, index) => (
              <TaskRow
                key={task.id}
                task={task}
                meta={meta.data?.get(task.id)}
                project={projectsById.get(task.projectId)}
                showProject={showProject}
                labelsById={labelsById}
                projectLabels={labelsByProject.get(task.projectId) ?? NO_LABELS}
                projects={projects.data ?? []}
                onMoveToProject={moveToProject}
                onEdit={edits.edit}
                onOpen={openTask}
                pending={edits.pending.has(task.id)}
                {...getStaggerItemProps(
                  index,
                  staggerCount,
                  staggering && index < staggerCount,
                )}
              />
            ))}
            {open && hiddenBelow > 0 ? (
              <div aria-hidden style={{ height: hiddenBelow }} />
            ) : null}
          </div>
        </section>
      );
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ListFilterBar
        filters={filters}
        onChange={setFilters}
        sort={sort}
        onSortChange={setSort}
        labelOptions={labelOptions}
        taskCount={displayTasks?.length}
      />
      <div
        ref={scrollRef}
        className="min-h-0 flex-1 overflow-y-auto @container"
      >
        {body}
      </div>
      <NewTaskDialog
        open={newTaskOpen}
        onOpenChange={setNewTaskOpen}
        projectId={projectId}
      />
    </div>
  );
}
