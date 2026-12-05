// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import {
  loadPluginApp,
  renderSlot,
  type RenderedSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { afterEach, describe, expect, it } from "vitest";
import { tasksRpcContract } from "../../shared/contract";
import {
  workLedgerFiltersSchema,
  type WorkItem,
  type WorkSession,
} from "../../shared/work-contract";
import { makeTask, rpcInput } from "../../test-fixtures";
import {
  MEMBER_SESSION,
  PROJECTS_WITHOUT_DEPLOY_SOURCE,
  STORY_NOW,
  STORY_PROJECTS,
  WORK_DETAIL,
  WORK_COLUMNS,
  WORK_ITEMS,
  WORK_LEDGER,
  WORK_SESSION,
  WORK_SUMMARY,
  EARLIER_ITEMS,
} from "./story-fixtures";
import { WORK_DRAG_TYPE } from "./card";
import { TooltipProvider } from "@/components/ui/tooltip";

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (!Element.prototype.scrollIntoView)
  Element.prototype.scrollIntoView = () => {};

if (!window.matchMedia)
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  });

const app = await loadPluginApp(() => import("../../app"));

const panel = app.navPanels[0];

if (!panel) throw new Error("Missing Tasks nav panel");

const Main = panel.component;

const { TasksNavigationPanel } = await import("../../shell/navigation-panel");

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function RouteHarness({ subPath }: { subPath: string }) {
  return (
    <TooltipProvider>
      <div>
        <TasksNavigationPanel subPath={subPath} />
        <Main subPath={subPath} />
      </div>
    </TooltipProvider>
  );
}

function setup(
  options: {
    session?: WorkSession;
    subPath?: string;
    projectScope?: { projectId: string | null };
  } = {},
) {
  const session = options.session ?? WORK_SESSION;

  const state = {
    items: [...WORK_ITEMS, ...EARLIER_ITEMS],
    updates: [] as Array<Record<string, unknown>>,
    reads: 0,
  };

  const projects = STORY_PROJECTS.map((project) => ({
    id: project.projectId,
    name: project.name,
    prefix: project.prefix,
    color: project.color,
    nextTaskNumber: 600,
    folderId: null,
    linkedAppProjectId: `proj_${project.prefix.toLowerCase()}`,
    createdAt: new Date(STORY_NOW).toISOString(),
  }));

  const rpc = {
    workSession: () => session,
    workSummary: (raw: unknown) => {
      const { appProjectId } = tasksRpcContract.workSummary.input.parse(raw);

      if (appProjectId === null) return WORK_SUMMARY;

      const scoped = WORK_ITEMS.filter(
        (item) => item.appProjectId === appProjectId,
      );

      return {
        ...WORK_SUMMARY,
        counts: { ...WORK_SUMMARY.counts, all: scoped.length },
        projects: WORK_SUMMARY.projects.filter((project) =>
          scoped.some((item) => item.projectId === project.projectId),
        ),
      };
    },
    listProjects: () => ({ projects }),
    listWorkItems: (raw: unknown) => {
      state.reads++;
      const filters = workLedgerFiltersSchema.parse(raw);

      const items = state.items.filter((item) => {
        if (
          filters.appProjectId !== null &&
          item.appProjectId !== filters.appProjectId
        )
          return false;

        if (filters.projectId !== null && item.projectId !== filters.projectId)
          return false;

        if (
          filters.who === "me" &&
          filters.view !== "needs_review" &&
          item.owner?.userId !== session.currentUser.userId
        )
          return false;

        if (filters.view === "needs_review") return item.needsReview !== null;

        if (filters.view === "backlog")
          return item.stage === "backlog" || item.stage === "todo";

        if (filters.view !== "all" && item.stage !== filters.view) return false;

        return (
          filters.earlierStages ||
          (item.stage !== "backlog" && item.stage !== "todo")
        );
      });

      return {
        ...WORK_LEDGER,
        items,
        total: items.length,
        projectsWithoutDeploySource:
          filters.projectId === null
            ? PROJECTS_WITHOUT_DEPLOY_SOURCE
            : PROJECTS_WITHOUT_DEPLOY_SOURCE.filter(
                (project) => project.projectId === filters.projectId,
              ),
        deploySources:
          filters.projectId === null
            ? WORK_LEDGER.deploySources
            : WORK_LEDGER.deploySources.filter(
                (source) => source.projectId === filters.projectId,
              ),
      };
    },
    getWorkItem: () => ({ item: WORK_DETAIL }),
    updateTask: (raw: unknown) => {
      const input = tasksRpcContract.updateTask.input.parse(raw);
      state.updates.push(rpcInput(raw));

      if (input.status !== undefined) {
        const status = input.status;
        state.items = state.items.flatMap((item) =>
          item.id !== input.taskId
            ? [item]
            : status === "canceled"
              ? []
              : [
                  {
                    ...item,
                    status,
                    statusSource: "manual",
                    stage: status === "done" ? "merged" : status,
                  } satisfies WorkItem,
                ],
        );
      }

      return {
        ok: true,
        task: makeTask({
          id: input.taskId,
          status: input.status ?? "in_progress",
          statusSource: "manual",
        }),
      };
    },
    listComments: () => ({ comments: [] }),
    listTasks: () => ({ tasks: [], nextCursor: null }),
    listLabels: () => ({ labels: [] }),
    listAttachments: () => ({ attachments: [] }),
  };

  const slot = renderSlot(
    { component: RouteHarness },
    { subPath: options.subPath ?? "" },
    { rpc, projectScope: options.projectScope },
  );

  return { slot, state };
}

async function ready(slot: RenderedSlot) {
  await slot.findByRole("region", { name: "In progress" });
  await waitFor(() =>
    expect(
      slot.inspection.rpcCalls.some(({ method }) => method === "listWorkItems"),
    ).toBe(true),
  );
  await act(async () => {
    await Promise.resolve();
  });
}

async function followNavigation(slot: RenderedSlot) {
  const call = [...slot.inspection.navigateCalls]
    .reverse()
    .find((entry) => entry.method === "toPluginPanel");

  if (!call || call.method !== "toPluginPanel" || !call.options?.subPath)
    throw new Error("Expected Work route navigation");

  await act(async () => {
    slot.lifecycle.rerender(
      <RouteHarness subPath={call.options?.subPath ?? ""} />,
    );
  });
}

function transfer() {
  const data = new Map<string, string>();

  return {
    effectAllowed: "none",
    dropEffect: "none",
    setData: (type: string, value: string) => {
      data.set(type, value);
    },
    getData: (type: string) => data.get(type) ?? "",
  };
}

describe("the Work app route", () => {
  it("includes the eleven required Work stories with the state 6 column counts", async () => {
    const stories = await import("../../work.stories");
    expect(stories.default.title).toBe("Work");
    expect(
      Object.keys(stories)
        .filter((name) => name !== "default")
        .sort(),
    ).toEqual(
      [
        "BoardEveryone",
        "BoardProjectWithoutDeploySource",
        "CardChipMatrix",
        "DeploySourceDialogResults",
        "DetailMemberViewingOwnerChat",
        "DetailNeedsReview",
        "ListLayout",
        "ReducedMotionRunningCard",
        "ShowEarlierStages",
        "SidebarGithubSignedOut",
        "SidebarNoGithubLogin",
      ].sort(),
    );
    expect(WORK_COLUMNS.map((column) => column.items.length)).toEqual([
      6, 6, 9, 14,
    ]);
  });

  it("shows seven sidebar views with server-provided counts and the Work panel title", async () => {
    const { slot } = setup();
    await ready(slot);
    expect(panel.title).toBe("Work");
    const sidebar = slot.getByRole("navigation", { name: "Work" });

    for (const [name, count] of [
      ["All active work", 35],
      ["Needs my review", 1],
      ["In progress", 6],
      ["In review", 6],
      ["Merged · 7 days", 9],
      ["Live · 7 days", 14],
      ["Backlog", 2],
    ] as const) {
      const button = within(sidebar).getByRole("button", {
        name: `${name} ${count}`,
      });

      expect(button.textContent).toContain(String(count));
    }
  });

  it.each(["board", "list"] as const)(
    "scopes the Work %s and sidebar as the app project changes",
    async (layout) => {
      const subPath = layout === "list" ? "work/all?layout=list" : "";
      const projectScope: { projectId: string | null } = { projectId: null };
      const { slot } = setup({ subPath, projectScope });
      const sidebar = within(slot.getByRole("navigation", { name: "Work" }));

      const omnyo = WORK_ITEMS.find(
        (item) => item.appProjectId === "proj_omn",
      )!;

      const paraspeech = WORK_ITEMS.find(
        (item) => item.appProjectId === "proj_para",
      )!;

      await slot.findByText(paraspeech.title);
      expect(slot.getByText(omnyo.title)).toBeTruthy();
      expect(
        sidebar.getByRole("button", { name: "All active work 35" }),
      ).toBeTruthy();

      const select = async (projectId: string | null) => {
        projectScope.projectId = projectId;
        await act(async () =>
          slot.lifecycle.rerender(<RouteHarness subPath={subPath} />),
        );
      };

      await select("proj_omn");
      await waitFor(() =>
        expect(slot.queryByText(paraspeech.title)).toBeNull(),
      );
      expect(slot.getByText(omnyo.title)).toBeTruthy();

      const scopedCount = WORK_ITEMS.filter(
        (item) => item.appProjectId === "proj_omn",
      ).length;

      expect(
        await sidebar.findByRole("button", {
          name: `All active work ${scopedCount}`,
        }),
      ).toBeTruthy();

      await select(null);
      expect(await slot.findByText(paraspeech.title)).toBeTruthy();
      expect(
        await sidebar.findByRole("button", { name: "All active work 35" }),
      ).toBeTruthy();
    },
  );

  it("sends the selected Me or Everyone scope through actual route navigation", async () => {
    const { slot } = setup();
    await ready(slot);
    fireEvent.click(slot.getByRole("radio", { name: "Me" }));
    await followNavigation(slot);
    await waitFor(() =>
      expect(slot.inspection.rpcCalls).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "listWorkItems",
            input: expect.objectContaining({ who: "me" }),
          }),
        ]),
      ),
    );
    fireEvent.click(slot.getByRole("radio", { name: "Everyone" }));
    await followNavigation(slot);
    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls
          .filter(({ method }) => method === "listWorkItems")
          .at(-1)?.input,
      ).toMatchObject({ who: "everyone" }),
    );
  });

  it("renders all four active columns and expands their overflow", async () => {
    const { slot } = setup();
    await ready(slot);

    for (const label of [
      "In progress",
      "In review",
      "Merged · 7 days",
      "Live · 7 days",
    ])
      expect(slot.getByRole("region", { name: label })).toBeDefined();
    const progress = slot.getByRole("region", { name: "In progress" });
    expect(
      within(progress).getAllByRole("button", { name: /, In progress/ }),
    ).toHaveLength(4);
    fireEvent.click(within(progress).getByRole("button", { name: "2 more" }));
    expect(
      within(progress).getAllByRole("button", { name: /, In progress/ }),
    ).toHaveLength(6);
  });

  it("adds Backlog and To do after Show earlier stages changes the route", async () => {
    const { slot } = setup();
    await ready(slot);
    expect(slot.queryByRole("region", { name: "Backlog" })).toBeNull();
    fireEvent.click(slot.getByRole("switch", { name: "Show earlier stages" }));
    await followNavigation(slot);

    expect(await slot.findByRole("region", { name: "Backlog" })).toBeDefined();
    expect(await slot.findByRole("region", { name: "To do" })).toBeDefined();
    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls
          .filter(({ method }) => method === "listWorkItems")
          .at(-1)?.input,
      ).toMatchObject({ earlierStages: true }),
    );
  });

  it("drops a real Work card into In review through updateTask", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const item = WORK_ITEMS.find((entry) => entry.key === "NEST-88");

    if (!item) throw new Error("Missing drag fixture");
    const card = slot.getByRole("button", { name: new RegExp(`${item.key},`) });
    const dataTransfer = transfer();
    fireEvent.dragStart(card, { dataTransfer });
    expect(dataTransfer.getData(WORK_DRAG_TYPE)).toBe(item.id);
    const target = slot.getByRole("region", { name: "In review" });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });

    await waitFor(() =>
      expect(state.updates).toEqual([{ taskId: item.id, status: "in_review" }]),
    );
    await waitFor(() => expect(state.reads).toBeGreaterThan(1));
  });

  it("rejects the same card drop into Live without issuing a status mutation", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const item = WORK_ITEMS.find((entry) => entry.key === "NEST-88");

    if (!item) throw new Error("Missing drag fixture");
    const dataTransfer = transfer();
    fireEvent.dragStart(
      slot.getByRole("button", { name: new RegExp(`${item.key},`) }),
      { dataTransfer },
    );
    const live = slot.getByRole("region", { name: "Live · 7 days" });
    expect(fireEvent.dragOver(live, { dataTransfer })).toBe(true);
    fireEvent.drop(live, { dataTransfer });
    await act(async () => {
      await Promise.resolve();
    });
    expect(state.updates).toEqual([]);
  });

  it("refetches actual ledger queries after a work:changed event", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const reads = state.reads;
    state.items = state.items.map((item) =>
      item.key === "NEST-88"
        ? { ...item, title: "Refreshed privacy copy" }
        : item,
    );
    await slot.behavior.emitRealtime("work:changed", {
      taskIds: [WORK_ITEMS[0]?.id],
    });

    expect(await slot.findByText("Refreshed privacy copy")).toBeDefined();
    expect(state.reads).toBeGreaterThan(reads);
  });

  it("names projects lacking deploy sources and keeps Connect controls owner-only", async () => {
    const owner = setup();
    await ready(owner.slot);
    expect(
      owner.slot.getByText(
        "Paraspeech and Glassy UI have no deploy source, so their work stops at Merged.",
      ),
    ).toBeDefined();
    expect(
      owner.slot.getByRole("button", { name: "Connect a deploy source" }),
    ).toBeDefined();
    owner.slot.lifecycle.unmount();
    const member = setup({ session: MEMBER_SESSION });
    await ready(member.slot);

    expect(
      member.slot.getByText(
        "Ask the workspace owner to connect a deploy source.",
      ),
    ).toBeDefined();
    expect(
      member.slot.queryByRole("button", { name: "Connect a deploy source" }),
    ).toBeNull();
    expect(member.slot.queryByRole("button", { name: "Connect" })).toBeNull();
  });
});
