import type {
  WorkItem,
  WorkItemDetail,
  WorkLedger,
  WorkSession,
  WorkSummary,
} from "../../shared/work-contract";
import type { WorkStage } from "../../work/stage";
import { makeWorkSession, PRIYA } from "../../test-fixtures";

export const STORY_NOW = Date.parse("2026-12-05T12:00:00.000Z");

const iso = (hours = 0) =>
  new Date(STORY_NOW - hours * 60 * 60_000).toISOString();

export const STORY_PROJECTS = [
  {
    projectId: "00000000000000000000000001",
    name: "Omnyo",
    prefix: "OMN",
    color: "#6e7bf2",
    repo: "alexburlis/omnyo",
  },
  {
    projectId: "00000000000000000000000002",
    name: "Paraspeech",
    prefix: "PARA",
    color: "#30a78f",
    repo: "alexburlis/paraspeech",
  },
  {
    projectId: "00000000000000000000000003",
    name: "Glassy UI",
    prefix: "GLAS",
    color: "#b38bfa",
    repo: "alexburlis/glassy-ui",
  },
  {
    projectId: "00000000000000000000000004",
    name: "Nest",
    prefix: "NEST",
    color: "#d9a04b",
    repo: "example/nest",
  },
  {
    projectId: "00000000000000000000000005",
    name: "Sledge",
    prefix: "SLED",
    color: "#e27691",
    repo: "alexburlis/sledge",
  },
];

export const WORK_SESSION: WorkSession = makeWorkSession();

export const MEMBER_SESSION: WorkSession = makeWorkSession(PRIYA);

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
      prefix === "PARA"
        ? 1
        : prefix === "GLAS" ||
            prefix === "SLED" ||
            (prefix === "NEST" && stage === "in_progress")
          ? 2
          : 0
    ];

  const stageAt =
    overrides.stageAt ?? (stage === "live" ? iso(2) : merged ? iso(4) : null);

  const hasSource = prefix !== "PARA" && prefix !== "GLAS";

  return {
    id,
    key,
    title,
    projectId: project.projectId,
    projectName: project.name,
    projectPrefix: project.prefix,
    projectColor: project.color,
    appProjectId: `proj_${project.prefix.toLowerCase()}`,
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
        prefix === "PARA" || ["OMN-318", "GLAS-25", "OMN-298"].includes(key)
          ? "codex"
          : "claude-code",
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

const review = makeWorkItem("OMN-311", "Rail spaces navigation", "in_review", {
  priority: "urgent",
  needsReview: {
    repo: "alexburlis/omnyo",
    number: 2210,
    url: "https://github.com/alexburlis/omnyo/pull/2210",
    requestedAt: iso(2 / 3),
  },
});

review.pullRequest = review.pullRequest
  ? {
      ...review.pullRequest,
      number: 2210,
      url: "https://github.com/alexburlis/omnyo/pull/2210",
    }
  : null;

const progress = [
  makeWorkItem("NEST-88", "Privacy page copy", "in_progress"),
  makeWorkItem(
    "OMN-318",
    "Bell opens the Needs you triage page",
    "in_progress",
    {
      priority: "urgent",
      delegate: {
        providerId: "codex",
        threadId: "thr_bell",
        running: true,
        statusKnown: true,
      },
    },
  ),
  makeWorkItem("PARA-150", "Speaker labels in exports", "in_progress", {
    delegate: null,
    chats: { count: 0, running: false, unknown: false },
    branch: { name: "para-150", seenAt: iso(24) },
  }),
  makeWorkItem("SLED-61", "Onboarding paywall copy and layout", "in_progress", {
    chats: { count: 1, running: false, unknown: false },
    delegate: {
      providerId: "claude-code",
      threadId: "thr_onboarding",
      running: false,
      statusKnown: true,
    },
    pullRequest: {
      repo: "alexburlis/sledge",
      number: 63,
      url: "https://github.com/alexburlis/sledge/pull/63",
      state: "draft",
      checks: { state: "none", failed: 0, total: 0 },
      baseRef: "main",
      mergedAt: null,
      fetchError: null,
      access: "approved",
    },
    pullRequestCount: 1,
  }),
  ...Array.from({ length: 2 }, (_, index) =>
    makeWorkItem(
      `OMN-${401 + index}`,
      `Progress item ${5 + index}`,
      "in_progress",
    ),
  ),
];

const reviewed = [
  review,
  makeWorkItem("PARA-142", "Guard empty transcript import", "in_review", {
    pullRequest: {
      repo: "alexburlis/paraspeech",
      number: 418,
      url: "https://github.com/alexburlis/paraspeech/pull/418",
      state: "open",
      checks: { state: "passing", failed: 0, total: 9 },
      baseRef: "main",
      mergedAt: null,
      fetchError: null,
      access: "approved",
    },
  }),
  makeWorkItem("GLAS-25", "Focus ring tokens for dark mode", "in_review", {
    pullRequest: {
      repo: "alexburlis/glassy-ui",
      number: 77,
      url: "https://github.com/alexburlis/glassy-ui/pull/77",
      state: "open",
      checks: { state: "failing", failed: 1, total: 9 },
      baseRef: "main",
      mergedAt: null,
      fetchError: null,
      access: "approved",
    },
  }),
  makeWorkItem("NEST-90", "FAQ structured data", "in_review", {
    delegate: null,
    chats: { count: 0, running: false, unknown: false },
  }),
  ...Array.from({ length: 2 }, (_, index) =>
    makeWorkItem(`OMN-${411 + index}`, `Review item ${5 + index}`, "in_review"),
  ),
];

const merged = [
  makeWorkItem("GLAS-23", "Token contrast pass", "merged"),
  makeWorkItem("OMN-305", "Settings gear first in the status bar", "merged", {
    deploy: {
      state: "not_released",
      environment: "production",
      label: "production",
      url: null,
      liveAt: null,
    },
  }),
  makeWorkItem("PARA-139", "Model picker cleanup", "merged", {
    stageAt: iso(24),
  }),
  ...Array.from({ length: 6 }, (_, index) =>
    makeWorkItem(`OMN-${421 + index}`, `Merged item ${4 + index}`, "merged"),
  ),
];

const live = [
  makeWorkItem("SLED-57", "App Store build 2.3 (412)", "live", {
    deploy: {
      state: "live",
      environment: "testflight",
      label: "TestFlight",
      url: null,
      liveAt: iso(2),
    },
  }),
  makeWorkItem("NEST-81", "Pricing table", "live", {
    stageAt: iso(24),
    deploy: {
      state: "live",
      environment: "production",
      label: "nest.app",
      url: "https://example.test",
      liveAt: iso(24),
    },
  }),
  makeWorkItem(
    "OMN-298",
    "Remote access through the omnyo.link relay",
    "live",
    {
      stageAt: iso(48),
      deploy: {
        state: "live",
        environment: "production",
        label: "Omnyo 0.41",
        url: null,
        liveAt: iso(48),
      },
    },
  ),
  ...Array.from({ length: 11 }, (_, index) =>
    makeWorkItem(`OMN-${431 + index}`, `Live item ${4 + index}`, "live"),
  ),
];

export const WORK_ITEMS = [...progress, ...reviewed, ...merged, ...live];

export const WORK_COLUMNS = [
  { stage: "in_progress", items: progress },
  { stage: "in_review", items: reviewed },
  { stage: "merged", items: merged },
  { stage: "live", items: live },
] satisfies Array<{ stage: WorkStage; items: WorkItem[] }>;

export const EARLIER_ITEMS = [
  makeWorkItem("OMN-450", "Future branch cleanup", "backlog"),
  makeWorkItem("PARA-160", "Queued export polish", "todo"),
];

export const PROJECTS_WITHOUT_DEPLOY_SOURCE = STORY_PROJECTS.filter(
  ({ prefix }) => prefix === "PARA" || prefix === "GLAS",
).map(({ projectId, name }) => ({ projectId, name }));

export const WORK_SUMMARY: WorkSummary = {
  counts: {
    all: 35,
    needsReview: 1,
    inProgress: 6,
    inReview: 6,
    merged: 9,
    live: 14,
    backlog: 2,
  },
  projects: STORY_PROJECTS.map(({ projectId, name, prefix, color }) => ({
    projectId,
    name,
    prefix,
    color,
    count: WORK_ITEMS.filter((item) => item.projectId === projectId).length,
  })),
};

export const WORK_LEDGER: WorkLedger = {
  items: WORK_ITEMS,
  total: 35,
  truncated: false,
  generatedAt: iso(),
  deploySources: STORY_PROJECTS.filter(({ prefix }) =>
    ["OMN", "NEST", "SLED"].includes(prefix),
  ).map(({ projectId, repo, name, prefix }) => ({
    projectId,
    projectName: name,
    repo,
    environment: prefix === "SLED" ? "testflight" : "production",
  })),
  projectsWithoutDeploySource: PROJECTS_WITHOUT_DEPLOY_SOURCE,
};

export const WORK_DETAIL: WorkItemDetail = {
  ...review,
  description:
    "Four captioned space tiles, a scope ring and a review entry point.",
  chats: [
    {
      threadId: review.delegate?.threadId ?? "thr_rail",
      title: "Rail spaces navigation",
      providerId: "claude-code",
      ownerUserId: "local-owner",
      ownerName: "Alex",
      liveStatus: "working",
      statusKnown: true,
      reportedAt: iso(),
      canOpen: true,
    },
  ],
  pullRequests: [
    {
      repo: "alexburlis/omnyo",
      number: 2210,
      url: "https://github.com/alexburlis/omnyo/pull/2210",
      title: "Rail spaces navigation",
      state: "open",
      checks: { state: "passing", failed: 0, total: 9 },
      headRef: "rail-spaces",
      baseRef: "main",
      mergedAt: null,
      reviewDecision: null,
      fetchedAt: iso(),
      fetchError: null,
      access: "approved",
      reviewRequests: [
        { kind: "user", login: "alexburlis", requestedAt: iso(2 / 3) },
      ],
    },
  ],
  deploys: [],
  deploySource: { repo: "alexburlis/omnyo", environment: "production" },
  lifecycleIndex: 4,
  canDelete: true,
};
