import { describe, expect, it } from "vitest";
import type { WorkItem } from "../shared/work-contract";
import {
  filterWorkItemsByAppProject,
  selectWorkNeedsYou,
  workBadgeValue,
  workNeedsYouKey,
} from "./selectors";

function item(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    id: "task_1",
    key: "OMN-311",
    title: "Ship the Work ledger",
    projectId: "project_1",
    appProjectId: "proj_app_1",
    projectName: "Omnyo",
    projectPrefix: "OMN",
    projectColor: "blue",
    milestone: null,
    priority: "high",
    status: "in_review",
    statusSource: "derived",
    stage: "in_review",
    stageAt: null,
    updatedAt: "2026-12-05T12:00:00.000Z",
    owner: null,
    creatorUserId: "local-owner",
    delegate: null,
    chats: { count: 0, running: false, unknown: false },
    branch: null,
    pullRequest: null,
    pullRequestCount: 1,
    deploy: {
      state: "no_source",
      environment: null,
      label: null,
      url: null,
      liveAt: null,
    },
    needsReview: {
      repo: "example/work",
      number: 418,
      url: "https://github.com/example/work/pull/418",
      requestedAt: null,
    },
    ...overrides,
  };
}

describe("Work seam selectors", () => {
  it("formats review keys with GitHub identity and the exact user ID", () => {
    expect(workNeedsYouKey("Example/Work", 418, "usr_priya")).toBe(
      "review:github:example/work#418:usr_priya",
    );
    expect(workNeedsYouKey("example/work", 418, "usr_sam")).not.toBe(
      workNeedsYouKey("example/work", 418, "usr_priya"),
    );
  });

  it("creates the deferred review entry and deep links without registering a source", () => {
    expect(selectWorkNeedsYou([item()], "usr_priya")).toEqual([
      {
        id: "review:github:example/work#418:usr_priya",
        space: "work",
        kind: "review",
        title: "Review PR #418",
        detail: "OMN-311 · Ship the Work ledger",
        href: "/plugins/tasks/tasks/work/needs_review?item=OMN-311",
        actions: [
          {
            label: "Review PR",
            href: "https://github.com/example/work/pull/418",
          },
        ],
      },
    ]);
  });

  it("deduplicates PRs linked to several items case-insensitively for each user", () => {
    const first = item();

    const duplicate = item({
      id: "task_2",
      key: "OMN-312",
      title: "Second linked item",
      needsReview: {
        repo: "EXAMPLE/WORK",
        number: 418,
        url: "https://github.com/example/work/pull/418",
        requestedAt: null,
      },
    });

    const items = [first, duplicate];
    const priya = selectWorkNeedsYou(items, "usr_priya");
    const sam = selectWorkNeedsYou(items, "usr_sam");
    expect(priya).toHaveLength(1);
    expect(sam).toHaveLength(1);
    expect(priya[0]?.detail).toBe("OMN-311 · Ship the Work ledger");
    expect(priya[0]?.id).not.toBe(sam[0]?.id);
    expect(workBadgeValue(items)).toEqual({ count: 1, tone: "attention" });
    expect(items).toEqual([first, duplicate]);
  });

  it("keeps same-number PRs in different repositories separate", () => {
    const anotherRepo = item({
      needsReview: {
        repo: "example/other",
        number: 418,
        url: "https://github.com/example/other/pull/418",
        requestedAt: null,
      },
    });

    expect(selectWorkNeedsYou([item(), anotherRepo], "usr_priya")).toHaveLength(
      2,
    );
    expect(workBadgeValue([item(), anotherRepo])).toEqual({
      count: 2,
      tone: "attention",
    });
  });

  it("omits items without a review request and clears an empty badge", () => {
    const noReview = item({ needsReview: null });
    expect(selectWorkNeedsYou([], "usr_priya")).toEqual([]);
    expect(selectWorkNeedsYou([noReview], "usr_priya")).toEqual([]);
    expect(workBadgeValue([])).toBeNull();
    expect(workBadgeValue([noReview])).toBeNull();
    expect(workBadgeValue([noReview, item()])).toEqual({
      count: 1,
      tone: "attention",
    });
  });

  it("filters exact linked Omnyo project scopes and retains all items for global scope", () => {
    const first = item();
    const second = item({ id: "task_2", appProjectId: "proj_app_2" });
    const unlinked = item({ id: "task_3", appProjectId: null });
    const items = [first, second, unlinked];
    expect(filterWorkItemsByAppProject(items, "proj_app_1")).toEqual([first]);
    expect(filterWorkItemsByAppProject(items, "proj_app_2")).toEqual([second]);
    expect(filterWorkItemsByAppProject(items, "proj_missing")).toEqual([]);
    expect(filterWorkItemsByAppProject(items, null)).toEqual(items);
    expect(items).toEqual([first, second, unlinked]);
  });
});
