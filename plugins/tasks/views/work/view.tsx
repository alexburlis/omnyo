import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  experimental_useAppNavigate,
  experimental_useViewStateSlot,
  experimental_useScope,
} from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import { LoadError } from "@/components/ui/load-error";
import { WorkInspectorSkeleton } from "./loading";
import { useNowTick } from "../activity/time";
import { NewTaskDialog } from "../manage/new-task-dialog";
import { useProjectMilestones, useWorkSession } from "../../shell/data";
import {
  tasksRouteToSubPath,
  useTasksNavigation,
  type WorkRoute,
} from "../../shell/routes";
import { errorMessage } from "../../shared/errors";
import type {
  WorkItem,
  WorkLedger,
  WorkStage,
} from "../../shared/work-contract";
import { WORK_COPY, movedLabel } from "./copy";
import {
  useWorkActions,
  useWorkItem,
  useWorkItems,
  useWorkSummary,
} from "./data";
import { WorkPublication } from "./publication";
import { LinkedLinearReview } from "./linked-linear-review";
import { WorkDetail } from "./detail";
import { DeploySourceDialog } from "./deploy-source-dialog";
import {
  moveDecision,
  movedItem,
  NO_MILESTONE,
  summaryMilestones,
} from "./model";
import { WorkPage, isWorkViewSnapshot } from "./page";
import { useWorkViewPreference } from "./preferences";
import { ProviderNamesContext, useHostProviderNames } from "./people";

function successfulTaskMutation(
  result: { ok: true } | { ok: false; error: { message: string } },
) {
  if (!result.ok) throw new Error(result.error.message);
}

type StatusSnapshot = Pick<WorkItem, "stage" | "status" | "statusSource">;

type EditableFields = Pick<WorkItem, "owner" | "milestone" | "statusSource">;

type PendingEdit = {
  id: string;
  patch: Partial<EditableFields>;
};

function projectEdits<T extends EditableFields & { id: string }>(
  item: T,
  edits: readonly PendingEdit[],
): T {
  return edits.reduce(
    (current, edit) =>
      current.id === edit.id ? { ...current, ...edit.patch } : current,
    item,
  );
}

function withItem(
  ledger: WorkLedger | undefined,
  id: string,
  change: (item: WorkItem) => WorkItem,
): WorkLedger | undefined {
  if (!ledger) return ledger;

  return {
    ...ledger,
    items: ledger.items.map((item) => (item.id === id ? change(item) : item)),
  };
}

export function WorkView({ route }: { route: WorkRoute }) {
  const providerNames = useHostProviderNames();
  const navigation = useTasksNavigation();
  const navigate = experimental_useAppNavigate();
  const { projectId: appProjectId } = experimental_useScope();
  const viewer = useWorkSession();
  const session = viewer.data;
  const now = useNowTick();
  const [deployProjectId, setDeployProjectId] = useState<string | null>(null);
  const [newItemOpen, setNewItemOpen] = useState(false);
  const viewState = experimental_useViewStateSlot("work", isWorkViewSnapshot);

  const display = useWorkViewPreference({
    view: route.view,
    projectId: route.projectId,
    milestoneId: route.milestoneId,
  });

  const { stages, windowDays } = display.preference;

  const ledger = useWorkItems({
    who: route.who,
    view: route.view,
    projectId: route.projectId,
    appProjectId,
    milestoneId: route.milestoneId,
    earlierStages: false,
    stages,
    windowDays,
  });

  const summary = useWorkSummary({ who: route.who, appProjectId });

  const milestones = useMemo(
    () => summaryMilestones(summary.data),
    [summary.data],
  );

  /** The entry this page pushed to open an item, and the one it left; closing goes Back when nothing moved since. */
  const openedRef = useRef<{ base: string; opened: string } | null>(null);

  const changeRoute = (next: WorkRoute, options?: { replace?: boolean }) => {
    const current = tasksRouteToSubPath(route);
    const target = tasksRouteToSubPath(next);
    const opened = openedRef.current;

    if (
      next.itemKey === null &&
      route.itemKey !== null &&
      opened !== null &&
      opened.opened === current &&
      opened.base === target
    ) {
      openedRef.current = null;
      window.history.back();

      return;
    }

    openedRef.current =
      next.itemKey !== null && route.itemKey === null && !options?.replace
        ? { base: current, opened: target }
        : null;
    navigation.go(next, options);
  };

  const detail = useWorkItem(route.itemKey);
  const [edits, setEdits] = useState<readonly PendingEdit[]>([]);
  const itemDetail = detail.data && projectEdits(detail.data, edits);
  const latest = useRef({ detail, ledger, summary });
  useLayoutEffect(() => {
    latest.current = { detail, ledger, summary };
  }, [detail, ledger, summary]);

  const linkedProjectId =
    itemDetail &&
    appProjectId !== null &&
    itemDetail.appProjectId !== appProjectId
      ? itemDetail.projectId
      : null;

  const linkedMilestones = useProjectMilestones(linkedProjectId);

  const itemMilestones =
    linkedProjectId !== null
      ? (linkedMilestones.data ?? [])
      : milestones.filter(
          (milestone) => milestone.projectId === itemDetail?.projectId,
        );

  const previousScope = useRef(appProjectId);
  useEffect(() => {
    if (appProjectId === null) {
      previousScope.current = null;

      return;
    }

    const scopeChanged = previousScope.current !== appProjectId;

    if (
      summary.data === undefined &&
      (route.projectId !== null || route.filters.milestones.length > 0)
    )
      return;

    const project = summary.data?.projects.find(
      (entry) => entry.projectId === route.projectId,
    );

    const projectChanged = route.projectId !== null && project === undefined;

    const milestoneChanged =
      route.milestoneId !== null &&
      !project?.milestones.some(
        (milestone) => milestone.id === route.milestoneId,
      );

    const milestoneFilters = route.filters.milestones.filter(
      (id) =>
        id === NO_MILESTONE ||
        milestones.some(
          (milestone) =>
            milestone.id === id &&
            (project === undefined ||
              milestone.projectId === project.projectId),
        ),
    );

    const filtersChanged =
      milestoneFilters.length !== route.filters.milestones.length;

    if (
      (scopeChanged || projectChanged) &&
      route.itemKey !== null &&
      itemDetail === undefined &&
      !detail.error
    )
      return;
    previousScope.current = appProjectId;

    const itemChanged =
      route.itemKey !== null &&
      (scopeChanged || projectChanged) &&
      itemDetail?.appProjectId !== appProjectId;

    if (!projectChanged && !milestoneChanged && !filtersChanged && !itemChanged)
      return;
    openedRef.current = null;
    navigation.go(
      {
        ...route,
        projectId: projectChanged ? null : route.projectId,
        milestoneId: milestoneChanged ? null : route.milestoneId,
        filters: filtersChanged
          ? { ...route.filters, milestones: milestoneFilters }
          : route.filters,
        itemKey: itemChanged ? null : route.itemKey,
      },
      { replace: true },
    );
  }, [
    appProjectId,
    detail.error,
    itemDetail,
    milestones,
    navigation,
    route,
    summary.data,
  ]);
  const actions = useWorkActions();

  const data = useMemo(() => {
    if (!ledger.data || !edits.length) return ledger.data;

    return {
      ...ledger.data,
      items: ledger.data.items.map((item) => projectEdits(item, edits)),
    };
  }, [ledger.data, edits]);

  const canConnect = session?.capabilities.configureDeploySources === true;
  const noSources = data?.projectsWithoutDeploySource ?? [];

  const scopedItem = data?.items.find(
    ({ projectId }) => projectId === route.projectId,
  );

  const scopeProject =
    route.projectId === null
      ? null
      : {
          name:
            noSources.find(({ projectId }) => projectId === route.projectId)
              ?.name ??
            data?.deploySources.find(
              ({ projectId }) => projectId === route.projectId,
            )?.projectName ??
            scopedItem?.projectName ??
            "",
          color: scopedItem?.projectColor ?? null,
        };

  const selectedMissing = noSources.find(
    ({ projectId }) => projectId === deployProjectId,
  );

  const selectedSource = data?.deploySources.find(
    ({ projectId }) => projectId === deployProjectId,
  );

  const deployProject =
    deployProjectId === null
      ? null
      : {
          projectId: deployProjectId,
          name:
            selectedMissing?.name ??
            selectedSource?.projectName ??
            data?.items.find(({ projectId }) => projectId === deployProjectId)
              ?.projectName ??
            "Work project",
          source: selectedSource
            ? {
                repo: selectedSource.repo,
                environment: selectedSource.environment,
              }
            : null,
        };

  /** Puts `value` back while the item still shows `shown`, so a failed write cannot undo a newer one. */
  const restore = (id: string, shown: StatusSnapshot, value: StatusSnapshot) =>
    ledger.mutate((current) =>
      withItem(current, id, (item) =>
        item.stage === shown.stage && item.status === shown.status
          ? { ...item, ...value }
          : item,
      ),
    );

  const writeStatus = async (
    item: WorkItem,
    moved: StatusSnapshot,
    previous: StatusSnapshot,
  ) => {
    ledger.beginMutation();
    ledger.mutate((current) =>
      withItem(current, item.id, (entry) => ({ ...entry, ...moved })),
    );

    try {
      successfulTaskMutation(await actions.setStatus(item.id, moved.status));

      return true;
    } catch (error) {
      restore(item.id, moved, previous);
      toast.error(errorMessage(error));

      return false;
    } finally {
      ledger.endMutation();
      ledger.refresh();
    }
  };

  const undo = async (
    item: WorkItem,
    moved: StatusSnapshot,
    previous: StatusSnapshot,
  ) => {
    ledger.beginMutation();
    ledger.mutate((current) =>
      withItem(current, item.id, (entry) => ({ ...entry, ...previous })),
    );
    let statusWritten = false;

    try {
      successfulTaskMutation(await actions.setStatus(item.id, previous.status));
      statusWritten = true;

      if (previous.statusSource === "derived")
        await actions.followEvidence(item.id);
    } catch (error) {
      if (!statusWritten) restore(item.id, previous, moved);
      toast.error(errorMessage(error));
    } finally {
      ledger.endMutation();
      ledger.refresh();
    }
  };

  const move = (item: WorkItem, stage: WorkStage) => {
    const decision = moveDecision(item, stage);

    if (decision.kind !== "move") return;

    const previous: StatusSnapshot = {
      stage: item.stage,
      status: item.status,
      statusSource: item.statusSource,
    };

    const {
      stage: movedStage,
      status,
      statusSource,
    } = movedItem(item, stage, decision.status);

    const moved: StatusSnapshot = { stage: movedStage, status, statusSource };

    void writeStatus(item, moved, previous).then((written) => {
      if (!written) return;
      toast(movedLabel(item.key, stage), {
        description: WORK_COPY.movedDescription,
        action: {
          label: WORK_COPY.undo,
          onClick: () => void undo(item, moved, previous),
        },
      });
    });
  };

  const changeItem = async (
    change: () => Promise<unknown>,
    edit?: PendingEdit,
  ) => {
    if (edit) setEdits((current) => [...current, edit]);

    try {
      await change();
      const active = latest.current;
      await Promise.all([
        active.ledger.refresh(),
        active.detail.data &&
        active.detail.data.id === (edit?.id ?? itemDetail?.id)
          ? active.detail.refresh()
          : undefined,
        edit && "milestone" in edit.patch
          ? active.summary.refresh()
          : undefined,
      ]);
    } finally {
      /** An edit can settle independently of other fields and realtime changes. */
      if (edit)
        setEdits((current) => current.filter((entry) => entry !== edit));
    }
  };

  const connect = () =>
    setDeployProjectId(route.projectId ?? noSources[0]?.projectId ?? null);

  const sectionState = (
    label: string,
    query: {
      data: unknown;
      error: string | null;
      refresh: () => void;
    },
  ) =>
    query.error ? (
      <LoadError
        title={`Couldn't load ${label.toLowerCase()}`}
        message={query.error}
        onRetry={query.refresh}
        retryLabel={WORK_COPY.tryAgain}
        className="m-3"
      />
    ) : query.data === undefined ? (
      <div
        role="status"
        className={label === "Item" ? undefined : "sr-only"}
        aria-label={`Loading ${label.toLowerCase()}`}
      >
        {label === "Item" ? <WorkInspectorSkeleton /> : null}
      </div>
    ) : null;

  const inspector = (close: () => void) => (
    <>
      {sectionState("Item", detail)}
      {linkedProjectId !== null && sectionState("Milestones", linkedMilestones)}
      {itemDetail && session ? (
        <WorkDetail
          key={itemDetail.key}
          detail={itemDetail}
          session={session}
          now={now}
          onClose={close}
          onOpenTaskPage={() =>
            navigation.go({ kind: "task", taskKey: itemDetail.key })
          }
          onOpenChat={(threadId) => navigate.toThread(threadId)}
          onOwnerChange={(userId) => {
            const owner =
              session.members.find((member) => member.userId === userId) ??
              null;

            return changeItem(
              async () => {
                successfulTaskMutation(
                  await actions.setOwner(itemDetail.id, userId),
                );
              },
              { id: itemDetail.id, patch: { owner } },
            );
          }}
          milestones={itemMilestones}
          onMilestoneChange={(milestoneId) => {
            const milestone =
              itemMilestones.find((item) => item.id === milestoneId) ?? null;

            return changeItem(
              async () => {
                successfulTaskMutation(
                  await actions.setMilestone(itemDetail.id, milestoneId),
                );
              },
              { id: itemDetail.id, patch: { milestone } },
            );
          }}
          onFollowEvidence={() =>
            changeItem(() => actions.followEvidence(itemDetail.id), {
              id: itemDetail.id,
              patch: { statusSource: "derived" },
            })
          }
          onReviewPr={(url) => navigate.openUrl(url)}
          onLinkPullRequest={(url) =>
            changeItem(() => actions.linkPullRequest(itemDetail.id, url))
          }
          onUnlinkPullRequest={(repo, number) =>
            changeItem(() =>
              actions.unlinkPullRequest(itemDetail.id, repo, number),
            )
          }
          onRefresh={() => changeItem(() => actions.refresh(itemDetail.id))}
          onApproveRepository={(repo) =>
            changeItem(() => actions.approveWorkRepository(repo))
          }
        />
      ) : itemDetail ? (
        <div role="status" aria-label="Loading item controls">
          <WorkInspectorSkeleton title={itemDetail.title} />
        </div>
      ) : itemDetail === null && !detail.error ? (
        <p className="p-4 text-xs text-muted-foreground">
          This item is no longer available.
        </p>
      ) : null}
    </>
  );

  return (
    <ProviderNamesContext.Provider value={providerNames}>
      <WorkPage
        sectionNotices={
          <>
            {sectionState("Session", viewer)}
            {sectionState("Summary", summary)}
            {session?.currentUser.role === "owner" && route.linear && (
              <LinkedLinearReview key={route.linear} request={route.linear} />
            )}
            {session?.currentUser.role === "owner" && (
              <WorkPublication
                key={route.finding}
                findingKey={route.finding}
                session={session}
                scope={appProjectId}
                detail={linkedProjectId ? null : (itemDetail ?? null)}
                onView={(itemKey) => changeRoute({ ...route, itemKey })}
                onCloseAfterSettlement={async (taskId) => {
                  try {
                    successfulTaskMutation(
                      await actions.setStatus(taskId, "done"),
                    );
                  } finally {
                    ledger.refresh();
                    detail.refresh();
                    summary.refresh();
                  }
                }}
                onSaved={() => {
                  ledger.refresh();
                  detail.refresh();
                  summary.refresh();
                }}
              />
            )}
          </>
        }
        route={route}
        onRouteChange={changeRoute}
        session={session}
        ledger={{ ...ledger, data }}
        display={display}
        milestones={milestones}
        viewState={viewState}
        scopeProject={scopeProject}
        now={now}
        actions={{
          onOpenTaskPage: (item) =>
            navigation.go({ kind: "task", taskKey: item.key }),
          onMove: move,
          onFollowEvidence: (item) =>
            void changeItem(() => actions.followEvidence(item.id), {
              id: item.id,
              patch: { statusSource: "derived" },
            }).catch((error: unknown) => toast.error(errorMessage(error))),
          onNewItem: () => setNewItemOpen(true),
          onConnectDeploySource: connect,
          onOpenDeploySource: connect,
        }}
        renderInspector={inspector}
      />
      <NewTaskDialog
        open={newItemOpen}
        onOpenChange={setNewItemOpen}
        projectId={route.projectId}
        milestoneId={route.milestoneId}
      />
      {deployProject && canConnect ? (
        <DeploySourceDialog
          open
          project={deployProject}
          suggestedRepo={
            selectedMissing?.suggestedRepo ?? selectedSource?.repo ?? null
          }
          onOpenChange={(open) => {
            if (!open) setDeployProjectId(null);
          }}
          onSaved={() => {
            ledger.refresh();
            setDeployProjectId(null);
          }}
        />
      ) : null}
    </ProviderNamesContext.Provider>
  );
}
