import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type {
  DeploySourceCheck,
  WorkItem,
  WorkItemDetail,
  WorkLedger,
  WorkSession,
  WorkStage,
} from "./shared/work-contract";
import type { WorkRoute } from "./shell/routes";
import { WORK_COPY, movedLabel } from "./views/work/copy";
import { DeploySourceCheckResult } from "./views/work/deploy-source-dialog";
import { WorkDetail } from "./views/work/detail";
import { DisplayPopover } from "./views/work/header";
import {
  moveDecision,
  movedItem,
  settledStage,
  type WorkDensity,
} from "./views/work/model";
import { WorkPage } from "./views/work/page";
import { ProviderNamesContext } from "./views/work/people";
import {
  defaultWorkViewPreference,
  type WorkViewPreference,
  type WorkViewPreferenceState,
} from "./views/work/preferences";
import { WorkSidebar } from "./views/work/sidebar";
import {
  WORK_LANE_CONTAINER_CLASS,
  WORK_LANE_WELL_CLASS,
  WorkSlip,
} from "./views/work/slip";
import {
  EARLIER_ITEMS,
  MEMBER_SESSION,
  STORY_MILESTONES,
  STORY_NOW,
  STORY_PROJECTS,
  STORY_PROVIDERS,
  WORK_DETAIL,
  WORK_ITEMS,
  WORK_LEDGER,
  WORK_SESSION,
  WORK_SUMMARY,
  makeWorkItem,
} from "./views/work/story-fixtures";
import { EMPTY_FILTERS } from "./views/work/model";

export default { title: "Work" };

const BASE_ROUTE: WorkRoute = {
  kind: "work",
  view: "all",
  who: "everyone",
  projectId: null,
  milestoneId: null,
  layout: "board",
  filters: EMPTY_FILTERS,
  itemKey: null,
};

const noop = () => undefined;

const PROVIDER_NAMES: ReadonlyMap<string, string> = new Map(
  Object.values(STORY_PROVIDERS).map((provider) => [
    provider.id,
    provider.name,
  ]),
);

const ATLAS = STORY_PROJECTS[0];

const BEACON = STORY_PROJECTS[1];

function Providers({ children }: { children: ReactNode }) {
  return (
    <ProviderNamesContext.Provider value={PROVIDER_NAMES}>
      {children}
    </ProviderNamesContext.Provider>
  );
}

function Frame({ children, width }: { children: ReactNode; width: number }) {
  return (
    <div className="p-6">
      <div
        className="overflow-hidden rounded-xl border border-border bg-background text-foreground"
        style={{ width }}
      >
        <Providers>{children}</Providers>
      </div>
    </div>
  );
}

/** The ledger the server would return for a route and its Display stages, from the shared fixtures. */
function ledgerFor(
  route: WorkRoute,
  preference: WorkViewPreference,
  items: readonly WorkItem[],
): WorkLedger {
  const scoped = items.filter(
    (item) =>
      (route.projectId === null || item.projectId === route.projectId) &&
      (route.milestoneId === null ||
        item.milestone?.id === route.milestoneId) &&
      (route.view !== "needs_review" || item.needsReview !== null) &&
      preference.stages.includes(item.stage),
  );

  return {
    ...WORK_LEDGER,
    items: scoped,
    total: scoped.length,
    deploySources: WORK_LEDGER.deploySources.filter(
      (source) =>
        route.projectId === null || source.projectId === route.projectId,
    ),
    projectsWithoutDeploySource: WORK_LEDGER.projectsWithoutDeploySource.filter(
      (project) =>
        route.projectId === null || project.projectId === route.projectId,
    ),
  };
}

function inspectorDetail(item: WorkItem | undefined): WorkItemDetail {
  return item
    ? {
        ...WORK_DETAIL,
        key: item.key,
        title: item.title,
        projectId: item.projectId,
        milestone: item.milestone,
      }
    : WORK_DETAIL;
}

/** Display settings held in memory, so a story always opens on its own settings. */
function useStoryDisplay(
  route: WorkRoute,
  overrides: Partial<WorkViewPreference>,
): WorkViewPreferenceState {
  const [preference, setPreference] = useState<WorkViewPreference>(() => ({
    ...defaultWorkViewPreference(route.view),
    ...overrides,
  }));

  return {
    preference,
    change: setPreference,
    reset: () => setPreference(defaultWorkViewPreference(route.view)),
  };
}

const projectMilestones = (projectId: string) =>
  STORY_MILESTONES.filter((milestone) => milestone.projectId === projectId);

interface PageStoryProps {
  route?: Partial<WorkRoute>;
  session?: WorkSession;
  items?: readonly WorkItem[];
  ledger?: Partial<WorkLedger>;
  state?: "ready" | "loading" | "error" | "stale";
  display?: Partial<WorkViewPreference>;
  search?: string;
  itemError?: string;
}

const LOAD_ERROR = "The task database could not be read.";

const STORY_ACTIVITY = (
  <div className="space-y-3 text-sm">
    <p>Build agent opened PR #2210 from rail-navigation.</p>
    <p className="text-muted-foreground">
      Checks passed. Review requested from Morgan Reyes.
    </p>
  </div>
);

function PageStory({
  route: routeOverrides = {},
  session = WORK_SESSION,
  items: initialItems = [...WORK_ITEMS, ...EARLIER_ITEMS],
  ledger: ledgerOverrides = {},
  state = "ready",
  display: displayOverrides = {},
  search,
  itemError,
}: PageStoryProps) {
  const [route, setRoute] = useState<WorkRoute>({
    ...BASE_ROUTE,
    ...routeOverrides,
  });

  const [items, setItems] = useState<readonly WorkItem[]>(initialItems);
  const display = useStoryDisplay(route, displayOverrides);

  const data =
    state === "loading" || state === "error"
      ? undefined
      : {
          ...ledgerFor(route, display.preference, items),
          ...ledgerOverrides,
        };

  const move = (item: WorkItem, stage: WorkStage) => {
    const decision = moveDecision(item, stage);

    if (decision.kind !== "move") return;
    setItems((current) =>
      current.map((entry) =>
        entry.id === item.id ? movedItem(entry, stage, decision.status) : entry,
      ),
    );
    toast(movedLabel(item.key, stage), {
      description: WORK_COPY.movedDescription,
      action: {
        label: WORK_COPY.undo,
        onClick: () =>
          setItems((current) =>
            current.map((entry) => (entry.id === item.id ? item : entry)),
          ),
      },
    });
  };

  return (
    <Providers>
      <div className="h-screen w-full overflow-hidden" data-story-frame="">
        <WorkPage
          route={route}
          onRouteChange={(next) => setRoute(next)}
          session={session}
          display={display}
          milestones={STORY_MILESTONES}
          ledger={{
            data,
            error: state === "error" || state === "stale" ? LOAD_ERROR : null,
            refresh: noop,
          }}
          scopeProject={
            route.projectId === null
              ? null
              : (() => {
                  const project = STORY_PROJECTS.find(
                    (entry) => entry.projectId === route.projectId,
                  );

                  return project
                    ? { name: project.name, color: project.color }
                    : null;
                })()
          }
          now={STORY_NOW}
          initialSearch={search}
          actions={{
            onOpenTaskPage: noop,
            onMove: move,
            onFollowEvidence: (item) =>
              setItems((current) =>
                current.map((entry) =>
                  entry.id === item.id
                    ? { ...entry, statusSource: "derived" }
                    : entry,
                ),
              ),
            onNewItem: noop,
            onConnectDeploySource: noop,
            onOpenDeploySource: noop,
          }}
          renderInspector={(close) =>
            itemError ? (
              <p className="p-4 text-sm" role="alert">
                {itemError}
              </p>
            ) : (
              <WorkDetail
                key={route.itemKey}
                detail={inspectorDetail(
                  items.find((item) => item.key === route.itemKey),
                )}
                session={session}
                now={STORY_NOW}
                onClose={close}
                onOpenTaskPage={noop}
                onOpenChat={noop}
                onOwnerChange={noop}
                milestones={projectMilestones(
                  items.find((item) => item.key === route.itemKey)?.projectId ??
                    "",
                )}
                onMilestoneChange={noop}
                onFollowEvidence={noop}
                onReviewPr={noop}
                onLinkPullRequest={noop}
                activity={STORY_ACTIVITY}
              />
            )
          }
        />
      </div>
    </Providers>
  );
}

export const BoardEveryone = () => <PageStory />;

export const BoardCompact = () => (
  <PageStory display={{ density: "compact" }} />
);

export const BoardInspectorOpen = () => (
  <PageStory route={{ itemKey: "ATL-311" }} />
);

export const BoardEveryStage = () => (
  <PageStory route={{ view: "everything" }} />
);

export const BoardHiddenStages = () => (
  <PageStory display={{ stages: ["in_progress", "in_review"] }} />
);

export const BoardGroupedByMilestone = () => (
  <PageStory display={{ grouping: "milestone" }} />
);

export const BoardGroupedByProjectNarrow = () => (
  <div className="w-[420px]">
    <PageStory display={{ grouping: "project" }} />
  </div>
);

export const MilestoneView = () => (
  <PageStory
    route={{
      view: "everything",
      projectId: ATLAS?.projectId ?? null,
      milestoneId: STORY_MILESTONES[0]?.id ?? null,
    }}
  />
);

export const ListGroupedByOwner = () => (
  <PageStory route={{ layout: "list" }} display={{ grouping: "owner" }} />
);

export const SingleStageGrid = () => <PageStory route={{ view: "live" }} />;

export const ReviewView = () => (
  <PageStory route={{ view: "needs_review", who: "me" }} />
);

export const ProjectWithDeploySource = () => (
  <PageStory route={{ projectId: ATLAS?.projectId ?? null }} />
);

export const ProjectWithoutDeploySource = () => (
  <PageStory route={{ projectId: BEACON?.projectId ?? null }} />
);

export const MemberView = () => (
  <PageStory
    session={MEMBER_SESSION}
    route={{ projectId: BEACON?.projectId ?? null }}
  />
);

export const ListLayout = () => <PageStory route={{ layout: "list" }} />;

export const StateLoading = () => <PageStory state="loading" />;

export const StateEmptyScope = () => <PageStory items={[]} />;

export const StateEmptyFiltered = () => <PageStory search="no such item" />;

export const StateReviewEmpty = () => (
  <PageStory route={{ view: "needs_review", who: "me" }} items={[]} />
);

export const StateReviewNoGithubLogin = () => (
  <PageStory
    route={{ view: "needs_review", who: "me" }}
    items={[]}
    session={{
      ...WORK_SESSION,
      currentUser: { ...WORK_SESSION.currentUser, githubLogin: null },
    }}
  />
);

export const StateErrorNoData = () => <PageStory state="error" />;

export const StateErrorStale = () => <PageStory state="stale" />;

export const StateNotices = () => (
  <PageStory
    ledger={{ truncated: true }}
    session={{
      ...WORK_SESSION,
      github: {
        status: "gh_signed_out",
        message: null,
        checkedAt: new Date(STORY_NOW).toISOString(),
      },
    }}
  />
);

export const StateItemLoadError = () => (
  <PageStory
    route={{ itemKey: "ATL-311" }}
    itemError="This item could not be loaded."
  />
);

function Detail({ member = false }: { member?: boolean }) {
  const session = member ? MEMBER_SESSION : WORK_SESSION;

  const [detail, setDetail] = useState<WorkItemDetail>({
    ...WORK_DETAIL,
    canDelete: !member,
    chats: WORK_DETAIL.chats.map((chat) => ({
      ...chat,
      canOpen: chat.ownerUserId === session.currentUser.userId,
    })),
  });

  return (
    <WorkDetail
      detail={detail}
      session={session}
      now={STORY_NOW}
      onClose={noop}
      onOpenTaskPage={noop}
      onOpenChat={noop}
      onOwnerChange={(userId) => {
        const owner = session.members.find((entry) => entry.userId === userId);
        setDetail((current) => ({
          ...current,
          owner: owner
            ? {
                userId: owner.userId,
                displayName: owner.displayName,
                avatarUrl: owner.avatarUrl,
              }
            : null,
        }));
      }}
      onFollowEvidence={() =>
        setDetail((current) => ({ ...current, statusSource: "derived" }))
      }
      onReviewPr={noop}
      onLinkPullRequest={noop}
      milestones={projectMilestones(detail.projectId)}
      onMilestoneChange={(milestoneId) =>
        setDetail((current) => ({
          ...current,
          milestone:
            STORY_MILESTONES.find((entry) => entry.id === milestoneId) ?? null,
        }))
      }
      activity={STORY_ACTIVITY}
    />
  );
}

export const DetailNeedsReview = () => (
  <Frame width={404}>
    <Detail />
  </Frame>
);

export const DetailMemberViewingOwnerChat = () => (
  <Frame width={404}>
    <Detail member />
  </Frame>
);

function slipCases(): WorkItem[] {
  const review = WORK_ITEMS.find((item) => item.key === "ATL-311");
  const progress = WORK_ITEMS.find((item) => item.key === "DLT-88");
  const merged = WORK_ITEMS.find((item) => item.key === "CDR-23");

  if (!review?.pullRequest || !progress || !merged)
    throw new Error("Missing slip fixtures");

  return [
    progress,
    {
      ...progress,
      id: "unknown-chat",
      key: "BCN-162",
      title: "Member chat after restart",
      chats: { count: 1, running: false, unknown: true },
      delegate: {
        providerId: STORY_PROVIDERS.review.id,
        threadId: "thr_unknown",
        running: false,
        statusKnown: false,
      },
    },
    ...WORK_ITEMS.filter(
      (item) => item.key === "EMB-61" || item.key === "BCN-150",
    ),
    review,
    {
      ...review,
      id: "failing",
      key: "ATL-501",
      title: "Failing checks",
      needsReview: null,
      pullRequest: {
        ...review.pullRequest,
        checks: { state: "failing", failed: 1, total: 9 },
      },
    },
    {
      ...review,
      id: "pending",
      key: "ATL-502",
      title: "Checks still running",
      needsReview: null,
      pullRequest: {
        ...review.pullRequest,
        checks: { state: "pending", failed: 0, total: 9 },
      },
    },
    {
      ...review,
      id: "error",
      key: "ATL-503",
      title: "PR refresh unavailable",
      needsReview: null,
      pullRequest: {
        ...review.pullRequest,
        fetchError: "PR status unavailable",
      },
    },
    {
      ...review,
      id: "unapproved",
      key: "ATL-504",
      title: "Repository awaits approval",
      needsReview: null,
      pullRequest: {
        ...review.pullRequest,
        access: "not_approved",
        state: "unknown",
        checks: { state: "unknown", failed: null, total: null },
        baseRef: null,
      },
    },
    merged,
    {
      ...merged,
      id: "marked-done",
      key: "ATL-505",
      title: "Status marked done",
      statusSource: "manual",
      pullRequest: null,
      pullRequestCount: 0,
    },
    {
      ...merged,
      id: "unreleased",
      key: "ATL-506",
      title: "Merge awaits release",
      deploy: {
        ...merged.deploy,
        state: "not_released",
        environment: "production",
      },
    },
    {
      ...merged,
      id: "deploy-error",
      key: "ATL-507",
      title: "Deploy check unavailable",
      deploy: {
        ...merged.deploy,
        state: "unavailable",
        environment: "production",
      },
    },
    ...WORK_ITEMS.filter((item) => item.key === "EMB-57"),
    makeWorkItem("ATL-508", "Backlog with a linked PR", "backlog", {
      pullRequest: review.pullRequest,
      pullRequestCount: 1,
    }),
    makeWorkItem("ATL-509", "To do", "todo"),
  ];
}

function SlipColumn({ density }: { density: WorkDensity }) {
  const cases = slipCases();

  const slip = (item: WorkItem) => (
    <WorkSlip
      key={item.id}
      item={item}
      now={STORY_NOW}
      density={density}
      currentUserId={WORK_SESSION.currentUser.userId}
      selected={item.key === "ATL-311"}
      tabbable={false}
      draggable={false}
      dragging={false}
      anyDragging={false}
      entryRef={noop}
      actions={{
        onOpen: noop,
        onOpenTaskPage: noop,
        onMove: noop,
        onFollowEvidence: noop,
      }}
      onActivate={noop}
      onDragStart={noop}
      onDragEnd={noop}
      onMenuClosed={noop}
    />
  );

  return (
    <div className={WORK_LANE_CONTAINER_CLASS}>
      <div
        className={cn(
          "flex flex-col",
          WORK_LANE_WELL_CLASS,
          density === "compact" ? "gap-1" : "gap-1.5",
        )}
      >
        {cases.filter((item) => !settledStage(item.stage)).map(slip)}
      </div>
      <div className="mt-3 flex flex-col p-1.5">
        {cases.filter((item) => settledStage(item.stage)).map(slip)}
      </div>
    </div>
  );
}

export const SlipMatrix = () => (
  <Frame width={640}>
    <div className="grid grid-cols-2 items-start gap-4 p-4">
      <SlipColumn density="comfortable" />
      <SlipColumn density="compact" />
    </div>
  </Frame>
);

export const SidebarSelectedView = () => (
  <Frame width={250}>
    <div className="h-[560px]">
      <WorkSidebar
        route={BASE_ROUTE}
        summary={WORK_SUMMARY}
        session={WORK_SESSION}
        isLoading={false}
        onNavigate={noop}
      />
    </div>
  </Frame>
);

const STORY_MILESTONE_ACTIONS = {
  create: async () => undefined,
  update: async () => undefined,
  remove: async () => undefined,
  load: async () => ({ name: "Beta", description: "", targetDate: null }),
};

export const SidebarMilestones = () => (
  <Frame width={280}>
    <div className="h-[560px]">
      <WorkSidebar
        route={{
          ...BASE_ROUTE,
          view: "everything",
          projectId: ATLAS?.projectId ?? null,
          milestoneId: STORY_MILESTONES[0]?.id ?? null,
        }}
        summary={WORK_SUMMARY}
        session={WORK_SESSION}
        isLoading={false}
        onNavigate={noop}
        milestoneActions={STORY_MILESTONE_ACTIONS}
        now={STORY_NOW}
      />
    </div>
  </Frame>
);

function DisplayStory() {
  const display = useStoryDisplay(BASE_ROUTE, {});
  const [layout, setLayout] = useState<"board" | "list">("board");

  return (
    <Frame width={480}>
      <div className="flex h-[640px] justify-end p-3">
        <DisplayPopover
          preference={display.preference}
          onPreferenceChange={display.change}
          onPreferenceReset={display.reset}
          layout={layout}
          onLayoutChange={setLayout}
          iconOnly={false}
          defaultOpen
        />
      </div>
    </Frame>
  );
}

export const DisplayPopoverOpen = () => <DisplayStory />;

export const SidebarNoGithubLogin = () => (
  <Frame width={250}>
    <WorkSidebar
      route={{ ...BASE_ROUTE, view: "needs_review" }}
      summary={WORK_SUMMARY}
      session={{
        ...WORK_SESSION,
        currentUser: { ...WORK_SESSION.currentUser, githubLogin: null },
      }}
      isLoading={false}
      onNavigate={noop}
    />
  </Frame>
);

export const SidebarGithubSignedOut = () => (
  <Frame width={250}>
    <WorkSidebar
      route={BASE_ROUTE}
      summary={WORK_SUMMARY}
      session={{
        ...WORK_SESSION,
        github: {
          status: "gh_signed_out",
          message: "GitHub CLI is signed out on the server",
          checkedAt: new Date(STORY_NOW).toISOString(),
        },
      }}
      isLoading={false}
      onNavigate={noop}
    />
  </Frame>
);

const deployResults: DeploySourceCheck[] = [
  {
    ok: true,
    environments: ["production"],
    latest: {
      state: "SUCCESS",
      createdAt: new Date(STORY_NOW - 2 * 60 * 60_000).toISOString(),
    },
  },
  { ok: true, environments: ["production"], latest: null },
  { ok: false, reason: "not_found", message: "Repository not found" },
  { ok: false, reason: "no_environment", message: "Environment not found" },
  {
    ok: false,
    reason: "gh_unavailable",
    message: "GitHub CLI is signed out on the server",
  },
];

export const DeploySourceDialogResults = () => (
  <Frame width={620}>
    <div className="space-y-4 p-4">
      {deployResults.map((result, index) => (
        <DeploySourceCheckResult
          key={index}
          result={result}
          repo={ATLAS?.repo ?? "example/atlas"}
          environment="production"
          now={STORY_NOW}
        />
      ))}
    </div>
  </Frame>
);
