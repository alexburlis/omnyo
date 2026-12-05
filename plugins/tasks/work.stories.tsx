import { useState, type ReactNode } from "react";
import type {
  DeploySourceCheck,
  WorkItem,
  WorkItemDetail,
} from "./shared/work-contract";
import type { WorkRoute } from "./shell/routes";
import { WorkBoard } from "./views/work/board";
import { WorkCard } from "./views/work/card";
import { WorkList } from "./views/work/list";
import { WorkSidebar } from "./views/work/sidebar";
import { WorkDetail } from "./views/work/detail";
import { ProviderNamesContext } from "./views/work/people";
import {
  WorkTopBar,
  type WorkFilters,
  type WorkSort,
} from "./views/work/topbar";
import { DeploySourceCheckResult } from "./views/work/deploy-source-dialog";
import {
  EARLIER_ITEMS,
  MEMBER_SESSION,
  PROJECTS_WITHOUT_DEPLOY_SOURCE,
  STORY_NOW,
  STORY_PROJECTS,
  WORK_COLUMNS,
  WORK_DETAIL,
  WORK_ITEMS,
  WORK_SESSION,
  WORK_SUMMARY,
  makeWorkItem,
} from "./views/work/story-fixtures";

export default { title: "Work" };

const route: WorkRoute = {
  kind: "work",
  view: "all",
  who: "everyone",
  projectId: null,
  layout: "board",
  earlier: false,
  itemKey: null,
};

const noop = () => undefined;

const STORY_PROVIDER_NAMES: ReadonlyMap<string, string> = new Map([
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
]);

function Frame({
  children,
  width = 1560,
}: {
  children: ReactNode;
  width?: number;
}) {
  return (
    <div className="p-6">
      <div
        className="overflow-hidden rounded-xl border border-border bg-background text-foreground"
        style={{ width, minHeight: 480 }}
      >
        <ProviderNamesContext.Provider value={STORY_PROVIDER_NAMES}>
          {children}
        </ProviderNamesContext.Provider>
      </div>
    </div>
  );
}

function Board({
  earlier = false,
  ghost = false,
}: {
  earlier?: boolean;
  ghost?: boolean;
}) {
  const activeColumns = ghost
    ? WORK_COLUMNS.map((column) => ({
        ...column,
        items: column.items.filter((item) => item.projectPrefix === "PARA"),
      }))
    : WORK_COLUMNS;

  const columns = earlier
    ? [
        {
          stage: "backlog" as const,
          items: EARLIER_ITEMS.filter((item) => item.stage === "backlog"),
        },
        {
          stage: "todo" as const,
          items: EARLIER_ITEMS.filter((item) => item.stage === "todo"),
        },
        ...activeColumns,
      ]
    : activeColumns;

  return (
    <WorkBoard
      columns={columns}
      now={STORY_NOW}
      selectedKey={ghost ? null : "OMN-311"}
      onSelect={noop}
      onMove={noop}
      canConnectDeploySource
      onConnectDeploySource={noop}
      deploySourceCount={ghost ? 0 : 3}
      projectsWithoutDeploySource={
        ghost
          ? PROJECTS_WITHOUT_DEPLOY_SOURCE.filter(
              (project) => project.name === "Paraspeech",
            )
          : PROJECTS_WITHOUT_DEPLOY_SOURCE
      }
      projectWithoutDeploySource={ghost}
    />
  );
}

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
      activity={
        <div className="space-y-3 text-sm">
          <p>Claude Code opened PR #2210 from rail-spaces.</p>
          <p className="text-muted-foreground">
            Checks passed. Review requested from Alex.
          </p>
        </div>
      }
    />
  );
}

export const BoardEveryone = () => {
  const [layout, setLayout] = useState<"board" | "list">("board");
  const [earlier, setEarlier] = useState(false);

  const [filters, setFilters] = useState<WorkFilters>({
    owners: [],
    priorities: [],
  });

  const [sort, setSort] = useState<WorkSort>("priority");

  const items = [...WORK_ITEMS, ...(earlier ? EARLIER_ITEMS : [])].filter(
    (item) =>
      (filters.owners.length === 0 ||
        (item.owner !== null && filters.owners.includes(item.owner.userId))) &&
      (filters.priorities.length === 0 ||
        filters.priorities.includes(item.priority)),
  );

  if (sort === "recent")
    items.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));

  const baseColumns = earlier
    ? [
        { stage: "backlog" as const, items: [] },
        { stage: "todo" as const, items: [] },
        ...WORK_COLUMNS,
      ]
    : WORK_COLUMNS;

  const columns = baseColumns.map((column) => ({
    ...column,
    items: items.filter((item) => item.stage === column.stage),
  }));

  return (
    <Frame width={1840}>
      <div className="flex h-[780px]">
        <div className="w-52 shrink-0 border-r border-border">
          <WorkSidebar
            route={route}
            summary={WORK_SUMMARY}
            session={WORK_SESSION}
            isLoading={false}
            onNavigate={noop}
          />
        </div>
        <div className="min-w-0 flex-1 overflow-auto">
          <WorkTopBar
            title="Everyone · All projects"
            layout={layout}
            onLayoutChange={setLayout}
            earlier={earlier}
            onEarlierChange={setEarlier}
            itemCount={items.length}
            filters={filters}
            onFiltersChange={setFilters}
            sort={sort}
            onSortChange={setSort}
            members={WORK_SESSION.members}
          />
          {layout === "board" ? (
            <WorkBoard
              columns={columns}
              now={STORY_NOW}
              selectedKey="OMN-311"
              onSelect={noop}
              onMove={noop}
              canConnectDeploySource
              onConnectDeploySource={noop}
              deploySourceCount={3}
              projectsWithoutDeploySource={PROJECTS_WITHOUT_DEPLOY_SOURCE}
            />
          ) : (
            <WorkList
              groups={columns}
              now={STORY_NOW}
              selectedKey="OMN-311"
              onSelect={noop}
            />
          )}
        </div>
        <div className="w-[404px] shrink-0">
          <Detail />
        </div>
      </div>
    </Frame>
  );
};

export const BoardProjectWithoutDeploySource = () => (
  <Frame>
    <Board ghost />
  </Frame>
);

export const ShowEarlierStages = () => (
  <Frame width={1920}>
    <Board earlier />
  </Frame>
);

export const ListLayout = () => (
  <Frame width={1100}>
    <WorkList
      groups={WORK_COLUMNS}
      now={STORY_NOW}
      selectedKey="OMN-311"
      onSelect={noop}
    />
  </Frame>
);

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

function chipsCases(): WorkItem[] {
  const review = WORK_ITEMS.find((item) => item.key === "OMN-311");
  const progress = WORK_ITEMS.find((item) => item.key === "NEST-88");
  const merged = WORK_ITEMS.find((item) => item.key === "GLAS-23");

  if (!review?.pullRequest || !progress || !merged)
    throw new Error("Missing chip fixtures");

  return [
    progress,
    {
      ...progress,
      id: "unknown-chat",
      key: "PARA-162",
      title: "Member chat after restart",
      chats: { count: 1, running: false, unknown: true },
      delegate: {
        providerId: "codex",
        threadId: "thr_unknown",
        running: false,
        statusKnown: false,
      },
    },
    ...WORK_ITEMS.filter(
      (item) => item.key === "SLED-61" || item.key === "PARA-150",
    ),
    review,
    {
      ...review,
      id: "failing",
      key: "OMN-501",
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
      key: "OMN-502",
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
      key: "OMN-503",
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
      key: "OMN-504",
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
      key: "OMN-505",
      title: "Status marked done",
      pullRequest: null,
      pullRequestCount: 0,
    },
    {
      ...merged,
      id: "unreleased",
      key: "OMN-506",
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
      key: "OMN-507",
      title: "Deploy check unavailable",
      deploy: {
        ...merged.deploy,
        state: "unavailable",
        environment: "production",
      },
    },
    ...WORK_ITEMS.filter((item) => item.key === "SLED-57"),
    makeWorkItem("OMN-508", "Backlog with a linked PR", "backlog", {
      pullRequest: review.pullRequest,
      pullRequestCount: 1,
    }),
    makeWorkItem("OMN-509", "To do", "todo"),
  ];
}

export const CardChipMatrix = () => (
  <Frame width={1000}>
    <div className="grid grid-cols-3 gap-4 p-4">
      {chipsCases().map((item) => (
        <WorkCard
          key={item.id}
          item={item}
          now={STORY_NOW}
          selected={false}
          onSelect={noop}
        />
      ))}
    </div>
  </Frame>
);

export const SidebarNoGithubLogin = () => (
  <Frame width={250}>
    <WorkSidebar
      route={{ ...route, view: "needs_review" }}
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
      route={route}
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
          repo={STORY_PROJECTS[0]?.repo ?? "alexburlis/omnyo"}
          environment="production"
          now={STORY_NOW}
        />
      ))}
    </div>
  </Frame>
);

export const ReducedMotionRunningCard = () => {
  const item = WORK_ITEMS.find((entry) => entry.chats.running);

  if (!item) throw new Error("Missing running card fixture");

  return (
    <Frame width={360}>
      <div className="p-4 [&_.animate-pulse]:animate-none">
        <WorkCard
          item={item}
          now={STORY_NOW}
          selected={false}
          onSelect={noop}
        />
      </div>
    </Frame>
  );
};
