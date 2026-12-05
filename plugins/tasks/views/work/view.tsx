import { useState } from "react";
import {
  experimental_useAppNavigate,
  experimental_useScope,
} from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useNowTick } from "../activity/time";
import { useWorkSession } from "../../shell/data";
import { useTasksNavigation, type WorkRoute } from "../../shell/routes";
import { errorMessage } from "../../shared/errors";
import type { TaskStatus } from "../../shared/contract";
import type { WorkItem, WorkStage } from "../../shared/work-contract";
import { WorkBoard } from "./board";
import { WORK_COPY, topBarTitle } from "./copy";
import { useWorkActions, useWorkItem, useWorkItems } from "./data";
import { WorkDetail } from "./detail";
import { DeploySourceDialog } from "./deploy-source-dialog";
import { WorkList } from "./list";
import { ProviderNamesContext, useHostProviderNames } from "./people";
import { WorkTopBar, type WorkFilters, type WorkSort } from "./topbar";

const activeStages: WorkStage[] = [
  "in_progress",
  "in_review",
  "merged",
  "live",
];

const earlierStages: WorkStage[] = ["backlog", "todo"];

const SORT_KEY = "tasks:work-sort";

function savedSort(): WorkSort {
  try {
    return localStorage.getItem(SORT_KEY) === "recent" ? "recent" : "priority";
  } catch {
    return "priority";
  }
}

function matchesFilters(item: WorkItem, filters: WorkFilters): boolean {
  return (
    (filters.owners.length === 0 ||
      (item.owner !== null && filters.owners.includes(item.owner.userId))) &&
    (filters.priorities.length === 0 ||
      filters.priorities.includes(item.priority))
  );
}

function workColumns(route: WorkRoute, items: WorkItem[]) {
  const stages = route.earlier
    ? [...earlierStages, ...activeStages]
    : activeStages;

  const scopedStages =
    route.view === "backlog"
      ? earlierStages
      : route.view === "all" || route.view === "needs_review"
        ? stages
        : [route.view];

  return scopedStages.map((stage) => ({
    stage,
    items: items.filter((item) => item.stage === stage),
  }));
}

async function runAction(action: () => Promise<unknown>): Promise<void> {
  try {
    await action();
  } catch (error) {
    toast.error(errorMessage(error));
  }
}

function successfulTaskMutation(
  result: { ok: true } | { ok: false; error: { message: string } },
) {
  if (!result.ok) throw new Error(result.error.message);
}

export function WorkView({ route }: { route: WorkRoute }) {
  const providerNames = useHostProviderNames();
  const navigation = useTasksNavigation();
  const navigate = experimental_useAppNavigate();
  const { projectId: appProjectId } = experimental_useScope();
  const viewer = useWorkSession();
  const session = viewer.data;
  const now = useNowTick();

  const [filters, setFilters] = useState<WorkFilters>({
    owners: [],
    priorities: [],
  });

  const [sort, setSort] = useState<WorkSort>(savedSort);
  const [deployProjectId, setDeployProjectId] = useState<string | null>(null);

  const ledger = useWorkItems({
    who: route.who,
    view: route.view,
    projectId: route.projectId,
    appProjectId,
    earlierStages: route.earlier,
  });

  const detail = useWorkItem(route.itemKey);
  const itemDetail = detail.data;
  const actions = useWorkActions();

  const scopedSource = ledger.data?.deploySources.find(
    ({ projectId }) => projectId === route.projectId,
  );

  const scopedMissing = ledger.data?.projectsWithoutDeploySource.find(
    ({ projectId }) => projectId === route.projectId,
  );

  const projectName = route.projectId
    ? (scopedMissing?.name ??
      scopedSource?.projectName ??
      ledger.data?.items[0]?.projectName ??
      "Project")
    : null;

  const items = (ledger.data?.items ?? []).filter((item) =>
    matchesFilters(item, filters),
  );

  if (sort === "recent") {
    items.sort(
      (left, right) =>
        Number(right.needsReview !== null) -
          Number(left.needsReview !== null) ||
        (right.stageAt ?? right.updatedAt).localeCompare(
          left.stageAt ?? left.updatedAt,
        ),
    );
  }

  const columns = workColumns(route, items);

  const select = (itemKey: string | null) =>
    navigation.go({ ...route, itemKey });

  const canConnect = session?.capabilities.configureDeploySources === true;
  const noSources = ledger.data?.projectsWithoutDeploySource ?? [];

  const connect = () =>
    setDeployProjectId(route.projectId ?? noSources[0]?.projectId ?? null);

  const selectedMissing = noSources.find(
    ({ projectId }) => projectId === deployProjectId,
  );

  const selectedSource = ledger.data?.deploySources.find(
    ({ projectId }) => projectId === deployProjectId,
  );

  const selectedProjectName =
    selectedMissing?.name ??
    selectedSource?.projectName ??
    ledger.data?.items.find(({ projectId }) => projectId === deployProjectId)
      ?.projectName ??
    "Work project";

  const project =
    deployProjectId === null
      ? null
      : {
          projectId: deployProjectId,
          name: selectedProjectName,
          source: selectedSource
            ? {
                repo: selectedSource.repo,
                environment: selectedSource.environment,
              }
            : null,
        };

  const move = (item: WorkItem, status: TaskStatus) => {
    void runAction(async () => {
      successfulTaskMutation(await actions.setStatus(item.id, status));
      ledger.refresh();
    });
  };

  const changeSort = (value: WorkSort) => {
    setSort(value);

    try {
      localStorage.setItem(SORT_KEY, value);
    } catch {
      return;
    }
  };

  const changeItem = async (change: () => Promise<unknown>) => {
    await change();
    detail.refresh();
    ledger.refresh();
  };

  return (
    <ProviderNamesContext.Provider value={providerNames}>
      <section className="@container flex h-full min-h-0 flex-col bg-background">
        <WorkTopBar
          title={topBarTitle(route.who, projectName)}
          layout={route.layout}
          onLayoutChange={(layout) => navigation.go({ ...route, layout })}
          earlier={route.earlier}
          onEarlierChange={(earlier) => navigation.go({ ...route, earlier })}
          itemCount={items.length}
          filters={filters}
          onFiltersChange={setFilters}
          sort={sort}
          onSortChange={changeSort}
          members={session?.members ?? []}
        />
        {ledger.data?.truncated ? (
          <p className="px-4 py-1 text-xs text-muted-foreground">
            {WORK_COPY.truncated}
          </p>
        ) : null}
        {canConnect && scopedSource ? (
          <div className="flex justify-end px-4 py-1">
            <Button size="xs" variant="ghost" onClick={connect}>
              Deploy source
            </Button>
          </div>
        ) : null}
        <div className="flex min-h-0 flex-1">
          <div
            className={cn(
              "min-w-0 flex-1 overflow-auto",
              route.itemKey && "hidden @[1040px]:block",
            )}
          >
            {ledger.error ? (
              <div className="p-4 text-sm" role="alert">
                {ledger.error}{" "}
                <Button size="xs" variant="outline" onClick={ledger.refresh}>
                  Try again
                </Button>
              </div>
            ) : ledger.data === undefined ? (
              <p className="p-4 text-xs text-muted-foreground" role="status">
                Loading Work…
              </p>
            ) : (
              <>
                {items.length === 0 ? (
                  <div
                    className={cn(
                      "mx-4 mt-3 rounded-lg border border-border-hairline p-3 text-sm",
                      route.view === "needs_review" &&
                        session?.currentUser.githubLogin === null &&
                        "md:hidden",
                    )}
                  >
                    {route.view === "needs_review" ? (
                      <p>
                        {session?.currentUser.githubLogin === null
                          ? WORK_COPY.noGithubLogin
                          : WORK_COPY.noReviews}
                      </p>
                    ) : (
                      <>
                        <div className="font-medium">
                          {WORK_COPY.emptyTitle}
                        </div>
                        <p className="text-muted-foreground">
                          {WORK_COPY.emptyBody}
                        </p>
                      </>
                    )}
                  </div>
                ) : null}
                {route.layout === "board" ? (
                  <WorkBoard
                    columns={columns}
                    now={now}
                    selectedKey={route.itemKey}
                    onSelect={select}
                    onMove={move}
                    canConnectDeploySource={canConnect}
                    onConnectDeploySource={connect}
                    deploySourceCount={ledger.data.deploySources.length}
                    projectsWithoutDeploySource={noSources}
                    projectWithoutDeploySource={scopedMissing !== undefined}
                  />
                ) : (
                  <WorkList
                    groups={columns}
                    now={now}
                    selectedKey={route.itemKey}
                    onSelect={select}
                  />
                )}
              </>
            )}
          </div>
          {route.itemKey ? (
            <aside className="min-w-0 flex-1 overflow-y-auto border-l border-border-hairline @[1040px]:w-[404px] @[1040px]:flex-none">
              <Button
                size="xs"
                variant="ghost"
                onClick={() => select(null)}
                className="m-2 @[1040px]:hidden"
              >
                Back to Work
              </Button>
              {detail.error || viewer.error ? (
                <p className="p-4 text-sm" role="alert">
                  {detail.error ?? viewer.error}
                </p>
              ) : itemDetail && session ? (
                <WorkDetail
                  key={itemDetail.key}
                  detail={itemDetail}
                  session={session}
                  now={now}
                  onClose={() => select(null)}
                  onOpenTaskPage={() =>
                    navigation.go({ kind: "task", taskKey: itemDetail.key })
                  }
                  onOpenChat={(threadId) => navigate.toThread(threadId)}
                  onOwnerChange={(userId) =>
                    changeItem(async () => {
                      successfulTaskMutation(
                        await actions.setOwner(itemDetail.id, userId),
                      );
                    })
                  }
                  onFollowEvidence={() =>
                    changeItem(() => actions.followEvidence(itemDetail.id))
                  }
                  onReviewPr={(url) => navigate.openUrl(url)}
                  onLinkPullRequest={(url) =>
                    changeItem(() =>
                      actions.linkPullRequest(itemDetail.id, url),
                    )
                  }
                  onUnlinkPullRequest={(repo, number) =>
                    changeItem(() =>
                      actions.unlinkPullRequest(itemDetail.id, repo, number),
                    )
                  }
                  onRefresh={() =>
                    changeItem(() => actions.refresh(itemDetail.id))
                  }
                  onApproveRepository={(repo) =>
                    changeItem(() => actions.approveWorkRepository(repo))
                  }
                />
              ) : (
                <p className="p-4 text-xs text-muted-foreground" role="status">
                  Loading Work item…
                </p>
              )}
            </aside>
          ) : null}
        </div>
        {project && canConnect ? (
          <DeploySourceDialog
            open
            project={project}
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
      </section>
    </ProviderNamesContext.Provider>
  );
}
