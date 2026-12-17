import { describe, expect, it } from "vitest";
import type { WorkItem } from "../../shared/work-contract";
import {
  ACTIVE_STAGES,
  EMPTY_FILTERS,
  NO_MILESTONE,
  NO_OWNER,
  activeFilterCount,
  firstFocus,
  groupLanes,
  groupWorkItems,
  hiddenStages,
  initialNarrowStage,
  laneSummary,
  milestoneOverdue,
  moveGroupedFocus,
  matchesFilters,
  matchesSearch,
  moveDecision,
  moveFocus,
  moveGridFocus,
  movedItem,
  neighbourAfterRemoval,
  paneMode,
  shortAge,
  slipAccessibleName,
  slipEvidence,
  slipFact,
  slipTone,
  sortWorkItems,
  spokenAge,
} from "./model";
import {
  STORY_MILESTONES,
  STORY_NOW,
  WORK_ITEMS,
  makeWorkItem,
} from "./story-fixtures";

const minutesAgo = (minutes: number) =>
  new Date(STORY_NOW - minutes * 60_000).toISOString();

function item(key: string, overrides: Partial<WorkItem> = {}): WorkItem {
  return makeWorkItem(key, `Item ${key}`, "in_review", overrides);
}

function pr(
  overrides: Partial<NonNullable<WorkItem["pullRequest"]>> = {},
): NonNullable<WorkItem["pullRequest"]> {
  return {
    repo: "example/atlas",
    number: 12,
    url: "https://github.com/example/atlas/pull/12",
    state: "open",
    checks: { state: "passing", failed: 0, total: 2 },
    baseRef: "main",
    mergedAt: null,
    fetchError: null,
    access: "approved",
    ...overrides,
  };
}

const review = {
  repo: "example/atlas",
  number: 12,
  url: "https://github.com/example/atlas/pull/12",
  requestedAt: minutesAgo(40),
};

const quiet = { count: 1, running: false, unknown: false };

describe("slip state dot", () => {
  it("covers all eight rows, first match winning", () => {
    const cases: Array<[WorkItem, string, string]> = [
      [
        item("ATL-1", {
          needsReview: review,
          pullRequest: pr({
            checks: { state: "failing", failed: 1, total: 2 },
          }),
        }),
        "warning",
        "Needs your review",
      ],
      [
        item("ATL-2", {
          chats: { count: 1, running: true, unknown: false },
          pullRequest: pr({
            checks: { state: "failing", failed: 1, total: 2 },
          }),
        }),
        "error",
        "Checks failed",
      ],
      [
        item("ATL-3", { pullRequest: pr({ fetchError: "timeout" }) }),
        "warning",
        "Status unreadable",
      ],
      [
        item("ATL-4", { pullRequest: pr({ access: "not_approved" }) }),
        "warning",
        "Status unreadable",
      ],
      [
        makeWorkItem("ATL-5", "Deploy", "merged", {
          deploy: {
            state: "unavailable",
            environment: "production",
            label: null,
            url: null,
            liveAt: null,
          },
        }),
        "warning",
        "Status unreadable",
      ],
      [
        makeWorkItem("ATL-6", "Unknown chat", "in_progress", {
          chats: { count: 1, running: false, unknown: true },
        }),
        "warning",
        "Status unreadable",
      ],
      [
        makeWorkItem("ATL-7", "Running", "in_progress"),
        "active",
        "Chat running",
      ],
      [makeWorkItem("ATL-8", "Released", "live"), "result", "Deployed"],
      [
        item("ATL-9", {
          chats: quiet,
          pullRequest: pr({
            checks: { state: "pending", failed: 0, total: 2 },
          }),
        }),
        "pending",
        "Checks running",
      ],
      [
        makeWorkItem("ATL-10", "Merged", "merged", { chats: quiet }),
        "neutral",
        "Merged",
      ],
      [item("ATL-11", { chats: quiet }), "pending", "Waiting"],
    ];

    for (const [entry, tone, label] of cases)
      expect(slipTone(entry), entry.key).toEqual({ tone, label });
  });

  it("treats a running chat with an unknown sibling as running, not unreadable", () => {
    const entry = makeWorkItem("ATL-12", "Running", "in_progress", {
      chats: { count: 2, running: true, unknown: true },
    });

    expect(slipTone(entry).label).toBe("Chat running");
  });
});

describe("rail signals", () => {
  it("counts every signal and puts the most urgent first", () => {
    const lane = [
      item("ATL-1", { needsReview: review }),
      item("ATL-2", { needsReview: review }),
      item("ATL-3", {
        pullRequest: pr({ checks: { state: "failing", failed: 2, total: 4 } }),
      }),
      item("ATL-4", { pullRequest: pr({ fetchError: "timeout" }) }),
      item("ATL-5", { chats: { count: 1, running: true, unknown: false } }),
    ];

    const summary = laneSummary(lane);
    expect(summary.count).toBe(5);
    expect(summary.top).toEqual({
      kind: "needs_you",
      count: 2,
      label: "2 need you",
    });
    expect(summary.signals.map((signal) => signal.label)).toEqual([
      "2 need you",
      "1 failing",
      "1 unreadable",
      "1 running",
    ]);
  });

  it("names merged items waiting on a release and stays quiet otherwise", () => {
    const merged = makeWorkItem("ATL-6", "Merged", "merged");

    expect(merged.deploy.state).toBe("not_released");
    expect(laneSummary([merged]).top?.label).toBe("1 unverified");
    expect(laneSummary([makeWorkItem("ATL-7", "Live", "live")]).top).toBeNull();
    expect(laneSummary([]).signals).toEqual([]);
  });

  it("uses the singular for one review request", () => {
    expect(
      laneSummary([item("ATL-8", { needsReview: review })]).top?.label,
    ).toBe("1 needs you");
  });

  it("derives lanes from the same items, so counts match the lanes", () => {
    const lanes = groupLanes(ACTIVE_STAGES, WORK_ITEMS);

    expect(lanes.map((lane) => laneSummary(lane.items).count)).toEqual([
      6, 6, 9, 14,
    ]);
  });
});

describe("lane stages", () => {
  it("lists the stages Display hides, in board order", () => {
    expect(hiddenStages(ACTIVE_STAGES)).toEqual(["backlog", "todo", "done"]);
    expect(hiddenStages(["live", "backlog"])).toEqual([
      "todo",
      "in_progress",
      "in_review",
      "done",
      "merged",
    ]);
    expect(
      hiddenStages([
        "backlog",
        "todo",
        "in_progress",
        "in_review",
        "done",
        "merged",
        "live",
      ]),
    ).toEqual([]);
  });
});

describe("group by", () => {
  const labels = { noMilestone: "No milestone", noOwner: "No owner" };

  it("returns no groups when grouping is off", () => {
    expect(groupWorkItems(WORK_ITEMS, "none", STORY_MILESTONES, labels)).toBe(
      null,
    );
  });

  it("orders milestones as the summary does, leaves out empty ones and puts no milestone last", () => {
    const groups = groupWorkItems(
      WORK_ITEMS,
      "milestone",
      STORY_MILESTONES,
      labels,
    );

    expect(groups?.map((group) => group.label)).toEqual([
      "Beta",
      "Public launch",
      "Spring clean",
      "No milestone",
    ]);
    expect(groups?.at(-1)?.milestone).toBeNull();
    expect(groups?.[0]?.milestone?.id).toBe(STORY_MILESTONES[0]?.id);
    expect(groups?.reduce((sum, group) => sum + group.items.length, 0)).toBe(
      WORK_ITEMS.length,
    );

    const onlyLaunch = groupWorkItems(
      WORK_ITEMS.filter((entry) => entry.milestone?.name === "Public launch"),
      "milestone",
      STORY_MILESTONES,
      labels,
    );

    expect(onlyLaunch?.map((group) => group.label)).toEqual(["Public launch"]);
  });

  it("groups by project with its colour and by owner with no owner last", () => {
    const projects = groupWorkItems(
      WORK_ITEMS,
      "project",
      STORY_MILESTONES,
      labels,
    );

    expect(projects?.every((group) => group.color !== null)).toBe(true);
    expect(projects?.map((group) => group.label)).toEqual(
      [...new Set(WORK_ITEMS.map((entry) => entry.projectName))].sort(
        (left, right) => left.localeCompare(right),
      ),
    );

    const unowned = makeWorkItem("ATL-990", "Nobody's", "in_progress", {
      owner: null,
    });

    const owners = groupWorkItems(
      [unowned, ...WORK_ITEMS],
      "owner",
      STORY_MILESTONES,
      labels,
    );

    expect(owners?.at(-1)?.label).toBe("No owner");
    expect(owners?.at(-1)?.items).toEqual([unowned]);
    expect(owners?.slice(0, -1).every((group) => group.owner !== null)).toBe(
      true,
    );
  });

  it("flags an unfinished milestone past its date as overdue", () => {
    const now = new Date(2026, 11, 6, 12).getTime();

    expect(
      milestoneOverdue({ targetDate: "2026-12-01", total: 3, done: 1 }, now),
    ).toBe(true);
    expect(
      milestoneOverdue({ targetDate: "2026-12-01", total: 3, done: 3 }, now),
    ).toBe(false);
    expect(
      milestoneOverdue({ targetDate: "2026-12-06", total: 3, done: 1 }, now),
    ).toBe(false);
    expect(milestoneOverdue({ targetDate: null, total: 3, done: 1 }, now)).toBe(
      false,
    );
  });
});

describe("grouped focus", () => {
  const groups = [
    [
      { slips: 2, trailing: 0 },
      { slips: 1, trailing: 0 },
    ],
    [
      { slips: 0, trailing: 0 },
      { slips: 3, trailing: 0 },
    ],
    [
      { slips: 1, trailing: 1 },
      { slips: 0, trailing: 0 },
    ],
  ];

  it("moves within a lane and keeps left and right inside the group", () => {
    expect(
      moveGroupedFocus(groups, { group: 0, lane: 0, index: 0 }, "down"),
    ).toEqual({ group: 0, lane: 0, index: 1 });
    expect(
      moveGroupedFocus(groups, { group: 0, lane: 0, index: 1 }, "right"),
    ).toMatchObject({ group: 0, lane: 1 });
  });

  it("leaves a lane's end for the same stage in the next group that has entries", () => {
    expect(
      moveGroupedFocus(groups, { group: 0, lane: 0, index: 1 }, "down"),
    ).toEqual({ group: 2, lane: 0, index: 0 });
    expect(
      moveGroupedFocus(groups, { group: 1, lane: 1, index: 0 }, "up"),
    ).toEqual({ group: 0, lane: 1, index: 0 });
    expect(
      moveGroupedFocus(groups, { group: 2, lane: 0, index: 0 }, "up"),
    ).toEqual({ group: 0, lane: 0, index: 1 });
  });

  it("stays put at the first and last group", () => {
    const top = { group: 0, lane: 1, index: 0 };
    const bottom = { group: 2, lane: 0, index: 1 };

    expect(moveGroupedFocus(groups, top, "up")).toEqual(top);
    expect(moveGroupedFocus(groups, bottom, "down")).toEqual(bottom);
  });
});

describe("move rules", () => {
  it("maps target lanes to statuses and never writes Live", () => {
    const entry = makeWorkItem("ATL-1", "Move me", "in_progress");

    expect(moveDecision(entry, "backlog")).toEqual({
      kind: "move",
      status: "backlog",
    });
    expect(moveDecision(entry, "todo")).toEqual({
      kind: "move",
      status: "todo",
    });
    expect(moveDecision(entry, "in_review")).toEqual({
      kind: "move",
      status: "in_review",
    });
    expect(moveDecision(entry, "merged")).toEqual({ kind: "rejected" });
    expect(moveDecision(entry, "done")).toEqual({
      kind: "move",
      status: "done",
    });
    expect(moveDecision(entry, "live")).toEqual({ kind: "rejected" });
  });

  it("issues nothing for the item's own lane or its current status", () => {
    const entry = makeWorkItem("ATL-2", "Stay", "in_progress");

    expect(moveDecision(entry, "in_progress")).toEqual({ kind: "noop" });

    const live = makeWorkItem("ATL-3", "Released", "live");
    expect(live.status).toBe("done");
    expect(moveDecision(live, "done")).toEqual({ kind: "noop" });
  });

  it("marks a moved item as set by hand", () => {
    const moved = movedItem(
      makeWorkItem("ATL-4", "Moved", "in_progress"),
      "in_review",
      "in_review",
    );

    expect(moved).toMatchObject({
      stage: "in_review",
      status: "in_review",
      statusSource: "manual",
    });
  });
});

describe("search and filters", () => {
  const entry = item("ATL-311", {
    title: "Rail navigation",
    pullRequest: pr({ number: 2210 }),
  });

  it("matches key, title, owner and pull-request number, case-insensitively", () => {
    expect(matchesSearch(entry, "")).toBe(true);
    expect(matchesSearch(entry, "atl-311")).toBe(true);
    expect(matchesSearch(entry, "RAIL")).toBe(true);
    expect(matchesSearch(entry, entry.owner?.displayName ?? "-")).toBe(true);
    expect(matchesSearch(entry, "#2210")).toBe(true);
    expect(matchesSearch(entry, "2210")).toBe(true);
    expect(matchesSearch(entry, "pricing")).toBe(false);
  });

  it("ANDs groups, ORs values inside a group and supports No owner", () => {
    const owned = item("ATL-1", { priority: "high" });
    const unowned = item("ATL-2", { owner: null, needsReview: review });
    const ownerId = owned.owner?.userId ?? "";

    expect(matchesFilters(owned, EMPTY_FILTERS)).toBe(true);
    expect(matchesFilters(owned, { ...EMPTY_FILTERS, owners: [ownerId] })).toBe(
      true,
    );
    expect(
      matchesFilters(unowned, { ...EMPTY_FILTERS, owners: [NO_OWNER] }),
    ).toBe(true);
    expect(
      matchesFilters(owned, { ...EMPTY_FILTERS, owners: [NO_OWNER] }),
    ).toBe(false);
    expect(
      matchesFilters(owned, {
        ...EMPTY_FILTERS,
        owners: [ownerId],
        priorities: ["urgent"],
      }),
    ).toBe(false);
    expect(
      matchesFilters(unowned, {
        ...EMPTY_FILTERS,
        signals: ["failing_checks", "needs_me"],
      }),
    ).toBe(true);
    expect(
      matchesFilters(owned, { ...EMPTY_FILTERS, signals: ["chat_running"] }),
    ).toBe(false);
    expect(
      activeFilterCount({
        owners: [ownerId, NO_OWNER],
        priorities: ["low"],
        signals: [],
        milestones: [NO_MILESTONE],
      }),
    ).toBe(4);
    expect(
      matchesFilters(unowned, { ...EMPTY_FILTERS, milestones: [NO_MILESTONE] }),
    ).toBe(unowned.milestone === null);
  });

  it("puts what waits on a person first, then recent work or the ledger's order", () => {
    const entries = [
      item("ATL-1", { stageAt: minutesAgo(10) }),
      item("ATL-2", { stageAt: minutesAgo(1) }),
      item("ATL-3", { pullRequest: pr({ access: "not_approved" }) }),
      item("ATL-4", {
        pullRequest: pr({
          checks: { state: "failing", failed: 1, total: 9 },
        }),
      }),
      item("ATL-5", { stageAt: minutesAgo(90), needsReview: review }),
    ];

    const order = (sort: "recent" | "priority") =>
      sortWorkItems(entries, sort).map((entry) => entry.key);

    expect(order("recent")).toEqual([
      "ATL-5",
      "ATL-4",
      "ATL-3",
      "ATL-2",
      "ATL-1",
    ]);
    expect(order("priority")).toEqual([
      "ATL-5",
      "ATL-4",
      "ATL-3",
      "ATL-1",
      "ATL-2",
    ]);
  });
});

describe("slip text", () => {
  it("reads key, title, stage, state, then the attention line", () => {
    const entry = item("ATL-311", {
      title: "Rail navigation",
      needsReview: review,
    });

    expect(slipAccessibleName(entry, STORY_NOW)).toBe(
      "ATL-311, Rail navigation, In review, Needs your review, Review requested 40 minutes ago",
    );
  });

  it("leaves a state out when it only repeats the stage, and speaks urgency", () => {
    expect(
      slipAccessibleName(makeWorkItem("ATL-1", "Shipped", "live"), STORY_NOW),
    ).toBe("ATL-1, Shipped, Deployed");
    expect(
      slipAccessibleName(
        item("ATL-2", {
          title: "Focus rings",
          priority: "urgent",
          pullRequest: pr({
            checks: { state: "failing", failed: 1, total: 9 },
          }),
        }),
        STORY_NOW,
      ),
    ).toBe(
      "ATL-2, Focus rings, In review, Checks failed, 1 of 9 checks failed, Urgent",
    );
    expect(
      slipAccessibleName(
        item("ATL-3", {
          title: "Focus rings",
          pullRequest: pr({
            checks: { state: "failing", failed: null, total: null },
          }),
        }),
        STORY_NOW,
      ),
    ).toBe("ATL-3, Focus rings, In review, Checks failed");
  });

  it.each([
    [1, 1, "1 check failed"],
    [9, 9, "9 checks failed"],
    [2, 9, "2 of 9 checks failed"],
  ])("counts %i failed of %i checks", (failed, total, text) => {
    const pullRequest = pr({ checks: { state: "failing", failed, total } });

    expect(slipFact(item("ATL-1", { pullRequest }), STORY_NOW)?.text).toBe(
      text,
    );
  });

  it("keeps evidence text, drops what the attention line already says and marks hand-set status", () => {
    const failing = item("ATL-1", {
      statusSource: "manual",
      pullRequest: pr({
        number: 7,
        checks: { state: "failing", failed: 1, total: 9 },
      }),
    });

    expect(slipFact(failing, STORY_NOW)).toEqual({
      attention: "failing",
      icon: null,
      text: "1 of 9 checks failed",
    });
    expect(slipEvidence(failing, STORY_NOW, "failing")).toEqual([
      "PR #7",
      "set by hand",
    ]);
    expect(slipEvidence(failing, STORY_NOW, null)).toEqual([
      "PR #7",
      "1 check failed",
      "set by hand",
    ]);

    const parked = makeWorkItem("ATL-2", "Parked", "backlog", {
      statusSource: "manual",
    });

    expect(slipEvidence(parked, STORY_NOW, null)).not.toContain("set by hand");
  });

  it("flags a repository that is not connected", () => {
    expect(
      slipFact(
        item("ATL-3", { pullRequest: pr({ access: "not_approved" }) }),
        STORY_NOW,
      )?.attention,
    ).toBe("repository");
  });

  it("prints an exception nobody has to act on, and nothing for the usual state", () => {
    const merged = makeWorkItem("ATL-4", "Merged", "merged");

    const released = (state: WorkItem["deploy"]["state"]) =>
      slipFact({ ...merged, deploy: { ...merged.deploy, state } }, STORY_NOW);

    expect(released("no_source")).toEqual({
      attention: null,
      icon: "CloudOff",
      text: "No deploy signal",
    });
    expect(released("unavailable")?.text).toBe("Deploy status unavailable");
    expect(released("not_released")).toBeNull();
    expect(
      slipFact(item("ATL-5", { pullRequest: pr({}) }), STORY_NOW),
    ).toBeNull();
  });

  it("spells ages out for screen readers", () => {
    expect(spokenAge(minutesAgo(0), STORY_NOW)).toBe("just now");
    expect(spokenAge(minutesAgo(1), STORY_NOW)).toBe("1 minute ago");
    expect(spokenAge(minutesAgo(120), STORY_NOW)).toBe("2 hours ago");
    expect(spokenAge(minutesAgo(60 * 24), STORY_NOW)).toBe("1 day ago");
    expect(spokenAge("not a date", STORY_NOW)).toBe("");
  });

  it("prints short ages on the slip", () => {
    expect(shortAge(minutesAgo(0), STORY_NOW)).toBe("just now");
    expect(shortAge(minutesAgo(40), STORY_NOW)).toBe("40m");
    expect(shortAge(minutesAgo(4 * 60), STORY_NOW)).toBe("4h");
    expect(shortAge(minutesAgo(60 * 24), STORY_NOW)).toBe("1d");
    expect(shortAge("not a date", STORY_NOW)).toBe("");
  });

  it("says how long a review has waited", () => {
    expect(
      slipFact(item("ATL-311", { needsReview: review }), STORY_NOW),
    ).toEqual({
      attention: "review",
      icon: "Eye",
      text: "Review requested 40 minutes ago",
    });
  });
});

describe("slip evidence as running text", () => {
  const hourAgo = minutesAgo(60);

  const evidence = (entry: WorkItem) => slipEvidence(entry, STORY_NOW, null);

  it("prefers a running chat over unknown chat, draft and branch evidence", () => {
    const running = makeWorkItem("ATL-1", "Running", "in_progress", {
      chats: { count: 2, running: true, unknown: true },
      pullRequest: pr({ state: "draft" }),
      branch: { name: "feature/work", seenAt: hourAgo },
    });

    expect(evidence(running)).toEqual(["chat running"]);
    expect(
      evidence({
        ...running,
        chats: { count: 1, running: false, unknown: true },
      }),
    ).toEqual(["chat status unknown"]);
  });

  it("shows a draft PR, then the branch with a short age", () => {
    const draft = makeWorkItem("ATL-1", "Draft", "in_progress", {
      chats: quiet,
      pullRequest: pr({ state: "draft" }),
      branch: { name: "feature/work", seenAt: hourAgo },
    });

    expect(evidence(draft)).toEqual(["Draft PR #12"]);
    expect(evidence({ ...draft, pullRequest: null })).toEqual([
      "feature/work · 1h",
    ]);
    expect(evidence({ ...draft, pullRequest: null, branch: null })).toEqual([]);
  });

  it.each([
    [{ state: "passing", failed: 0, total: 2 }, "checks passing"],
    [{ state: "failing", failed: 1, total: 2 }, "1 check failed"],
    [{ state: "failing", failed: 2, total: 2 }, "2 checks failed"],
    [{ state: "failing", failed: null, total: null }, "checks failed"],
    [{ state: "pending", failed: 0, total: 2 }, "checks running"],
  ] satisfies Array<[NonNullable<WorkItem["pullRequest"]>["checks"], string]>)(
    "reads PR checks as a lower-case fragment",
    (checks, text) => {
      expect(evidence(item("ATL-1", { pullRequest: pr({ checks }) }))).toEqual([
        "PR #12",
        text,
      ]);
    },
  );

  it("never prints the bare word checks", () => {
    for (const state of [
      "passing",
      "failing",
      "pending",
      "none",
      "unknown",
    ] as const)
      expect(
        evidence(
          item("ATL-1", {
            pullRequest: pr({ checks: { state, failed: null, total: null } }),
          }),
        ),
      ).not.toContain("checks");
  });

  it("replaces stale checks with the fetch error", () => {
    expect(
      evidence(item("ATL-1", { pullRequest: pr({ fetchError: "boom" }) })),
    ).toEqual(["PR #12", "PR status unavailable"]);
  });

  it.each([
    "backlog",
    "todo",
    "in_progress",
    "in_review",
    "merged",
    "live",
  ] as const)("shows only connected-repository evidence for %s", (stage) => {
    expect(
      evidence(
        makeWorkItem("ATL-1", "Unconnected", stage, {
          pullRequest: pr({ access: "not_approved" }),
        }),
      ),
    ).toEqual(["PR #12", "repository not connected"]);
  });

  it.each([
    ["no_source", "no deploy signal"],
    ["not_released", "deployment unknown"],
    ["unavailable", "deploy status unavailable"],
  ] as const)("leads Merged with the %s release state", (state, text) => {
    const merged = makeWorkItem("ATL-1", "Merged", "merged", {
      pullRequest: pr({ state: "merged", mergedAt: minutesAgo(4 * 60) }),
      deploy: {
        state,
        environment: null,
        label: null,
        url: null,
        liveAt: null,
      },
    });

    expect(evidence(merged)).toEqual([text, "main · 4h"]);
  });

  it("shows Done without asserting a merge or release", () => {
    const done = makeWorkItem("ATL-1", "Done", "done", { pullRequest: null });

    expect(evidence(done)).toEqual(["marked done"]);
    expect(
      evidence({
        ...done,
        deploy: { ...done.deploy, state: "not_applicable" },
      }),
    ).toEqual(["marked done"]);
  });

  it("names the release label and its short age in Live", () => {
    const live = makeWorkItem("ATL-1", "Live", "live", {
      deploy: {
        state: "live",
        environment: "production",
        label: "beta.example.test",
        url: null,
        liveAt: hourAgo,
      },
    });

    expect(evidence(live)).toEqual(["beta.example.test · 1h"]);
    expect(
      evidence({ ...live, deploy: { ...live.deploy, label: null } }),
    ).toEqual(["production · 1h"]);
  });

  it.each(["backlog", "todo"] as const)("shows a linked PR in %s", (stage) => {
    const earlier = makeWorkItem("ATL-1", "Earlier", stage, {
      pullRequest: pr(),
    });

    expect(evidence(earlier)).toEqual(["PR #12"]);
    expect(evidence({ ...earlier, pullRequest: null })).toEqual([]);
  });

  it("starts every fragment lower-case unless a proper token leads", () => {
    for (const entry of WORK_ITEMS) {
      const proper = [
        "PR #",
        "Draft PR #",
        entry.branch?.name,
        entry.pullRequest?.baseRef,
        entry.deploy.label,
        entry.deploy.environment,
      ].filter((token): token is string => Boolean(token));

      for (const text of slipEvidence(entry, STORY_NOW, null))
        if (!proper.some((token) => text.startsWith(token)))
          expect(text.charAt(0)).toBe(text.charAt(0).toLowerCase());
    }
  });
});

describe("roving focus", () => {
  const lanes = [
    { slips: 3, trailing: 0 },
    { slips: 0, trailing: 0 },
    { slips: 1, trailing: 1 },
    { slips: 5, trailing: 0 },
  ];

  it("starts on the first slip of the first non-empty lane", () => {
    expect(firstFocus(lanes)).toEqual({ lane: 0, index: 0 });
    expect(
      firstFocus([
        { slips: 0, trailing: 0 },
        { slips: 2, trailing: 0 },
      ]),
    ).toEqual({ lane: 1, index: 0 });
    expect(firstFocus([{ slips: 0, trailing: 1 }])).toEqual({
      lane: 0,
      index: 0,
    });
    expect(firstFocus([])).toBeNull();
  });

  it("moves within a lane and reaches trailing controls", () => {
    expect(moveFocus(lanes, { lane: 0, index: 0 }, "up")).toEqual({
      lane: 0,
      index: 0,
    });
    expect(moveFocus(lanes, { lane: 0, index: 2 }, "down")).toEqual({
      lane: 0,
      index: 2,
    });
    expect(moveFocus(lanes, { lane: 2, index: 0 }, "down")).toEqual({
      lane: 2,
      index: 1,
    });
    expect(moveFocus(lanes, { lane: 3, index: 2 }, "home")).toEqual({
      lane: 3,
      index: 0,
    });
    expect(moveFocus(lanes, { lane: 3, index: 0 }, "end")).toEqual({
      lane: 3,
      index: 4,
    });
  });

  it("skips empty lanes sideways and clamps to the last slip", () => {
    expect(moveFocus(lanes, { lane: 0, index: 2 }, "right")).toEqual({
      lane: 2,
      index: 0,
    });
    expect(moveFocus(lanes, { lane: 2, index: 0 }, "left")).toEqual({
      lane: 0,
      index: 0,
    });
    expect(moveFocus(lanes, { lane: 3, index: 4 }, "left")).toEqual({
      lane: 2,
      index: 0,
    });
    expect(moveFocus(lanes, { lane: 3, index: 1 }, "right")).toEqual({
      lane: 3,
      index: 1,
    });
  });

  it("moves through a wrapping grid by rows and columns", () => {
    const lane = { slips: 7, trailing: 0 };

    expect(moveGridFocus(lane, 1, "down", 3)).toBe(4);
    expect(moveGridFocus(lane, 4, "up", 3)).toBe(1);
    expect(moveGridFocus(lane, 0, "up", 3)).toBe(0);
    expect(moveGridFocus(lane, 0, "left", 3)).toBe(0);
    expect(moveGridFocus(lane, 6, "right", 3)).toBe(6);
    expect(moveGridFocus(lane, 3, "end", 3)).toBe(6);
    expect(moveGridFocus(lane, 5, "home", 3)).toBe(0);
  });

  it("clamps ArrowDown above a partial last row to the last slip", () => {
    const lane = { slips: 7, trailing: 1 };

    expect(moveGridFocus(lane, 5, "down", 3)).toBe(6);
    expect(moveGridFocus(lane, 4, "down", 3)).toBe(6);
    expect(moveGridFocus({ slips: 7, trailing: 0 }, 5, "down", 3)).toBe(6);
  });

  it("reaches Show 40 more only from the last row", () => {
    const lane = { slips: 7, trailing: 1 };

    expect(moveGridFocus(lane, 6, "down", 3)).toBe(7);
    expect(moveGridFocus({ slips: 6, trailing: 1 }, 4, "down", 3)).toBe(6);
    expect(moveGridFocus({ slips: 6, trailing: 0 }, 4, "down", 3)).toBe(4);
  });

  it("moves from Show 40 more back into the slips", () => {
    const lane = { slips: 7, trailing: 2 };

    expect(moveGridFocus(lane, 7, "home", 3)).toBe(0);
    expect(moveGridFocus(lane, 7, "end", 3)).toBe(6);
    expect(moveGridFocus(lane, 7, "up", 3)).toBe(6);
    expect(moveGridFocus(lane, 7, "down", 3)).toBe(8);
    expect(moveGridFocus(lane, 8, "up", 3)).toBe(7);
    expect(moveGridFocus(lane, 7, "left", 3)).toBe(7);
    expect(moveGridFocus({ slips: 0, trailing: 1 }, 0, "end", 3)).toBe(0);
  });

  it("falls back to the next slip, then the previous one", () => {
    const ids = ["a", "b", "c"];

    expect(neighbourAfterRemoval(ids, "b", new Set(["a", "c"]))).toBe("c");
    expect(neighbourAfterRemoval(ids, "c", new Set(["a", "b"]))).toBe("b");
    expect(neighbourAfterRemoval(ids, "a", new Set())).toBeNull();
    expect(neighbourAfterRemoval(ids, "z", new Set(ids))).toBeNull();
  });

  it("opens the narrow board on the open item's lane, then the focused one", () => {
    const lanes = groupLanes(ACTIVE_STAGES, WORK_ITEMS);
    const live = WORK_ITEMS.find((entry) => entry.stage === "live");
    const merged = WORK_ITEMS.find((entry) => entry.stage === "merged");

    expect(
      initialNarrowStage(lanes, live?.key ?? null, merged?.id ?? null),
    ).toBe("live");
    expect(initialNarrowStage(lanes, null, merged?.id ?? null)).toBe("merged");
    expect(initialNarrowStage(lanes, null, null)).toBe("in_progress");
    expect(
      initialNarrowStage(groupLanes(["merged", "live"], []), null, null),
    ).toBe("merged");
  });
});

describe("pane modes", () => {
  it("docks the inspector at 1040 px and keeps every lane down to 640 px", () => {
    expect(paneMode(1280)).toBe("wide");
    expect(paneMode(1040)).toBe("wide");
    expect(paneMode(1039)).toBe("medium");
    expect(paneMode(640)).toBe("medium");
    expect(paneMode(639)).toBe("narrow");
    expect(paneMode(0)).toBe("wide");
  });
});
