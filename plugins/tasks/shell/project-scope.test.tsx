// @vitest-environment jsdom
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import {
  makeTask,
  rpcInput,
  withTasksTooltipProvider,
} from "../test-fixtures.js";
import type { Project } from "../shared/contract.js";
import { projectsInAppScope, tasksInAppScope } from "./project-scope.js";

const app = await loadPluginApp(() => import("../app"));

const projects: Project[] = [
  {
    id: "01HZZZZZZZZZZZZZZZZZZZZZP1",
    name: "Linked release",
    prefix: "REL",
    nextTaskNumber: 3,
    color: "blue",
    folderId: null,
    linkedAppProjectId: "proj_app",
    createdAt: "2026-07-15T00:00:00.000Z",
  },
  {
    id: "01HZZZZZZZZZZZZZZZZZZZZZP2",
    name: "Other release",
    prefix: "OTH",
    nextTaskNumber: 3,
    color: "red",
    folderId: null,
    linkedAppProjectId: "proj_other",
    createdAt: "2026-07-15T00:00:00.000Z",
  },
  {
    id: "01HZZZZZZZZZZZZZZZZZZZZZP3",
    name: "Unlinked",
    prefix: "UNL",
    nextTaskNumber: 1,
    color: "green",
    folderId: null,
    linkedAppProjectId: null,
    createdAt: "2026-07-15T00:00:00.000Z",
  },
];

const tasks = [
  makeTask({ title: "Scoped release task", projectId: projects[0]!.id }),
  makeTask({
    id: "01HZZZZZZZZZZZZZZZZZZZZZT2",
    title: "Other project task",
    projectId: projects[1]!.id,
  }),
];

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("Work project scope", () => {
  it("maps only Tasks projects linked to the selected Omnyo project", () => {
    expect(
      projectsInAppScope(projects, "proj_app").map((project) => project.id),
    ).toEqual([projects[0]!.id]);
    expect(
      tasksInAppScope(tasks, projects, "proj_app").map((task) => task.title),
    ).toEqual(["Scoped release task"]);
    expect(tasksInAppScope(tasks, projects, "proj_missing")).toEqual([]);
    expect(tasksInAppScope(tasks, projects, null)).toEqual(tasks);
  });
  it("filters the actual All tasks view to linked Tasks projects", async () => {
    const slot = renderSlot(
      { ...app.navPanels[0]!, ...withTasksTooltipProvider(app.navPanels[0]!) },
      { subPath: "all" },
      {
        projectScope: { projectId: "proj_app" },
        rpc: {
          listProjects: () => ({ projects }),
          listLabels: () => ({ labels: [] }),
          listTasks: (raw: unknown) => ({
            tasks: rpcInput(raw).activeOnly ? [] : tasks,
            nextCursor: null,
          }),
          listTaskThreads: () => ({ threads: [] }),
        },
      },
    );

    await slot.findByText("Scoped release task");
    expect(slot.queryByText("Other project task")).toBeNull();
  });
});

it("keeps a remembered task outside the linked project out of scoped Work", async () => {
  const slot = renderSlot(
    { ...app.navPanels[0]!, ...withTasksTooltipProvider(app.navPanels[0]!) },
    { subPath: "task/OTH-1" },
    {
      projectScope: { projectId: "proj_app" },
      rpc: {
        listProjects: () => ({ projects }),
        getTaskByKey: () => ({ task: tasks[1] }),
        listTasks: () => ({ tasks, nextCursor: null }),
        listLabels: () => ({ labels: [] }),
      },
    },
  );

  await slot.findByText("This task belongs to another project");
  expect(slot.queryByText("Other project task")).toBeNull();
});
