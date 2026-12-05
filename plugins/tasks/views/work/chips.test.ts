import { describe, expect, it } from "vitest";
import type { WorkItem } from "../../shared/work-contract";
import { workCardChips } from "./chips";
import { deployCheckResultLabel } from "./copy";
import { makeWorkItem, STORY_NOW } from "./story-fixtures";

const at = new Date(STORY_NOW - 60 * 60_000).toISOString();

function pr(
  overrides: Partial<NonNullable<WorkItem["pullRequest"]>> = {},
): NonNullable<WorkItem["pullRequest"]> {
  return {
    repo: "o/r",
    number: 12,
    url: "https://github.com/o/r/pull/12",
    state: "open",
    checks: { state: "passing", failed: 0, total: 2 },
    baseRef: "main",
    mergedAt: null,
    fetchError: null,
    access: "approved",
    ...overrides,
  };
}

const quiet = { count: 1, running: false, unknown: false };

describe("Work card chips", () => {
  it("prioritizes a running chat over unknown chat, draft and branch evidence", () => {
    const item = makeWorkItem("OMN-1", "Running", "in_progress", {
      chats: { count: 2, running: true, unknown: true },
      pullRequest: pr({ state: "draft" }),
      branch: { name: "feature/work", seenAt: at },
    });

    expect(workCardChips(item, STORY_NOW)).toEqual([
      {
        label: "chat running",
        tone: "success",
        glyph: "progress",
        pulse: true,
      },
    ]);
  });
  it("shows unknown chat status before a draft PR or branch", () => {
    const item = makeWorkItem("OMN-1", "Unknown", "in_progress", {
      chats: { count: 1, running: false, unknown: true },
      pullRequest: pr({ state: "draft" }),
    });

    expect(workCardChips(item, STORY_NOW)).toEqual([
      {
        label: "Chat status unknown",
        tone: "neutral",
        glyph: "alert",
        pulse: false,
      },
    ]);
  });
  it("shows draft PR, then branch age when no chat status takes precedence", () => {
    const item = makeWorkItem("OMN-1", "Draft", "in_progress", {
      chats: quiet,
      pullRequest: pr({ state: "draft" }),
      branch: { name: "feature/work", seenAt: at },
    });

    expect(workCardChips(item, STORY_NOW).map((chip) => chip.label)).toEqual([
      "Draft PR #12",
    ]);
    expect(
      workCardChips({ ...item, pullRequest: null }, STORY_NOW).map(
        (chip) => chip.label,
      ),
    ).toEqual(["feature/work · 1h ago"]);
    expect(
      workCardChips({ ...item, pullRequest: null, branch: null }, STORY_NOW),
    ).toEqual([]);
  });
  it.each([
    [{ state: "passing", failed: 0, total: 2 }, "checks", "success"],
    [{ state: "failing", failed: 1, total: 2 }, "1 check failed", "error"],
    [{ state: "failing", failed: 2, total: 2 }, "2 checks failed", "error"],
    [{ state: "pending", failed: 0, total: 2 }, "Checks running", "neutral"],
  ] satisfies Array<
    [NonNullable<WorkItem["pullRequest"]>["checks"], string, string]
  >)("shows PR and checks state", (checks, label, tone) => {
    const item = makeWorkItem("OMN-1", "Review", "in_review", {
      pullRequest: pr({ checks }),
    });

    expect(workCardChips(item, STORY_NOW)).toMatchObject([
      { label: "PR #12" },
      { label, tone },
    ]);
  });
  it("does not invent a failed-check count when the stored count is unknown", () => {
    const item = makeWorkItem("OMN-1", "Review", "in_review", {
      pullRequest: pr({
        checks: { state: "failing", failed: null, total: null },
      }),
    });

    expect(workCardChips(item, STORY_NOW)[1]?.label).toBe("Checks failed");
  });
  it("replaces stale checks with a fixed fetch-error chip", () => {
    const item = makeWorkItem("OMN-1", "Review", "in_review", {
      pullRequest: pr({ fetchError: "PR status unavailable" }),
    });

    expect(workCardChips(item, STORY_NOW)).toMatchObject([
      { label: "PR #12" },
      { label: "PR status unavailable", tone: "attention" },
    ]);
  });
  it.each([
    "backlog",
    "todo",
    "in_progress",
    "in_review",
    "merged",
    "live",
  ] as const)("shows only connected-repository evidence for %s", (stage) => {
    const item = makeWorkItem("OMN-1", "Unconnected", stage, {
      pullRequest: pr({ access: "not_approved" }),
    });

    expect(workCardChips(item, STORY_NOW).map((chip) => chip.label)).toEqual([
      "PR #12",
      "Repository not connected",
    ]);
  });
  it.each([
    ["no_source", "No deploy signal", "neutral"],
    ["not_released", "Not released yet", "neutral"],
    ["unavailable", "Deploy status unavailable", "attention"],
  ] as const)(
    "shows merge age and %s deployment state",
    (state, label, tone) => {
      const item = makeWorkItem("OMN-1", "Merged", "merged", {
        pullRequest: pr({ state: "merged", mergedAt: at }),
        deploy: {
          state,
          environment: null,
          label: null,
          url: null,
          liveAt: null,
        },
      });

      expect(workCardChips(item, STORY_NOW)).toMatchObject([
        { label: "main · 1h ago" },
        { label, tone },
      ]);
    },
  );
  it("shows Marked done without a merged PR", () => {
    const item = makeWorkItem("OMN-1", "Done", "merged", { pullRequest: null });
    expect(workCardChips(item, STORY_NOW)[0]?.label).toBe("Marked done");
  });
  it("shows a successful live label and age", () => {
    const item = makeWorkItem("OMN-1", "Live", "live", {
      deploy: {
        state: "live",
        environment: "production",
        label: "nest.app",
        url: null,
        liveAt: at,
      },
    });

    expect(workCardChips(item, STORY_NOW)).toEqual([
      {
        label: "nest.app · 1h ago",
        tone: "success",
        glyph: "check",
        pulse: false,
      },
    ]);
  });
  it.each(["backlog", "todo"] as const)("shows a linked PR in %s", (stage) => {
    const item = makeWorkItem("OMN-1", "Earlier", stage, { pullRequest: pr() });
    expect(workCardChips(item, STORY_NOW).map((chip) => chip.label)).toEqual([
      "PR #12",
    ]);
    expect(workCardChips({ ...item, pullRequest: null }, STORY_NOW)).toEqual(
      [],
    );
  });
  it("never exceeds two chips", () => {
    for (const stage of [
      "backlog",
      "todo",
      "in_progress",
      "in_review",
      "merged",
      "live",
    ] as const) {
      expect(
        workCardChips(makeWorkItem("OMN-1", "Item", stage), STORY_NOW).length,
      ).toBeLessThanOrEqual(2);
    }
  });
  it("keeps a just-now deployment result grammatical", () => {
    expect(
      deployCheckResultLabel(
        {
          ok: true,
          environments: ["production"],
          latest: { state: "SUCCESS", createdAt: at },
        },
        "o/r",
        "production",
        "just now",
      ),
    ).toBe("Found deployments to production. The latest success just now.");
  });
});
