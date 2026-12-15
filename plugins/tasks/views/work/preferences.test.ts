// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  useWorkViewPreference,
  WORK_VIEW_PREFERENCES_KEY,
  defaultWorkViewPreference,
  loadWorkViewPreference,
  resetWorkViewPreference,
  storeWorkViewPreference,
  toggleStage,
  workViewKey,
} from "./preferences";

beforeEach(() => {
  localStorage.clear();
});

describe("Work view keys", () => {
  it("gives each view, project and milestone its own key", () => {
    expect(workViewKey({ view: "all", projectId: null })).toBe("all");
    expect(workViewKey({ view: "backlog", projectId: null })).toBe("backlog");
    expect(workViewKey({ view: "all", projectId: "p1" })).toBe(
      "all/project:p1",
    );

    expect(
      workViewKey({ view: "all", projectId: "p1", milestoneId: "m1" }),
    ).toBe("all/milestone:m1");
  });
});

describe("Work view defaults", () => {
  it("shows the active stages on the main views", () => {
    expect(defaultWorkViewPreference("all").stages).toEqual([
      "in_progress",
      "in_review",
      "merged",
      "live",
    ]);

    expect(defaultWorkViewPreference("needs_review").stages).toEqual(
      defaultWorkViewPreference("all").stages,
    );
  });

  it("shows the earlier stages on Backlog and one stage on a stage view", () => {
    expect(defaultWorkViewPreference("backlog").stages).toEqual([
      "backlog",
      "todo",
    ]);
    expect(defaultWorkViewPreference("merged").stages).toEqual(["merged"]);
  });

  it("starts from the sort and density saved before per-view settings existed", () => {
    localStorage.setItem("tasks:work-sort", "recent");
    localStorage.setItem("tasks:work-density", "compact");

    expect(loadWorkViewPreference("all", "all")).toMatchObject({
      sort: "recent",
      density: "compact",
    });
  });
});

describe("stage switches", () => {
  it("adds a stage in board order, whatever order it was switched on", () => {
    const shown = toggleStage(defaultWorkViewPreference("all"), "backlog");

    expect(shown.stages).toEqual([
      "backlog",
      "in_progress",
      "in_review",
      "merged",
      "live",
    ]);
  });

  it("hides a stage", () => {
    expect(
      toggleStage(defaultWorkViewPreference("all"), "live").stages,
    ).toEqual(["in_progress", "in_review", "merged"]);
  });

  it("keeps the last visible stage, so the board is never empty of lanes", () => {
    const one = defaultWorkViewPreference("merged");

    expect(toggleStage(one, "merged")).toBe(one);
  });
});

describe("saved Work view settings", () => {
  it("keeps settings per view", () => {
    const all = toggleStage(defaultWorkViewPreference("all"), "todo");

    storeWorkViewPreference("all", { ...all, grouping: "milestone" });

    expect(loadWorkViewPreference("all", "all")).toMatchObject({
      stages: ["todo", "in_progress", "in_review", "merged", "live"],
      grouping: "milestone",
    });

    expect(loadWorkViewPreference("backlog", "backlog")).toEqual(
      defaultWorkViewPreference("backlog"),
    );
  });

  it("returns the defaults after a reset", () => {
    storeWorkViewPreference("all", {
      ...defaultWorkViewPreference("all"),
      windowDays: 30,
    });
    resetWorkViewPreference("all");

    expect(loadWorkViewPreference("all", "all")).toEqual(
      defaultWorkViewPreference("all"),
    );
  });

  it("drops values it does not know and keeps the rest", () => {
    localStorage.setItem(
      WORK_VIEW_PREFERENCES_KEY,
      JSON.stringify({
        version: 1,
        views: {
          all: {
            stages: ["live", "nope", "todo", "live"],
            grouping: "sideways",
            sort: "recent",
            density: "huge",
            windowDays: 12,
          },
        },
      }),
    );

    expect(loadWorkViewPreference("all", "all")).toEqual({
      stages: ["todo", "live"],
      grouping: "none",
      sort: "recent",
      density: "comfortable",
      windowDays: 7,
    });
  });

  it("falls back to the default stages when none of the saved stages is valid", () => {
    localStorage.setItem(
      WORK_VIEW_PREFERENCES_KEY,
      JSON.stringify({ version: 1, views: { all: { stages: [] } } }),
    );

    expect(loadWorkViewPreference("all", "all").stages).toEqual(
      defaultWorkViewPreference("all").stages,
    );
  });

  it("ignores unreadable storage", () => {
    localStorage.setItem(WORK_VIEW_PREFERENCES_KEY, "{not json");

    expect(loadWorkViewPreference("all", "all")).toEqual(
      defaultWorkViewPreference("all"),
    );
  });

  it("leaves a document written by a newer version untouched", () => {
    const newer = JSON.stringify({ version: 2, views: { all: { x: 1 } } });

    localStorage.setItem(WORK_VIEW_PREFERENCES_KEY, newer);
    storeWorkViewPreference("all", defaultWorkViewPreference("all"));

    expect(localStorage.getItem(WORK_VIEW_PREFERENCES_KEY)).toBe(newer);
  });
});

describe("All items defaults", () => {
  it("shows every stage with no Merged and Live window", () => {
    expect(defaultWorkViewPreference("everything")).toMatchObject({
      stages: [
        "backlog",
        "todo",
        "in_progress",
        "in_review",
        "done",
        "merged",
        "live",
      ],
      windowDays: null,
    });
    expect(
      loadWorkViewPreference("everything/milestone:m1", "everything"),
    ).toMatchObject({ windowDays: null });
  });

  it("keeps a saved 7-day window on All items instead of its All time default", () => {
    storeWorkViewPreference("everything", {
      ...defaultWorkViewPreference("everything"),
      windowDays: 7,
    });

    expect(loadWorkViewPreference("everything", "everything").windowDays).toBe(
      7,
    );
  });
});

describe("useWorkViewPreference", () => {
  it("saves a change for its own view and reloads when the view changes", () => {
    const { result, rerender } = renderHook(
      (scope: { view: "all" | "backlog"; projectId: string | null }) =>
        useWorkViewPreference(scope),
      { initialProps: { view: "all", projectId: null } },
    );

    act(() =>
      result.current.change({
        ...result.current.preference,
        grouping: "project",
      }),
    );
    expect(result.current.preference.grouping).toBe("project");
    expect(loadWorkViewPreference("all", "all").grouping).toBe("project");

    rerender({ view: "backlog", projectId: null });
    expect(result.current.preference).toMatchObject({
      grouping: "none",
      stages: ["backlog", "todo"],
    });

    rerender({ view: "all", projectId: null });
    expect(result.current.preference.grouping).toBe("project");

    act(() => result.current.reset());
    expect(result.current.preference).toEqual(defaultWorkViewPreference("all"));
    expect(loadWorkViewPreference("all", "all").grouping).toBe("none");
  });
});
