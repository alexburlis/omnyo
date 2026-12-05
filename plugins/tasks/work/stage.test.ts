import { describe, expect, it } from "vitest";
import {
  deriveEvidenceStage,
  statusForEvidenceStage,
  workStage,
  type StageEvidence,
} from "./stage";

const evidence = (overrides: Partial<StageEvidence> = {}): StageEvidence => ({
  pullRequests: [],
  runningChat: false,
  branch: false,
  ...overrides,
});

describe("Work stage", () => {
  it.each([
    {
      name: "all merged and live",
      input: evidence({
        pullRequests: [
          { state: "merged", live: true },
          { state: "merged", live: true },
        ],
      }),
      stage: "live",
    },
    {
      name: "one merged PR pending release",
      input: evidence({
        pullRequests: [
          { state: "merged", live: true },
          { state: "merged", live: false },
        ],
      }),
      stage: "merged",
    },
    {
      name: "merged PR without a deploy",
      input: evidence({ pullRequests: [{ state: "merged", live: false }] }),
      stage: "merged",
    },
    {
      name: "open beats draft and merged",
      input: evidence({
        pullRequests: [
          { state: "open", live: false },
          { state: "draft", live: false },
          { state: "merged", live: true },
        ],
      }),
      stage: "in_review",
    },
    {
      name: "draft beats merged",
      input: evidence({
        pullRequests: [
          { state: "draft", live: false },
          { state: "merged", live: true },
        ],
      }),
      stage: "in_progress",
    },
    {
      name: "running chat",
      input: evidence({ runningChat: true }),
      stage: "in_progress",
    },
    {
      name: "recorded branch",
      input: evidence({ branch: true }),
      stage: "in_progress",
    },
    { name: "empty evidence", input: evidence(), stage: null },
    {
      name: "closed and never fetched PRs",
      input: evidence({
        pullRequests: [
          { state: "closed", live: true },
          { state: null, live: true },
        ],
      }),
      stage: null,
    },
    {
      name: "closed PR does not stop live",
      input: evidence({
        pullRequests: [
          { state: "merged", live: true },
          { state: "closed", live: false },
        ],
      }),
      stage: "live",
    },
    {
      name: "unknown PR does not stop merged",
      input: evidence({
        pullRequests: [
          { state: "merged", live: false },
          { state: null, live: false },
        ],
      }),
      stage: "merged",
    },
  ])("derives $name", ({ input, stage }) => {
    expect(deriveEvidenceStage(input)).toBe(stage);
  });

  it.each(["backlog", "todo", "in_progress", "in_review"] as const)(
    "keeps manual %s ahead of PR evidence",
    (status) => {
      expect(
        workStage(
          { status, statusSource: "manual" },
          evidence({ pullRequests: [{ state: "merged", live: true }] }),
        ),
      ).toBe(status);
    },
  );
  it("shows manual done as live only with a real live signal", () => {
    expect(
      workStage({ status: "done", statusSource: "manual" }, evidence()),
    ).toBe("merged");
    expect(
      workStage(
        { status: "done", statusSource: "manual" },
        evidence({ pullRequests: [{ state: "merged", live: true }] }),
      ),
    ).toBe("live");
  });
  it.each(["manual", "derived"] as const)(
    "hides canceled %s items",
    (statusSource) => {
      expect(
        workStage(
          { status: "canceled", statusSource },
          evidence({ runningChat: true }),
        ),
      ).toBeNull();
    },
  );
  it("uses derived evidence and preserves stored status without evidence", () => {
    expect(
      workStage(
        { status: "todo", statusSource: "derived" },
        evidence({ pullRequests: [{ state: "open", live: false }] }),
      ),
    ).toBe("in_review");
    expect(
      workStage({ status: "in_review", statusSource: "derived" }, evidence()),
    ).toBe("in_review");
  });
  it.each([
    ["in_progress", "in_progress"],
    ["in_review", "in_review"],
    ["merged", "done"],
    ["live", "done"],
  ] as const)("maps evidence %s to stored %s", (stage, status) => {
    expect(statusForEvidenceStage(stage)).toBe(status);
  });
});
