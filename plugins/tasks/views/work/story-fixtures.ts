import type {
  WorkItem,
  WorkItemDetail,
  WorkLedger,
  WorkSession,
  WorkSummary,
} from "../../shared/work-contract";
import type { WorkStage } from "../../work/stage";
import type { WorkMilestoneInfo } from "./model";
import { makeWorkSession, PRIYA } from "../../test-fixtures";

export const STORY_NOW = Date.parse("2026-12-05T12:00:00.000Z");

const iso = (hours = 0) =>
  new Date(STORY_NOW - hours * 60 * 60_000).toISOString();

export const STORY_PROJECTS = [
  {
    projectId: "00000000000000000000000001",
    name: "Atlas",
    prefix: "ATL",
    color: "#6e7bf2",
    repo: "example/atlas",
  },
  {
    projectId: "00000000000000000000000002",
    name: "Beacon",
    prefix: "BCN",
    color: "#30a78f",
    repo: "example/beacon",
  },
  {
    projectId: "00000000000000000000000003",
    name: "Cedar",
    prefix: "CDR",
    color: "#b38bfa",
    repo: "example/cedar",
  },
  {
    projectId: "00000000000000000000000004",
    name: "Delta",
    prefix: "DLT",
    color: "#d9a04b",
    repo: "example/delta",
  },
  {
    projectId: "00000000000000000000000005",
    name: "Ember",
    prefix: "EMB",
    color: "#e27691",
    repo: "example/ember",
  },
];

export const STORY_PROVIDERS = {
  build: { id: "agent-build", name: "Build agent" },
  review: { id: "agent-review", name: "Review agent" },
} as const;

const OWNER_NAME = "Morgan Reyes";

const OWNER_GITHUB = "morgan-reyes";

function genericSession(session: WorkSession): WorkSession {
  const rename = <Member extends WorkSession["members"][number]>(
    member: Member,
  ): Member =>
    member.userId === "local-owner"
      ? { ...member, displayName: OWNER_NAME, githubLogin: OWNER_GITHUB }
      : member;

  return {
    ...session,
    currentUser: rename(session.currentUser),
    members: session.members.map(rename),
  };
}

export const WORK_SESSION: WorkSession = genericSession(makeWorkSession());

export const MEMBER_SESSION: WorkSession = genericSession(
  makeWorkSession(PRIYA),
);

const ATLAS_ID = "00000000000000000000000001";

const DELTA_ID = "00000000000000000000000004";

/** Milestones in summary order: projects by name, then position. Progress is filled in from the items below. */
const MILESTONES = [
  {
    id: "0000000000000000000000MS01",
    name: "Beta",
    projectId: ATLAS_ID,
    targetDate: "2026-12-20",
  },
  {
    id: "0000000000000000000000MS02",
    name: "Public launch",
    projectId: ATLAS_ID,
    targetDate: "2027-01-15",
  },
  {
    id: "0000000000000000000000MS03",
    name: "Spring clean",
    projectId: DELTA_ID,
    targetDate: "2026-12-01",
  },
] as const;

const MILESTONE_BY_KEY: Record<string, (typeof MILESTONES)[number]> = {
  "ATL-311": MILESTONES[0],
  "ATL-401": MILESTONES[0],
  "ATL-402": MILESTONES[0],
  "ATL-305": MILESTONES[0],
  "ATL-298": MILESTONES[0],
  "ATL-421": MILESTONES[0],
  "ATL-411": MILESTONES[1],
  "ATL-450": MILESTONES[1],
  "DLT-88": MILESTONES[2],
  "DLT-90": MILESTONES[2],
  "DLT-81": MILESTONES[2],
};

let sequence = 0;

export function makeWorkItem(
  key: string,
  title: string,
  stage: WorkStage,
  overrides: Partial<WorkItem> = {},
): WorkItem {
  const prefix = key.split("-")[0];
  const project = STORY_PROJECTS.find((entry) => entry.prefix === prefix);

  if (!project) throw new Error("Missing fixture project");
  const merged = stage === "merged" || stage === "live";
  const number = Number(key.split("-")[1]);
  const id = String(++sequence).padStart(26, "0");

  const owner =
    WORK_SESSION.members[
      prefix === "BCN"
        ? 1
        : prefix === "CDR" ||
            prefix === "EMB" ||
            (prefix === "DLT" && stage === "in_progress")
          ? 2
          : 0
    ];

  const stageAt =
    overrides.stageAt ?? (stage === "live" ? iso(2) : merged ? iso(4) : null);

  const hasSource = prefix !== "BCN" && prefix !== "CDR";

  return {
    id,
    key,
    title,
    projectId: project.projectId,
    projectName: project.name,
    projectPrefix: project.prefix,
    projectColor: project.color,
    appProjectId: `proj_${project.prefix.toLowerCase()}`,
    milestone: MILESTONE_BY_KEY[key]
      ? { id: MILESTONE_BY_KEY[key].id, name: MILESTONE_BY_KEY[key].name }
      : null,
    priority: "medium",
    status: merged ? "done" : stage,
    statusSource: "derived",
    stage,
    stageAt,
    updatedAt: iso(1),
    owner: owner
      ? {
          userId: owner.userId,
          displayName: owner.displayName,
          avatarUrl: owner.avatarUrl,
        }
      : null,
    creatorUserId: "local-owner",
    delegate: {
      providerId:
        prefix === "BCN" || ["ATL-318", "CDR-25", "ATL-298"].includes(key)
          ? STORY_PROVIDERS.review.id
          : STORY_PROVIDERS.build.id,
      threadId: `thr_${id}`,
      running: stage === "in_progress",
      statusKnown: true,
    },
    chats: { count: 1, running: stage === "in_progress", unknown: false },
    branch: null,
    pullRequest:
      stage === "in_review" || merged
        ? {
            repo: project.repo,
            number,
            url: `https://github.com/${project.repo}/pull/${number}`,
            state: merged ? "merged" : "open",
            checks: { state: "passing", failed: 0, total: 9 },
            baseRef: "main",
            mergedAt: merged ? (stage === "live" ? iso(4) : stageAt) : null,
            fetchError: null,
            access: "approved",
          }
        : null,
    pullRequestCount: stage === "in_review" || merged ? 1 : 0,
    deploy: {
      state:
        stage === "live"
          ? "live"
          : stage === "merged"
            ? hasSource
              ? "not_released"
              : "no_source"
            : "not_applicable",
      environment:
        stage === "live" || (stage === "merged" && hasSource)
          ? "production"
          : null,
      label:
        stage === "live" || (stage === "merged" && hasSource)
          ? "production"
          : null,
      url: stage === "live" ? "https://example.test" : null,
      liveAt: stage === "live" ? iso(2) : null,
    },
    needsReview: null,
    ...overrides,
  };
}

const review = makeWorkItem("ATL-311", "Rail navigation", "in_review", {
  priority: "urgent",
  needsReview: {
    repo: "example/atlas",
    number: 2210,
    url: "https://github.com/example/atlas/pull/2210",
    requestedAt: iso(2 / 3),
  },
});

review.pullRequest = review.pullRequest
  ? {
      ...review.pullRequest,
      number: 2210,
      url: "https://github.com/example/atlas/pull/2210",
    }
  : null;

const progress = [
  makeWorkItem("DLT-88", "Privacy page copy", "in_progress"),
  makeWorkItem(
    "ATL-318",
    "Notification bell opens the triage page",
    "in_progress",
    {
      priority: "urgent",
      delegate: {
        providerId: STORY_PROVIDERS.review.id,
        threadId: "thr_bell",
        running: true,
        statusKnown: true,
      },
    },
  ),
  makeWorkItem("BCN-150", "Speaker labels in exports", "in_progress", {
    delegate: null,
    chats: { count: 0, running: false, unknown: false },
    branch: { name: "bcn-150", seenAt: iso(24) },
  }),
  makeWorkItem("EMB-61", "Onboarding copy and layout", "in_progress", {
    chats: { count: 1, running: false, unknown: false },
    delegate: {
      providerId: STORY_PROVIDERS.build.id,
      threadId: "thr_onboarding",
      running: false,
      statusKnown: true,
    },
    pullRequest: {
      repo: "example/ember",
      number: 63,
      url: "https://github.com/example/ember/pull/63",
      state: "draft",
      checks: { state: "none", failed: 0, total: 0 },
      baseRef: "main",
      mergedAt: null,
      fetchError: null,
      access: "approved",
    },
    pullRequestCount: 1,
  }),
  makeWorkItem("ATL-401", "Retry failed uploads", "in_progress", {
    priority: "high",
  }),
  makeWorkItem("ATL-402", "Cache warm-up on start", "in_progress"),
];

const reviewed = [
  review,
  makeWorkItem("BCN-142", "Guard empty file import", "in_review", {
    pullRequest: {
      repo: "example/beacon",
      number: 418,
      url: "https://github.com/example/beacon/pull/418",
      state: "open",
      checks: { state: "passing", failed: 0, total: 9 },
      baseRef: "main",
      mergedAt: null,
      fetchError: null,
      access: "approved",
    },
  }),
  makeWorkItem("CDR-25", "Focus ring tokens for dark mode", "in_review", {
    pullRequest: {
      repo: "example/cedar",
      number: 77,
      url: "https://github.com/example/cedar/pull/77",
      state: "open",
      checks: { state: "failing", failed: 1, total: 9 },
      baseRef: "main",
      mergedAt: null,
      fetchError: null,
      access: "approved",
    },
  }),
  makeWorkItem("DLT-90", "FAQ structured data", "in_review", {
    delegate: null,
    chats: { count: 0, running: false, unknown: false },
  }),
  makeWorkItem("ATL-411", "Paginate the audit log", "in_review"),
  makeWorkItem(
    "ATL-412",
    "Keyboard shortcuts for the settings dialog",
    "in_review",
  ),
];

const merged = [
  makeWorkItem("CDR-23", "Token contrast pass", "merged"),
  makeWorkItem("ATL-305", "Settings button first in the status bar", "merged", {
    deploy: {
      state: "not_released",
      environment: "production",
      label: "production",
      url: null,
      liveAt: null,
    },
  }),
  makeWorkItem("BCN-139", "Model picker cleanup", "merged", {
    stageAt: iso(24),
  }),
  ...[
    "Trim unused icons",
    "Faster search index rebuild",
    "Empty state for archived items",
    "Validate webhook payloads",
    "Remove the legacy export path",
    "Clearer password reset email",
  ].map((title, index) => makeWorkItem(`ATL-${421 + index}`, title, "merged")),
];

const live = [
  makeWorkItem("EMB-57", "Mobile build 2.3 (412)", "live", {
    deploy: {
      state: "live",
      environment: "beta",
      label: "beta",
      url: null,
      liveAt: iso(2),
    },
  }),
  makeWorkItem("DLT-81", "Pricing table", "live", {
    stageAt: iso(24),
    deploy: {
      state: "live",
      environment: "production",
      label: "prod",
      url: "https://example.test",
      liveAt: iso(24),
    },
  }),
  makeWorkItem("ATL-298", "Remote access through the relay", "live", {
    stageAt: iso(48),
    deploy: {
      state: "live",
      environment: "production",
      label: "Atlas 0.41",
      url: null,
      liveAt: iso(48),
    },
  }),
  ...[
    "Dark mode for charts",
    "Bulk invite from a file",
    "Image upload size limit",
    "Session timeout warning",
    "Weekly digest email",
    "Inline table editing",
    "Locale-aware date format",
    "Audit log export",
    "Faster first load",
    "Accessible colour picker",
    "Two-step sign-in",
  ].map((title, index) => makeWorkItem(`ATL-${431 + index}`, title, "live")),
];

export const WORK_ITEMS = [...progress, ...reviewed, ...merged, ...live];

export const WORK_COLUMNS = [
  { stage: "in_progress", items: progress },
  { stage: "in_review", items: reviewed },
  { stage: "merged", items: merged },
  { stage: "live", items: live },
] satisfies Array<{ stage: WorkStage; items: WorkItem[] }>;

export const EARLIER_ITEMS = [
  makeWorkItem("ATL-450", "Branch cleanup job", "backlog"),
  makeWorkItem("BCN-160", "Export polish", "todo"),
];

export const PROJECTS_WITHOUT_DEPLOY_SOURCE = STORY_PROJECTS.filter(
  ({ prefix }) => prefix === "BCN" || prefix === "CDR",
).map(({ projectId, name }) => ({ projectId, name }));

/** The fixture milestones with progress counted from every fixture item. */
export const STORY_MILESTONES: WorkMilestoneInfo[] = MILESTONES.map(
  (milestone) => {
    const items = [...WORK_ITEMS, ...EARLIER_ITEMS].filter(
      (item) => item.milestone?.id === milestone.id,
    );

    return {
      ...milestone,
      total: items.length,
      done: items.filter(
        (item) => item.stage === "merged" || item.stage === "live",
      ).length,
    };
  },
);

export const WORK_SUMMARY: WorkSummary = {
  counts: {
    all: 35,
    needsReview: 1,
    inProgress: 6,
    inReview: 6,
    merged: 9,
    live: 14,
    backlog: 2,
    everything: 37,
  },
  projects: STORY_PROJECTS.map(({ projectId, name, prefix, color }) => ({
    projectId,
    name,
    prefix,
    color,
    count: WORK_ITEMS.filter((item) => item.projectId === projectId).length,
    milestones: STORY_MILESTONES.filter(
      (milestone) => milestone.projectId === projectId,
    ).map(({ id, name, targetDate, total, done }) => ({
      id,
      name,
      targetDate,
      total,
      done,
    })),
  })),
};

export const WORK_LEDGER: WorkLedger = {
  items: WORK_ITEMS,
  total: 35,
  truncated: false,
  generatedAt: iso(),
  deploySources: STORY_PROJECTS.filter(({ prefix }) =>
    ["ATL", "DLT", "EMB"].includes(prefix),
  ).map(({ projectId, repo, name, prefix }) => ({
    projectId,
    projectName: name,
    repo,
    environment: prefix === "EMB" ? "beta" : "production",
  })),
  projectsWithoutDeploySource: PROJECTS_WITHOUT_DEPLOY_SOURCE,
};

export const WORK_DETAIL: WorkItemDetail = {
  ...review,
  description: "A rail of scope tiles, a scope ring and a review entry point.",
  chats: [
    {
      threadId: review.delegate?.threadId ?? "thr_rail",
      title: "Rail navigation",
      providerId: STORY_PROVIDERS.build.id,
      ownerUserId: "local-owner",
      ownerName: OWNER_NAME,
      liveStatus: "working",
      statusKnown: true,
      reportedAt: iso(),
      canOpen: true,
    },
  ],
  pullRequests: [
    {
      repo: "example/atlas",
      number: 2210,
      url: "https://github.com/example/atlas/pull/2210",
      title: "Rail navigation",
      state: "open",
      checks: { state: "passing", failed: 0, total: 9 },
      headRef: "rail-navigation",
      baseRef: "main",
      mergedAt: null,
      reviewDecision: null,
      fetchedAt: iso(),
      fetchError: null,
      access: "approved",
      reviewRequests: [
        { kind: "user", login: OWNER_GITHUB, requestedAt: iso(2 / 3) },
      ],
    },
  ],
  deploys: [],
  deploySource: { repo: "example/atlas", environment: "production" },
  lifecycleIndex: 4,
  canDelete: true,
};
