// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  loadPluginApp,
  renderSlot,
  type RenderedSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { Toaster } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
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
  STORY_MILESTONES,
} from "./story-fixtures";
import { WORK_FOCUS_SCOPE_CLASS } from "./focus";
import { WORK_DRAG_TYPE } from "./slip";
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
  vi.restoreAllMocks();
});

const ATLAS = STORY_PROJECTS[0]?.projectId ?? "";

const BEACON = STORY_PROJECTS[1]?.projectId ?? "";

const LOAD_ERROR = "The task database could not be read.";

const REJECTED = "The server rejected the status.";

function RouteHarness({ subPath }: { subPath: string }) {
  return (
    <TooltipProvider>
      <div>
        <TasksNavigationPanel subPath={subPath} />
        <Main subPath={subPath} />
        <Toaster />
      </div>
    </TooltipProvider>
  );
}

interface SetupOptions {
  publication?: boolean;
  linearAccess?: () => boolean;
  finding?: { head: string; revision: string };
  acceptPublication?: () => unknown;
  receipt?: () => unknown;
  savedReview?: string;
  session?: WorkSession;
  workSession?: () => unknown;
  workSummary?: () => unknown;
  getWorkItem?: () => unknown;
  subPath?: string;
  projectScope?: { projectId: string | null };
  items?: WorkItem[];
  /** Replaces the ledger read; `real` is the normal answer. */
  listWorkItems?: (read: number, real: () => unknown) => unknown;
  /** Holds every status write until the promise settles. */
  statusGate?: Promise<void>;
  /** Rejects every status write, or the writes whose 1-based call number passes. */
  rejectStatus?: boolean | ((call: number) => boolean);
  /** The position saved for this history entry, as the host would hand it back. */
  savedPosition?: Record<string, unknown>;
}

function setup(options: SetupOptions = {}) {
  const session = options.session ?? WORK_SESSION;

  const state = {
    items: options.items ?? [...WORK_ITEMS, ...EARLIER_ITEMS],
    updates: [] as Array<Record<string, unknown>>,
    sources: [] as Array<Record<string, unknown>>,
    created: [] as Array<Record<string, unknown>>,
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

  const ledger = (raw: unknown) => {
    const filters = workLedgerFiltersSchema.parse(raw);

    const items = state.items.filter((item) => {
      if (
        filters.appProjectId !== null &&
        item.appProjectId !== filters.appProjectId
      )
        return false;

      if (filters.projectId !== null && item.projectId !== filters.projectId)
        return false;

      if (filters.milestoneId && item.milestone?.id !== filters.milestoneId)
        return false;

      if (
        filters.who === "me" &&
        filters.view !== "needs_review" &&
        item.owner?.userId !== session.currentUser.userId
      )
        return false;

      if (filters.view === "needs_review" && item.needsReview === null)
        return false;

      if (filters.stages) return filters.stages.includes(item.stage);

      if (filters.view === "needs_review" || filters.view === "everything")
        return true;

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
  };

  const rpc = {
    workSession: options.workSession ?? (() => session),
    workSummary:
      options.workSummary ??
      ((raw: unknown) => {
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
      }),
    listProjects: () => ({ projects }),
    listAppProjects: () => ({
      appProjects: projects.map((p) => ({
        id: p.linkedAppProjectId,
        name: p.name,
      })),
    }),
    workLinear: (value: unknown) =>
      options.linearAccess?.() === false
        ? null
        : {
            request: rpcInput(value).request,
            appProjectId: "proj_atl",
            fingerprint: "a".repeat(64),
            assignmentId: "a",
            generation: 1,
            bindingRevision: "v",
            organizationId: "org",
            audience: "private",
            issueId: "issue",
            account: "app",
            evidence: {
              identifier: "ATL-1",
              url: "https://linear.app/example/issue/ATL-1",
              team: "Atlas",
              previous: "Doing",
              current: "Review",
              assignee: "Alex",
              actor: "Mia",
              kind: "entered",
              evidenceAt: "2026-10-10T12:15:00Z",
            },
          },
    workChoices: () =>
      options.finding
        ? {
            unavailable: [],
            profiles: [],
            findings: [
              {
                head: options.finding.head,
                epoch: 1,
                watchId: "watch",
                checks: [
                  { revision: options.finding.revision, label: "Lint failure" },
                  { revision: "unselected", label: "Unrelated" },
                ],
              },
            ],
          }
        : null,
    workReview: (value: unknown) => {
      const action = rpcInput(rpcInput(value).action);

      return {
        request: "fdc592d8-25aa-4456-8009-c779040966f1",
        project: "Atlas",
        audience: ["Priya"],
        key: "ATL-1",
        assignee: "Priya",
        bot: null,
        running: 1,
        questions: 2,
        generation: 2,
        hold: null,
        label: action.kind === "link" ? "Link to ATL-1" : "Take over ATL-1",
        fields: [{ label: "Reference", before: null, after: "Test failure" }],
      };
    },
    workReceipt: options.receipt ?? (() => ({ state: "draft" })),
    workAccept:
      options.acceptPublication ??
      (() => ({
        key: "ATL-1",
        taskId: "item",
        action: "link",
        generation: 2,
      })),
    listWorkItems: (raw: unknown) => {
      state.reads++;

      return options.listWorkItems
        ? options.listWorkItems(state.reads, () => ledger(raw))
        : ledger(raw);
    },
    getWorkItem: options.getWorkItem ?? (() => ({ item: WORK_DETAIL })),
    updateTask: async (raw: unknown) => {
      const input = tasksRpcContract.updateTask.input.parse(raw);
      state.updates.push(rpcInput(raw));
      const call = state.updates.length;

      if (options.statusGate) await options.statusGate;

      if (
        typeof options.rejectStatus === "function"
          ? options.rejectStatus(call)
          : options.rejectStatus
      )
        return {
          ok: false,
          error: { code: "task_parent_invalid", message: REJECTED },
        };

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
                    stage: status,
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
    setWorkStatusSource: (raw: unknown) => {
      const input = rpcInput(raw);
      state.sources.push(input);
      state.items = state.items.map((item) =>
        item.id === input.taskId ? { ...item, statusSource: "derived" } : item,
      );

      return {
        task: makeTask({
          id: String(input.taskId),
          status: "in_progress",
          statusSource: "derived",
        }),
      };
    },
    listMilestones: (raw: unknown) => {
      const { projectId } = rpcInput(raw);

      return {
        milestones: STORY_MILESTONES.filter(
          (milestone) => milestone.projectId === projectId,
        ).map((milestone, position) => ({
          id: milestone.id,
          projectId: milestone.projectId,
          name: milestone.name,
          description: "",
          targetDate: milestone.targetDate,
          position,
          createdAt: new Date(STORY_NOW).toISOString(),
          updatedAt: new Date(STORY_NOW).toISOString(),
        })),
      };
    },
    createTask: (raw: unknown) => {
      const input = rpcInput(raw);
      state.created.push(input);

      return {
        ok: true,
        task: makeTask({ id: "01HZZZZZZZZZZZZZZZZZZZZZT9" }),
      };
    },
    listComments: () => ({ comments: [] }),
    listTasks: () => ({
      tasks: options.publication
        ? [makeTask({ projectId: ATLAS, key: "ATL-1" })]
        : [],
      nextCursor: null,
    }),
    listLabels: () => ({ labels: [] }),
    listAttachments: () => ({ attachments: [] }),
  };

  const slot = renderSlot(
    { component: RouteHarness },
    { subPath: options.subPath ?? "" },
    {
      rpc,
      projectScope: options.projectScope,
      ...(options.savedPosition || options.savedReview
        ? {
            experimental_viewState: {
              ...(options.savedPosition && {
                work: options.savedPosition as Record<string, never>,
              }),
              ...(options.savedReview && {
                "work-review": options.savedReview,
              }),
            },
          }
        : {}),
    },
  );

  return { slot, state };
}

async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function ready(slot: RenderedSlot) {
  await slot.findByRole("region", { name: "In progress" });
  await waitFor(() =>
    expect(
      slot.inspection.rpcCalls.some(({ method }) => method === "listWorkItems"),
    ).toBe(true),
  );
  await waitFor(() =>
    expect(
      slot.queryAllByRole("button", { name: /^[A-Z]+-\d+, / }).length,
    ).toBeGreaterThan(0),
  );
  await settle();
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
    get types() {
      return [...data.keys()];
    },
    setData: (type: string, value: string) => {
      data.set(type, value);
    },
    getData: (type: string) => data.get(type) ?? "",
  };
}

function fixture(key: string) {
  const item = WORK_ITEMS.find((entry) => entry.key === key);

  if (!item) throw new Error(`Missing fixture ${key}`);

  return item;
}

const slipNamed = (slot: RenderedSlot, key: string) =>
  slot.getByRole("button", { name: new RegExp(`^${key}, `) });

const slipsIn = (lane: HTMLElement, stage: string) =>
  within(lane).queryAllByRole("button", {
    name: new RegExp(`^[A-Z]+-\\d+, .*, ${stage}(?:, |$)`),
  });

function laneOf(slot: RenderedSlot, key: string) {
  return slipNamed(slot, key)
    .closest("[data-work-lane]")
    ?.getAttribute("data-work-lane");
}

function drag(slot: RenderedSlot, key: string, laneName: string) {
  const dataTransfer = transfer();
  fireEvent.dragStart(slipNamed(slot, key), { dataTransfer });
  const lane = slot.getByRole("region", { name: laneName });
  const accepted = !fireEvent.dragOver(lane, { dataTransfer });
  fireEvent.drop(lane, { dataTransfer });
  fireEvent.dragEnd(window);

  return { dataTransfer, accepted };
}

const toastText = () =>
  [...document.querySelectorAll("[data-sonner-toast]")]
    .map((toast) => toast.textContent ?? "")
    .join("\n");

describe("the Work app route", () => {
  it("includes a story for every board state and keeps the 6, 6, 9, 14 lane fixture", async () => {
    const stories = await import("../../work.stories");
    expect(stories.default.title).toBe("Work");
    expect(
      Object.keys(stories)
        .filter((name) => name !== "default")
        .sort(),
    ).toEqual(
      [
        "BoardCompact",
        "BoardEveryStage",
        "BoardEveryone",
        "BoardGroupedByMilestone",
        "BoardGroupedByProjectNarrow",
        "BoardHiddenStages",
        "BoardInspectorOpen",
        "DeploySourceDialogResults",
        "DetailMemberViewingOwnerChat",
        "DetailNeedsReview",
        "DisplayPopoverOpen",
        "ListGroupedByOwner",
        "ListLayout",
        "MemberView",
        "MilestoneView",
        "ProjectWithDeploySource",
        "ProjectWithoutDeploySource",
        "ReviewView",
        "SidebarGithubSignedOut",
        "SidebarMilestones",
        "SidebarNoGithubLogin",
        "SidebarSelectedView",
        "SingleStageGrid",
        "SlipMatrix",
        "StateEmptyFiltered",
        "StateEmptyScope",
        "StateErrorNoData",
        "StateErrorStale",
        "StateItemLoadError",
        "StateLoading",
        "StateNotices",
        "StateReviewEmpty",
        "StateReviewNoGithubLogin",
      ].sort(),
    );
    expect(WORK_COLUMNS.map((column) => column.items.length)).toEqual([
      6, 6, 9, 14,
    ]);
  });

  it("shows four sidebar views with server-provided counts and the Work panel title", async () => {
    const { slot } = setup();
    await ready(slot);
    expect(panel.title).toBe("Work");
    const sidebar = slot.getByRole("navigation", { name: "Work" });

    for (const [name, count] of [
      ["Active work", 35],
      ["Needs my review", 1],
      ["Backlog", 2],
      ["All items", 37],
    ] as const) {
      const button = within(sidebar).getByRole("button", {
        name: `${name} ${count}`,
      });

      expect(button.textContent).toContain(String(count));
    }

    for (const gone of [/^In progress/, /^Merged/, /^All tasks/])
      expect(within(sidebar).queryByRole("button", { name: gone })).toBeNull();

    expect(
      within(sidebar).getByRole("button", { name: "Manage" }),
    ).toBeDefined();
  });

  it("drops incompatible Work filters and the old inspector when switching app projects", async () => {
    const beta = STORY_MILESTONES[0];

    if (!beta) throw new Error("Missing Beta milestone");
    const subPath = `work/everything?project=${ATLAS}&milestone=${beta.id}&priority=medium&ms=${beta.id}&item=ATL-311`;
    const projectScope = { projectId: "proj_atl" };
    const { slot } = setup({ subPath, projectScope });
    await slot.findByRole("button", { name: "Close" });
    expect(slot.inspection.navigateCalls).toHaveLength(0);
    projectScope.projectId = "proj_bcn";
    await act(async () =>
      slot.lifecycle.rerender(<RouteHarness subPath={subPath} />),
    );
    await waitFor(() =>
      expect(slot.inspection.navigateCalls.at(-1)).toMatchObject({
        method: "toPluginPanel",
        options: { subPath: "work/everything?priority=medium", replace: true },
      }),
    );
    await followNavigation(slot);
    expect(slot.queryByRole("button", { name: "Close" })).toBeNull();
    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls
          .filter(({ method }) => method === "listWorkItems")
          .at(-1)?.input,
      ).toMatchObject({
        appProjectId: "proj_bcn",
        projectId: null,
        milestoneId: null,
      }),
    );
  });

  it.each([true, false])(
    "repairs a saved route for the current app project with an explicit Work project set to %s",
    async (explicitProject) => {
      const beta = STORY_MILESTONES[0];

      if (!beta) throw new Error("Missing Beta milestone");

      const scope = explicitProject
        ? `project=${ATLAS}&milestone=${beta.id}&`
        : "";

      const { slot } = setup({
        subPath: `work/all?${scope}ms=${beta.id}`,
        projectScope: { projectId: "proj_bcn" },
      });

      await waitFor(() =>
        expect(slot.inspection.navigateCalls.at(-1)).toMatchObject({
          method: "toPluginPanel",
          options: { subPath: "work/all", replace: true },
        }),
      );
      await followNavigation(slot);

      const beacon = WORK_ITEMS.find(
        (item) => item.appProjectId === "proj_bcn",
      );

      if (!beacon) throw new Error("Missing Beacon item");
      expect(await slot.findByText(beacon.title)).toBeTruthy();
    },
  );

  it("removes a foreign route milestone and preserves applicable filters and the item link", async () => {
    const [beta, , spring] = STORY_MILESTONES;

    if (!beta || !spring) throw new Error("Missing milestone fixtures");

    const { slot } = setup({
      subPath: `work/everything?project=${ATLAS}&milestone=${spring.id}&ms=${spring.id},${beta.id},none&item=ATL-311`,
      projectScope: { projectId: "proj_atl" },
    });

    await waitFor(() =>
      expect(lastSubPath(slot)).toBe(
        `work/everything?project=${ATLAS}&ms=${beta.id}%2Cnone&item=ATL-311`,
      ),
    );
    await followNavigation(slot);
    expect(await slot.findByRole("button", { name: "Close" })).toBeTruthy();
  });

  it.each([true, false])(
    "shows owner and milestone changes during writes and rolls back only rejected fields (reject owner %s)",
    async (rejectOwner) => {
      let release = () => {};

      let updated = false;

      const statusGate = new Promise<void>((resolve) => {
        release = resolve;
      });

      const { slot, state } = setup({
        subPath: `work/needs_review?item=${WORK_DETAIL.key}`,
        statusGate,
        rejectStatus: (call) => call === 2 || rejectOwner,
        getWorkItem: () => ({
          item:
            updated && !rejectOwner
              ? { ...WORK_DETAIL, owner: null }
              : WORK_DETAIL,
        }),
      });

      const owner = await slot.findByRole("button", { name: "owner" });

      const milestone = await slot.findByRole("combobox", {
        name: "Milestone",
      });

      const originalOwner = owner.textContent;
      const originalMilestone = milestone.textContent;
      fireEvent.click(owner);
      fireEvent.click(await screen.findByRole("button", { name: "No owner" }));
      await waitFor(() => expect(owner.textContent).toContain("No owner"));
      expect(owner.getAttribute("aria-busy")).toBe("true");
      fireEvent.click(milestone);
      fireEvent.click(
        await screen.findByRole("option", { name: "Public launch" }),
      );
      await waitFor(() =>
        expect(milestone.textContent).toContain("Public launch"),
      );
      expect(state.updates).toEqual([
        { taskId: WORK_DETAIL.id, ownerUserId: null },
        { taskId: WORK_DETAIL.id, milestoneId: STORY_MILESTONES[1]?.id },
      ]);
      updated = true;
      await act(async () => {
        release();
        await statusGate;
      });
      await waitFor(() =>
        expect(owner.getAttribute("aria-busy")).toBe("false"),
      );

      if (rejectOwner) expect(owner.textContent).toBe(originalOwner);
      else expect(owner.textContent).toContain("No owner");
      await waitFor(() =>
        expect(milestone.textContent).toBe(originalMilestone),
      );
      expect(await screen.findByText(REJECTED)).toBeTruthy();
    },
  );

  it("keeps the item and its milestone choices when a global link opens in another app project", async () => {
    const { slot, state } = setup({
      subPath: `work/needs_review?item=${WORK_DETAIL.key}`,
      projectScope: { projectId: "proj_bcn" },
    });

    expect(await slot.findByText(WORK_DETAIL.title)).toBeTruthy();
    fireEvent.click(await slot.findByRole("combobox", { name: "Milestone" }));
    fireEvent.click(
      await screen.findByRole("option", { name: "Public launch" }),
    );
    await waitFor(() =>
      expect(state.updates).toEqual([
        { taskId: WORK_DETAIL.id, milestoneId: STORY_MILESTONES[1]?.id },
      ]),
    );
    expect(slot.inspection.navigateCalls).toHaveLength(0);
  });

  it("keeps a compatible item while dropping a stale project from a saved link", async () => {
    const { slot } = setup({
      subPath: `work/everything?project=stale&item=${WORK_DETAIL.key}`,
      projectScope: { projectId: WORK_DETAIL.appProjectId },
    });

    await waitFor(() =>
      expect(lastSubPath(slot)).toBe(`work/everything?item=${WORK_DETAIL.key}`),
    );
    await followNavigation(slot);
    expect(await slot.findByRole("button", { name: "Close" })).toBeTruthy();
  });

  it("still opens a single-stage view from its URL", async () => {
    const { slot } = setup({ subPath: "work/live" });
    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls
          .filter(({ method }) => method === "listWorkItems")
          .at(-1)?.input,
      ).toMatchObject({ view: "live", stages: ["live"] }),
    );
  });

  it("sets the focus scope on the sidebar root, where the Me or Everyone switch lives", async () => {
    const { slot } = setup();
    await ready(slot);

    const sidebar = slot.getByRole("navigation", { name: "Work" });

    for (const token of WORK_FOCUS_SCOPE_CLASS.split(" "))
      expect(sidebar.classList.contains(token)).toBe(true);

    expect(
      sidebar.querySelectorAll("[role=radiogroup] > [role=radio]").length,
    ).toBeGreaterThan(0);
  });

  it.each(["board", "list"] as const)(
    "scopes the Work %s and sidebar as the app project changes",
    async (layout) => {
      const subPath = layout === "list" ? "work/all?layout=list" : "";
      const projectScope: { projectId: string | null } = { projectId: null };
      const { slot } = setup({ subPath, projectScope });
      const sidebar = within(slot.getByRole("navigation", { name: "Work" }));

      const atlas = WORK_ITEMS.find(
        (item) => item.appProjectId === "proj_atl",
      )!;

      const beacon = WORK_ITEMS.find(
        (item) => item.appProjectId === "proj_bcn",
      )!;

      await slot.findByText(beacon.title);
      expect(slot.getByText(atlas.title)).toBeTruthy();
      expect(
        sidebar.getByRole("button", { name: "Active work 35" }),
      ).toBeTruthy();

      const select = async (projectId: string | null) => {
        projectScope.projectId = projectId;
        await act(async () =>
          slot.lifecycle.rerender(<RouteHarness subPath={subPath} />),
        );
      };

      await select("proj_atl");
      await waitFor(() => expect(slot.queryByText(beacon.title)).toBeNull());
      expect(slot.getByText(atlas.title)).toBeTruthy();

      const scopedCount = WORK_ITEMS.filter(
        (item) => item.appProjectId === "proj_atl",
      ).length;

      expect(
        await sidebar.findByRole("button", {
          name: `Active work ${scopedCount}`,
        }),
      ).toBeTruthy();

      await select(null);
      expect(await slot.findByText(beacon.title)).toBeTruthy();
      expect(
        await sidebar.findByRole("button", { name: "Active work 35" }),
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

  it("renders the four active lanes with every slip and a rail count per stage", async () => {
    const { slot } = setup();
    await ready(slot);
    expect(slot.getByRole("group", { name: "Work board" })).toBeDefined();

    for (const [label, stage, count] of [
      ["In progress", "In progress", 6],
      ["In review", "In review", 6],
      ["Merged · 7 days", "Merged", 9],
      ["Deployed · 7 days", "Deployed", 14],
    ] as const) {
      const lane = slot.getByRole("region", { name: label });
      expect(slipsIn(lane, stage)).toHaveLength(count);
      expect(
        slot.getByRole("group", { name: `${label}, ${count} items` }),
      ).toBeDefined();
    }

    expect(slot.getByText("35 items")).toBeDefined();
  });

  it("adds Backlog and To do from the Display stage switches and saves them for the view", async () => {
    const { slot } = setup();
    await ready(slot);
    expect(slot.queryByRole("region", { name: "Backlog" })).toBeNull();
    fireEvent.click(slot.getByRole("button", { name: "Display" }));
    const display = await screen.findByRole("dialog");
    const backlog = within(display).getByRole("switch", { name: "Backlog" });
    expect(backlog.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(backlog);
    fireEvent.click(within(display).getByRole("switch", { name: "To do" }));

    expect(await slot.findByRole("region", { name: "Backlog" })).toBeDefined();
    expect(await slot.findByRole("region", { name: "To do" })).toBeDefined();
    expect(
      within(display)
        .getByRole("switch", { name: "Backlog" })
        .getAttribute("aria-checked"),
    ).toBe("true");
    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls
          .filter(({ method }) => method === "listWorkItems")
          .at(-1)?.input,
      ).toMatchObject({
        stages: [
          "backlog",
          "todo",
          "in_progress",
          "in_review",
          "merged",
          "live",
        ],
      }),
    );
    expect(
      JSON.parse(
        window.localStorage.getItem("tasks:work-view-preferences") ?? "{}",
      ).views.all.stages,
    ).toEqual([
      "backlog",
      "todo",
      "in_progress",
      "in_review",
      "merged",
      "live",
    ]);
    expect(lastSubPath(slot)).not.toContain("earlier");
  });

  it("keeps the last visible stage switched on", async () => {
    const { slot } = setup();
    await ready(slot);
    fireEvent.click(slot.getByRole("button", { name: "Display" }));
    const display = await screen.findByRole("dialog");

    for (const name of ["In progress", "In review", "Merged"])
      fireEvent.click(within(display).getByRole("switch", { name }));

    const live = within(display).getByRole("switch", { name: "Deployed" });
    expect(live.getAttribute("aria-checked")).toBe("true");
    expect(live.hasAttribute("disabled")).toBe(true);
    expect(live.getAttribute("title")).toBe("At least one stage stays on.");
    await waitFor(() =>
      expect(slot.queryByRole("region", { name: "In progress" })).toBeNull(),
    );
  });

  it("shows a hidden stage from the menu at the end of the rail", async () => {
    const { slot } = setup();
    await ready(slot);
    const menu = slot.getByRole("button", { name: "3 hidden stages" });
    fireEvent.pointerDown(menu, { button: 0, ctrlKey: false });
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Show Backlog" }),
    );

    expect(await slot.findByRole("region", { name: "Backlog" })).toBeDefined();
    expect(slot.queryByRole("region", { name: "To do" })).toBeNull();
    expect(slot.getByRole("button", { name: "2 hidden stages" })).toBeDefined();
  });

  it("widens Merged and Live to the chosen window and names it on the rail", async () => {
    const { slot } = setup();
    await ready(slot);
    fireEvent.click(slot.getByRole("button", { name: "Display" }));
    const display = await screen.findByRole("dialog");
    fireEvent.click(within(display).getByRole("radio", { name: "30 days" }));

    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls
          .filter(({ method }) => method === "listWorkItems")
          .at(-1)?.input,
      ).toMatchObject({ windowDays: 30 }),
    );
    expect(
      await slot.findByRole("region", { name: "Merged · 30 days" }),
    ).toBeDefined();

    fireEvent.click(within(display).getByRole("radio", { name: "All time" }));
    expect(await slot.findByRole("region", { name: "Merged" })).toBeDefined();

    fireEvent.click(
      within(display).getByRole("button", { name: "Reset to defaults" }),
    );
    expect(
      await slot.findByRole("region", { name: "Merged · 7 days" }),
    ).toBeDefined();
  });

  it("issues one updateTask when a slip is dropped into In review", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const item = fixture("DLT-88");
    const { dataTransfer, accepted } = drag(slot, item.key, "In review");
    expect(dataTransfer.getData(WORK_DRAG_TYPE)).toBe(item.id);
    expect(accepted).toBe(true);

    await waitFor(() =>
      expect(state.updates).toEqual([{ taskId: item.id, status: "in_review" }]),
    );
    await waitFor(() =>
      expect(toastText()).toContain("Moved DLT-88 to In review"),
    );
    await waitFor(() => expect(state.reads).toBeGreaterThan(1));
    await waitFor(() => expect(laneOf(slot, item.key)).toBe("in_review"));
  });

  it("refuses a drop into Live without issuing a status write", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const { accepted } = drag(slot, "DLT-88", "Deployed · 7 days");
    expect(accepted).toBe(false);
    await settle();
    expect(state.updates).toEqual([]);
    expect(laneOf(slot, "DLT-88")).toBe("in_progress");
  });

  it("treats a drop back into the same lane as a no-op", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const { accepted } = drag(slot, "DLT-88", "In progress");
    expect(accepted).toBe(false);
    await settle();
    expect(state.updates).toEqual([]);
    expect(toastText()).toBe("");
  });

  it("moves a slip from the keyboard with M and returns focus to it", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const item = fixture("DLT-88");
    const slip = slipNamed(slot, item.key);
    act(() => slip.focus());
    fireEvent.keyDown(slip, { key: "m", code: "KeyM" });
    const menu = await screen.findByRole("menu", { name: "Move DLT-88" });

    const current = within(menu).getByRole("menuitemradio", {
      name: "In progress",
    });

    expect(current.getAttribute("aria-checked")).toBe("true");
    expect(current.hasAttribute("data-disabled")).toBe(true);
    expect(
      within(menu).queryByRole("menuitemradio", { name: "Deployed" }),
    ).toBeNull();

    const target = within(menu).getByRole("menuitemradio", {
      name: "In review",
    });

    act(() => target.focus());
    fireEvent.keyDown(target, { key: "Enter" });

    await waitFor(() =>
      expect(state.updates).toEqual([{ taskId: item.id, status: "in_review" }]),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(
        (document.activeElement as HTMLElement | null)?.dataset.workItemKey,
      ).toBe(item.key),
    );
  });

  it("offers only real moves in the Move menu of a Live item", async () => {
    const { slot } = setup();
    await ready(slot);
    const slip = slipNamed(slot, "EMB-57");
    act(() => slip.focus());
    fireEvent.keyDown(slip, { key: "m", code: "KeyM" });
    const menu = await screen.findByRole("menu", { name: "Move EMB-57" });

    const disabled = (name: string) =>
      within(menu)
        .getByRole("menuitemradio", { name })
        .hasAttribute("data-disabled");

    expect(disabled("Done")).toBe(true);
    expect(disabled("In review")).toBe(false);
    expect(disabled("Backlog")).toBe(false);
  });

  it("moves focus to the next slip when a keyboard move hides the item", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const item = fixture("DLT-88");
    const slip = slipNamed(slot, item.key);
    act(() => slip.focus());
    fireEvent.keyDown(slip, { key: "m", code: "KeyM" });
    const menu = await screen.findByRole("menu", { name: "Move DLT-88" });

    const backlog = within(menu).getByRole("menuitemradio", {
      name: "Backlog",
    });

    act(() => backlog.focus());
    fireEvent.keyDown(backlog, { key: "Enter" });

    await waitFor(() =>
      expect(state.updates).toEqual([{ taskId: item.id, status: "backlog" }]),
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(
        (document.activeElement as HTMLElement | null)?.dataset.workItemKey,
      ).toBe("ATL-318"),
    );
  });

  it("leaves focus alone after the user moves it off the board", async () => {
    let edited = false;

    const { slot } = setup({
      listWorkItems: (_read, real) => {
        const ledger = real() as { items: WorkItem[] };

        if (!edited) return ledger;

        return {
          ...ledger,
          items: ledger.items.map((item) =>
            item.key === "ATL-311"
              ? { ...item, title: `${item.title} (edited)` }
              : item,
          ),
        };
      },
    });

    await ready(slot);
    const slip = slipNamed(slot, "DLT-88");
    act(() => slip.focus());
    act(() => slip.blur());
    expect(document.activeElement).toBe(document.body);
    edited = true;
    await slot.behavior.emitRealtime("work:changed", {
      taskIds: [WORK_ITEMS[0]?.id],
    });
    await slot.findByText(/\(edited\)/);
    await settle();
    expect(document.activeElement).toBe(document.body);
  });

  it("does not replay an old focus request when the layout changes", async () => {
    const { slot } = setup();
    await ready(slot);
    const slip = slipNamed(slot, "ATL-311");
    act(() => slip.focus());
    fireEvent.keyDown(slip, { key: "Enter" });
    await followNavigation(slot);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await followNavigation(slot);
    await waitFor(() =>
      expect(
        (document.activeElement as HTMLElement | null)?.dataset.workItemKey,
      ).toBe("ATL-311"),
    );
    const list = slot.getByRole("radio", { name: "List" });
    act(() => list.focus());
    fireEvent.click(list);
    await followNavigation(slot);
    await settle();
    expect(document.activeElement?.getAttribute("role")).toBe("radio");
  });

  it("moves optimistically and rolls back only that slip when the write fails", async () => {
    let release = () => {};

    const statusGate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const { slot, state } = setup({ statusGate, rejectStatus: true });
    await ready(slot);
    drag(slot, "DLT-88", "In review");

    await waitFor(() => expect(laneOf(slot, "DLT-88")).toBe("in_review"));
    expect(state.updates).toHaveLength(1);
    expect(laneOf(slot, "ATL-318")).toBe("in_progress");
    await act(async () => {
      release();
      await statusGate;
    });

    await waitFor(() => expect(laneOf(slot, "DLT-88")).toBe("in_progress"));
    await waitFor(() => expect(toastText()).toContain(REJECTED));
    expect(toastText()).not.toContain("Moved DLT-88");
  });

  it("undoes a move with the previous status and hands the stage back to evidence", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const item = fixture("DLT-88");
    expect(item.statusSource).toBe("derived");
    drag(slot, item.key, "In review");
    await waitFor(() => expect(toastText()).toContain("Moved DLT-88"));
    const toast = document.querySelector("[data-sonner-toast]");

    if (!(toast instanceof HTMLElement)) throw new Error("Missing toast");
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));

    await waitFor(() =>
      expect(state.updates).toEqual([
        { taskId: item.id, status: "in_review" },
        { taskId: item.id, status: "in_progress" },
      ]),
    );
    await waitFor(() =>
      expect(state.sources).toEqual([{ taskId: item.id, source: "derived" }]),
    );
    await waitFor(() => expect(laneOf(slot, item.key)).toBe("in_progress"));
  });

  it("keeps the moved state when Undo fails", async () => {
    let hold = false;

    const { slot, state } = setup({
      rejectStatus: (call) => call === 2,
      listWorkItems: (_read, real) => (hold ? new Promise(() => {}) : real()),
    });

    await ready(slot);
    const reads = state.reads;
    drag(slot, "DLT-88", "In review");
    await waitFor(() => expect(toastText()).toContain("Moved DLT-88"));
    await waitFor(() => expect(state.reads).toBeGreaterThan(reads));
    await settle();
    hold = true;
    const toast = document.querySelector("[data-sonner-toast]");

    if (!(toast instanceof HTMLElement)) throw new Error("Missing toast");
    fireEvent.click(within(toast).getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(state.updates).toHaveLength(2));
    await waitFor(() => expect(toastText()).toContain(REJECTED));
    expect(state.sources).toEqual([]);
    expect(laneOf(slot, "DLT-88")).toBe("in_review");
  });

  it("opens the inspector from a slip, closes it with Esc by going back, and restores focus", async () => {
    const { slot } = setup();
    await ready(slot);
    const slip = slipNamed(slot, "ATL-311");
    act(() => slip.focus());
    fireEvent.keyDown(slip, { key: "Enter" });
    await followNavigation(slot);
    expect(lastSubPath(slot)).toBe("work/all?item=ATL-311");
    expect(await slot.findByRole("button", { name: "Close" })).toBeDefined();
    expect(
      slot.container.querySelector("[data-work-inspector]"),
    ).not.toBeNull();

    const pushes = slot.inspection.navigateCalls.length;

    const back = vi.spyOn(window.history, "back").mockImplementation(() => {
      slot.lifecycle.rerender(<RouteHarness subPath="" />);
    });

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await settle();
    expect(back).toHaveBeenCalledTimes(1);
    expect(slot.inspection.navigateCalls).toHaveLength(pushes);

    await waitFor(() =>
      expect(slot.container.querySelector("[data-work-inspector]")).toBeNull(),
    );
    await waitFor(() =>
      expect(
        (document.activeElement as HTMLElement | null)?.dataset.workItemKey,
      ).toBe("ATL-311"),
    );
  });

  it("closes an item opened from a link by navigating, not by going back", async () => {
    const { slot } = setup({ subPath: "work/all?item=ATL-311" });
    expect(await slot.findByRole("button", { name: "Close" })).toBeDefined();
    const back = vi.spyOn(window.history, "back");
    fireEvent.click(slot.getByRole("button", { name: "Close" }));
    await settle();
    expect(back).not.toHaveBeenCalled();
    expect(lastSubPath(slot)).toBe("work/all");
  });

  it("writes filters into the URL by replacing the entry", async () => {
    const { slot } = setup();
    await ready(slot);
    fireEvent.click(slot.getByRole("button", { name: /^Filters/ }));
    const filters = await screen.findByRole("dialog");
    fireEvent.click(within(filters).getByRole("checkbox", { name: "Urgent" }));

    await waitFor(() =>
      expect(
        [...slot.inspection.navigateCalls]
          .reverse()
          .find((entry) => entry.method === "toPluginPanel"),
      ).toMatchObject({
        options: { subPath: "work/all?priority=urgent", replace: true },
      }),
    );
  });

  it("refetches actual ledger queries after a work:changed event", async () => {
    const { slot, state } = setup();
    await ready(slot);
    const reads = state.reads;
    state.items = state.items.map((item) =>
      item.key === "DLT-88"
        ? { ...item, title: "Refreshed privacy copy" }
        : item,
    );
    await slot.behavior.emitRealtime("work:changed", {
      taskIds: [WORK_ITEMS[0]?.id],
    });

    expect(await slot.findByText("Refreshed privacy copy")).toBeDefined();
    expect(state.reads).toBeGreaterThan(reads);
  });

  it("names projects lacking deploy sources and keeps deploy-source controls owner-only", async () => {
    const owner = setup();
    await ready(owner.slot);
    expect(
      owner.slot.getByText(
        "Beacon and Cedar have no deploy source, so their work stops at Merged.",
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
    member.slot.lifecycle.unmount();

    const scopedOwner = setup({ subPath: `work/all?project=${BEACON}` });
    await ready(scopedOwner.slot);
    expect(
      scopedOwner.slot.getByRole("button", { name: "Connect" }),
    ).toBeDefined();
    scopedOwner.slot.lifecycle.unmount();

    const scopedMember = setup({
      session: MEMBER_SESSION,
      subPath: `work/all?project=${BEACON}`,
    });

    await ready(scopedMember.slot);
    expect(
      scopedMember.slot.queryByRole("button", { name: "Connect" }),
    ).toBeNull();
    scopedMember.slot.lifecycle.unmount();

    const sourcedOwner = setup({ subPath: `work/all?project=${ATLAS}` });
    await ready(sourcedOwner.slot);
    expect(
      sourcedOwner.slot.getByRole("button", { name: "Deploy source" }),
    ).toBeDefined();
    sourcedOwner.slot.lifecycle.unmount();

    const sourcedMember = setup({
      session: MEMBER_SESSION,
      subPath: `work/all?project=${ATLAS}`,
    });

    await ready(sourcedMember.slot);
    expect(
      sourcedMember.slot.queryByRole("button", { name: "Deploy source" }),
    ).toBeNull();
  });
});

function lastSubPath(slot: RenderedSlot) {
  const call = [...slot.inspection.navigateCalls]
    .reverse()
    .find((entry) => entry.method === "toPluginPanel");

  return call?.method === "toPluginPanel" ? (call.options?.subPath ?? "") : "";
}

describe("Work header and lanes", () => {
  it("opens New item from the button, pre-set to the scoped project", async () => {
    const { slot } = setup({ subPath: `work/all?project=${ATLAS}` });
    await ready(slot);
    fireEvent.click(slot.getByRole("button", { name: "New item" }));
    expect(
      await screen.findByRole("dialog", { name: /^New task · Atlas/ }),
    ).toBeDefined();
  });

  it("opens a milestone's view and preselects its milestone for a new item", async () => {
    const beta = STORY_MILESTONES[0];

    if (!beta) throw new Error("Missing Beta milestone");

    const { slot, state } = setup({
      subPath: `work/everything?project=${ATLAS}&milestone=${beta.id}`,
    });

    await ready(slot);
    await waitFor(() =>
      expect(
        slot.inspection.rpcCalls
          .filter(({ method }) => method === "listWorkItems")
          .at(-1)?.input,
      ).toMatchObject({
        view: "everything",
        projectId: ATLAS,
        milestoneId: beta.id,
        windowDays: null,
      }),
    );
    expect(
      slot.getByRole("button", { name: "Remove Beta scope" }),
    ).toBeDefined();

    fireEvent.click(slot.getByRole("button", { name: "New item" }));
    fireEvent.change(await screen.findByLabelText("Task title"), {
      target: { value: "Beta follow-up" },
    });
    await screen.findByRole("button", { name: /Milestone/ });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(state.created).toHaveLength(1));
    expect(state.created[0]).toMatchObject({
      title: "Beta follow-up",
      projectId: ATLAS,
      milestoneId: beta.id,
    });
  });

  it("opens New item with C, but not while typing in search", async () => {
    const { slot } = setup();
    await ready(slot);
    fireEvent.keyDown(slot.getByRole("searchbox", { name: "Find work" }), {
      key: "c",
      code: "KeyC",
    });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(document.body, { key: "c", code: "KeyC", metaKey: true });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(document.body, { key: "c", code: "KeyC" });
    expect(
      await screen.findByRole("dialog", { name: /^New task/ }),
    ).toBeDefined();
  });

  it("ignores page-level shortcuts after a pointer-down outside Work", async () => {
    const { slot } = setup();
    await ready(slot);
    fireEvent.pointerDown(slot.getByRole("navigation", { name: "Work" }));
    fireEvent.keyDown(document.body, { key: "c", code: "KeyC" });
    fireEvent.keyDown(document.body, { key: "/", code: "Slash" });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(document.body);

    fireEvent.pointerDown(slot.getByRole("region", { name: "In progress" }));
    fireEvent.keyDown(document.body, { key: "c", code: "KeyC" });
    expect(
      await screen.findByRole("dialog", { name: /^New task/ }),
    ).toBeDefined();
  });

  it("shows no unnamed scope chip while a newly scoped ledger loads", async () => {
    let hold = false;

    const { slot } = setup({
      subPath: `work/all?project=${ATLAS}`,
      listWorkItems: (_read, real) => (hold ? new Promise(() => {}) : real()),
    });

    await ready(slot);
    expect(
      slot.getByRole("button", { name: "Remove Atlas scope" }),
    ).toBeDefined();
    hold = true;
    await act(async () => {
      slot.lifecycle.rerender(
        <RouteHarness subPath={`work/all?project=${BEACON}`} />,
      );
    });
    await settle();

    expect(slot.queryByRole("button", { name: /^Remove\s+scope$/ })).toBeNull();
    expect(
      slot.queryByRole("button", { name: "Remove Atlas scope" }),
    ).toBeNull();
  });

  it("opens the full task page with Cmd+Enter instead of the inspector", async () => {
    const { slot } = setup();
    await ready(slot);
    const slip = slipNamed(slot, "DLT-88");
    act(() => slip.focus());
    fireEvent.keyDown(slip, { key: "Enter", metaKey: true });
    await waitFor(() => expect(lastSubPath(slot)).toBe("task/DLT-88"));
  });

  it("renders 40 slips per lane and reveals 40 more on request", async () => {
    const live = WORK_ITEMS.filter((item) => item.stage === "live");

    const many = Array.from({ length: 45 }, (_, index) => {
      const source = live[index % live.length];

      if (!source) throw new Error("Missing Live fixture");

      return {
        ...source,
        id: `live-${String(index).padStart(3, "0")}`,
        key: `ATL-${900 + index}`,
        title: `Released change ${index + 1}`,
      };
    });

    const { slot } = setup({ items: many });
    await ready(slot);
    const lane = slot.getByRole("region", { name: "Deployed · 7 days" });
    expect(slipsIn(lane, "Deployed")).toHaveLength(40);
    const more = within(lane).getByRole("button", { name: "Show 40 more" });
    act(() => more.focus());
    fireEvent.click(more);
    expect(slipsIn(lane, "Deployed")).toHaveLength(45);
    expect(document.activeElement).toBe(slipsIn(lane, "Deployed")[40]);
    expect(
      within(lane).queryByRole("button", { name: "Show 40 more" }),
    ).toBeNull();
  });

  function manyLive(count: number) {
    const live = WORK_ITEMS.filter((item) => item.stage === "live");

    return Array.from({ length: count }, (_, index) => {
      const source = live[index % live.length];

      if (!source) throw new Error("Missing Live fixture");

      return {
        ...source,
        id: `live-${String(index).padStart(3, "0")}`,
        key: `ATL-${900 + index}`,
        title: `Released change ${index + 1}`,
      };
    });
  }

  it("returns to an expanded lane at the offset and search it was left with", async () => {
    const { slot } = setup({
      items: manyLive(45),
      savedPosition: {
        version: 1,
        search: "Released",
        left: 0,
        tops: { live: 1800 },
        stage: null,
        shown: { live: 80 },
        detail: 0,
      },
    });

    await ready(slot);
    const lane = slot.getByRole("region", { name: "Deployed · 7 days" });

    await waitFor(() => expect(slipsIn(lane, "Deployed")).toHaveLength(45));
    expect(
      within(lane).queryByRole("button", { name: "Show 40 more" }),
    ).toBeNull();
    expect(
      [...lane.querySelectorAll<HTMLElement>("*")].some(
        (element) => element.scrollTop === 1800,
      ),
    ).toBe(true);
    expect(slot.getByRole("searchbox")).toHaveProperty("value", "Released");
  });

  it("saves the expanded lanes with the position when the view is left", async () => {
    const { slot } = setup({ items: manyLive(45) });
    await ready(slot);
    const lane = slot.getByRole("region", { name: "Deployed · 7 days" });

    fireEvent.click(within(lane).getByRole("button", { name: "Show 40 more" }));
    slot.unmount();

    expect(slot.inspection.experimental_viewState.get("work")).toMatchObject({
      version: 1,
      shown: { live: 80 },
    });
  });

  it("reopens an item panel at the offset it was left with and saves it on leaving", async () => {
    const { slot } = setup({
      subPath: "work/all?item=ATL-311",
      savedPosition: {
        version: 1,
        search: "",
        left: 0,
        tops: {},
        stage: null,
        shown: {},
        detail: 240,
      },
    });

    await slot.findByRole("button", { name: "Close" });

    const panel = slot.container.querySelector<HTMLElement>(
      "[data-work-inspector-scroll]",
    );

    if (!panel) throw new Error("Missing item panel");
    expect(panel.scrollTop).toBe(240);

    panel.scrollTop = 410;
    fireEvent.scroll(panel);
    slot.unmount();

    expect(slot.inspection.experimental_viewState.get("work")).toMatchObject({
      detail: 410,
    });
  });

  const boardPosition = {
    version: 1,
    search: "",
    left: 0,
    tops: { in_progress: 600 },
    stage: null,
    shown: {},
    detail: 0,
  };

  function inProgressScroller(slot: RenderedSlot) {
    const lane = slot.getByRole("region", { name: "In progress" });

    const scroller = [lane, ...lane.querySelectorAll<HTMLElement>("*")].find(
      (element) => element.scrollTop === 600,
    );

    if (!scroller) throw new Error("Missing In progress lane at its offset");

    return scroller;
  }

  it("puts the board back where the entry left it when Back closes an item", async () => {
    const { slot } = setup({
      subPath: "work/all?item=ATL-311",
      savedPosition: boardPosition,
    });

    await ready(slot);
    const scroller = inProgressScroller(slot);

    scroller.scrollTop = 900;
    fireEvent.scroll(scroller);

    await act(async () => {
      slot.lifecycle.rerender(<RouteHarness subPath="work/all" />);
    });
    await settle();

    expect(scroller.scrollTop).toBe(600);
  });

  it("keeps the board where it was scrolled when the item panel is closed", async () => {
    const { slot } = setup({
      subPath: "work/all",
      savedPosition: boardPosition,
    });

    await ready(slot);
    fireEvent.click(slipNamed(slot, "ATL-311"));
    await followNavigation(slot);
    await slot.findByRole("button", { name: "Close" });
    const scroller = inProgressScroller(slot);

    scroller.scrollTop = 900;
    fireEvent.scroll(scroller);

    vi.spyOn(window.history, "back").mockImplementation(() => {
      slot.lifecycle.rerender(<RouteHarness subPath="work/all" />);
    });
    fireEvent.click(slot.getByRole("button", { name: "Close" }));
    await settle();

    await waitFor(() =>
      expect(slot.container.querySelector("[data-work-inspector]")).toBeNull(),
    );
    expect(scroller.scrollTop).toBe(900);
  });

  /** A pane from 640 to 1040 px wide shows an open item in place of the board or list. */
  function mediumPane() {
    return vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({
        width: 700,
        height: 600,
        top: 0,
        left: 0,
        right: 700,
        bottom: 600,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
  }

  it("keeps the board offset when an item covers the board, which then reports the top", async () => {
    const pane = mediumPane();

    try {
      const { slot } = setup({ subPath: "work/all" });

      await ready(slot);

      const scroller = slot
        .getByRole("region", { name: "In progress" })
        .querySelector<HTMLElement>(":scope > .overflow-y-auto");

      if (!scroller) throw new Error("Missing In progress lane scroller");

      scroller.scrollTop = 900;
      fireEvent.scroll(scroller);
      fireEvent.click(slipNamed(slot, "ATL-311"));
      await followNavigation(slot);
      await slot.findByRole("button", { name: "Close" });

      scroller.scrollTop = 0;
      fireEvent.scroll(scroller);

      vi.spyOn(window.history, "back").mockImplementation(() => {
        slot.lifecycle.rerender(<RouteHarness subPath="work/all" />);
      });
      fireEvent.click(slot.getByRole("button", { name: "Close" }));
      await settle();

      await waitFor(() =>
        expect(
          slot.container.querySelector("[data-work-inspector]"),
        ).toBeNull(),
      );
      expect(scroller.scrollTop).toBe(900);
    } finally {
      pane.mockRestore();
    }
  });

  it("keeps the list offset when an item covers the list, which then reports the top", async () => {
    const pane = mediumPane();

    try {
      const { slot } = setup({ subPath: "work/all?layout=list" });

      await ready(slot);

      const list =
        slot.container.querySelector<HTMLElement>("[data-work-list]");

      if (!list) throw new Error("Missing list");
      list.scrollTop = 300;
      fireEvent.scroll(list);

      await act(async () => {
        slot.lifecycle.rerender(
          <RouteHarness subPath="work/all?layout=list&item=ATL-311" />,
        );
      });
      await slot.findByRole("button", { name: "Close" });

      list.scrollTop = 0;
      fireEvent.scroll(list);

      await act(async () => {
        slot.lifecycle.rerender(
          <RouteHarness subPath="work/all?layout=list" />,
        );
      });
      await settle();

      expect(list.scrollTop).toBe(300);
    } finally {
      pane.mockRestore();
    }
  });

  it("reaches a saved item panel offset once the panel has grown tall enough", async () => {
    let limit = 100;
    let top = 0;

    const native = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "scrollTop",
    );

    if (!native) throw new Error("Missing native scrollTop");

    /** A browser never scrolls a panel past the content it has laid out. */
    Object.defineProperty(Element.prototype, "scrollTop", {
      configurable: true,
      get(this: Element) {
        return this.hasAttribute("data-work-inspector-scroll") ? top : 0;
      },
      set(this: Element, value: number) {
        if (this.hasAttribute("data-work-inspector-scroll"))
          top = Math.min(value, limit);
      },
    });

    try {
      const { slot } = setup({
        subPath: "work/all?item=ATL-311",
        savedPosition: { ...boardPosition, tops: {}, detail: 240 },
      });

      await slot.findByRole("button", { name: "Close" });
      await settle();
      expect(top).toBe(100);

      limit = 1000;
      await act(async () => {
        slot.lifecycle.rerender(
          <RouteHarness subPath="work/all?item=ATL-311" />,
        );
      });

      expect(top).toBe(240);
    } finally {
      Object.defineProperty(Element.prototype, "scrollTop", native);
    }
  });

  it("restores the search before the list offset, so a longer list is not clamped", async () => {
    const { slot } = setup({
      subPath: "work/all?layout=list&item=ATL-311",
      savedPosition: {
        version: 1,
        search: "",
        left: 0,
        tops: { list: 700 },
        stage: null,
        shown: {},
        detail: 0,
      },
    });

    await slot.findByRole("button", { name: "Close" });

    const rows = () =>
      slot.container.querySelectorAll("[data-work-list] [data-work-entry]");

    await waitFor(() => expect(rows().length).toBeGreaterThan(10));

    const list = slot.container.querySelector<HTMLElement>("[data-work-list]");

    if (!list) throw new Error("Missing list");
    expect(list.scrollTop).toBe(700);
    let top = 700;

    /** A browser never scrolls past the end of the rows it has laid out. */
    Object.defineProperty(list, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = Math.min(value, rows().length * 100);
      },
    });

    fireEvent.change(slot.getByRole("searchbox", { name: "Find work" }), {
      target: { value: "ATL-311" },
    });
    await waitFor(() => expect(rows().length).toBeLessThan(5));
    list.scrollTop = top;
    fireEvent.scroll(list);
    expect(list.scrollTop).toBeLessThan(700);

    await act(async () => {
      slot.lifecycle.rerender(<RouteHarness subPath="work/all?layout=list" />);
    });
    await settle();

    expect(slot.getByRole("searchbox")).toHaveProperty("value", "");
    expect(list.scrollTop).toBe(700);
  });

  it("caps a search at the length it saves, so Back restores the same query", async () => {
    const { slot } = setup();
    await ready(slot);
    const box = slot.getByRole("searchbox", { name: "Find work" });

    expect(box).toHaveProperty("maxLength", 500);
    fireEvent.change(box, { target: { value: "x".repeat(600) } });
    await settle();
    expect(box).toHaveProperty("value", "x".repeat(500));
    slot.unmount();

    expect(slot.inspection.experimental_viewState.get("work")).toMatchObject({
      search: "x".repeat(500),
    });
  });

  it("saves every lane's offset and expansion on a very large board", async () => {
    const lanes = Object.fromEntries(
      Array.from({ length: 300 }, (_, index) => [
        `01HZZZZZZZZZZZZZZZZZZZZ${String(index).padStart(3, "0")}|in_progress`,
        1200 + index,
      ]),
    );

    const position = {
      version: 1,
      search: "x".repeat(500),
      left: 40,
      tops: lanes,
      stage: null,
      shown: lanes,
      detail: 0,
    };

    expect(JSON.stringify(position).length).toBeGreaterThan(4_096);
    const { slot } = setup({ savedPosition: position });

    await slot.findByRole("searchbox", { name: "Find work" });
    await settle();
    slot.unmount();

    expect(slot.inspection.experimental_viewState.get("work")).toEqual(
      position,
    );
  });

  it("keeps the saved position when the view is left before its items load", async () => {
    const { slot } = setup({
      savedPosition: boardPosition,
      listWorkItems: () => new Promise(() => {}),
    });

    await slot.findByRole("searchbox", { name: "Find work" });
    await settle();
    slot.unmount();

    expect(slot.inspection.experimental_viewState.get("work")).toEqual(
      boardPosition,
    );
  });

  it("saves density per view and starts from the old device-wide sort", async () => {
    window.localStorage.setItem("tasks:work-sort", "recent");
    const { slot } = setup();
    await ready(slot);
    fireEvent.click(slot.getByRole("button", { name: "Display" }));
    const display = await screen.findByRole("dialog");
    fireEvent.click(within(display).getByRole("radio", { name: "Compact" }));
    expect(
      JSON.parse(
        window.localStorage.getItem("tasks:work-view-preferences") ?? "{}",
      ).views.all,
    ).toMatchObject({ density: "compact", sort: "recent" });
    expect(
      within(display)
        .getByRole("radio", { name: "Recent activity" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
});

describe("Work board states", () => {
  it("shows stage names without counts and a busy status while loading", async () => {
    const { slot } = setup({ listWorkItems: () => new Promise(() => {}) });
    expect(
      await slot.findByRole("region", { name: "In progress" }),
    ).toBeDefined();
    expect(slot.getByRole("status", { name: "" }).textContent).toBe(
      "Loading work",
    );
    expect(
      slot.container.querySelector('[data-work-board] [aria-busy="true"]'),
    ).not.toBeNull();
    expect(slot.getByRole("group", { name: "In progress" })).toBeDefined();
    expect(slot.queryByRole("group", { name: /items$/ })).toBeNull();
    expect(slot.queryByText(/^\d+ items$/)).toBeNull();
  });

  it("says nothing is in flight when the scope is empty", async () => {
    const { slot } = setup({ items: [] });
    expect(await slot.findByText("Nothing in flight")).toBeDefined();
    expect(slot.getAllByRole("button", { name: "New item" })).toHaveLength(2);
    expect(
      slot.getAllByRole("button", { name: "3 hidden stages" }),
    ).toHaveLength(1);
  });

  it("says no items match a search and clears it", async () => {
    const { slot } = setup();
    await ready(slot);
    fireEvent.change(slot.getByRole("searchbox", { name: "Find work" }), {
      target: { value: "no such item" },
    });
    expect(await slot.findByText("No items match")).toBeDefined();
    expect(slot.getByText("0 of 35 items")).toBeDefined();
    fireEvent.click(slot.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(slot.queryByText("No items match")).toBeNull());
    expect(
      slipsIn(slot.getByRole("region", { name: "In progress" }), "In progress"),
    ).toHaveLength(6);
  });

  it("recovers a first load error with Try again", async () => {
    const { slot, state } = setup({
      listWorkItems: (read, real) => {
        if (read === 1) throw new Error(LOAD_ERROR);

        return real();
      },
    });

    const alert = await slot.findByRole("alert");
    expect(within(alert).getByText("Couldn't load Work")).toBeDefined();
    expect(within(alert).getByText(new RegExp(LOAD_ERROR))).toBeDefined();
    expect(slot.queryByText("0 items")).toBeNull();
    expect(slot.getByRole("group", { name: "In progress" })).toBeDefined();
    const reads = state.reads;
    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(state.reads).toBeGreaterThan(reads));
    await ready(slot);
    expect(slot.queryByText("Couldn't load Work")).toBeNull();
  });

  it("keeps the board and adds a refresh notice when a later read fails", async () => {
    const { slot } = setup({
      listWorkItems: (read, real) => {
        if (read === 1) return real();
        throw new Error(LOAD_ERROR);
      },
    });

    await ready(slot);
    await slot.behavior.emitRealtime("work:changed", {
      taskIds: [WORK_ITEMS[0]?.id],
    });
    const alert = await slot.findByRole("alert");
    expect(alert.textContent).toContain("Couldn't refresh Work.");
    expect(
      within(alert).getByRole("button", { name: "Try again" }),
    ).toBeDefined();
    expect(
      slipsIn(slot.getByRole("region", { name: "In progress" }), "In progress"),
    ).toHaveLength(6);
  });
});

describe("progressive Work sections", () => {
  it.each(["workSession", "workSummary", "getWorkItem"] as const)(
    "shows the board while %s is held",
    async (method) => {
      const { slot } = setup({
        subPath: "work/all?item=ATL-311",
        [method]: () => new Promise(() => {}),
      });

      await ready(slot);
      expect(slot.getByRole("region", { name: "In progress" })).toBeDefined();
      expect(
        slot.getAllByRole("button", { name: /^[A-Z]+-\d+, / }).length,
      ).toBeGreaterThan(0);
      expect(
        slot.getByRole("status", {
          name: `Loading ${method === "workSession" ? "session" : method === "workSummary" ? "summary" : "item"}`,
        }),
      ).toBeDefined();
    },
  );

  it.each(["workSession", "workSummary", "getWorkItem"] as const)(
    "keeps the board and retries a failed %s section",
    async (method) => {
      let fail = true;
      const message = `${method} failed [request-123]`;

      const { slot } = setup({
        subPath: "work/all?item=ATL-311",
        [method]: () => {
          if (fail) throw new Error(message);

          return method === "workSession"
            ? WORK_SESSION
            : method === "workSummary"
              ? WORK_SUMMARY
              : { item: WORK_DETAIL };
        },
      });

      await ready(slot);

      const alert = (await slot.findAllByRole("alert")).find(
        (entry) =>
          entry.textContent?.includes(message) &&
          entry.closest("[data-work-sidebar]") === null,
      );

      expect(alert).toBeDefined();

      if (!alert) throw new Error("Missing section error");
      expect(
        slot.getAllByRole("button", { name: /^[A-Z]+-\d+, / }).length,
      ).toBeGreaterThan(0);
      fail = false;
      fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
      await waitFor(() => expect(alert.isConnected).toBe(false));
    },
  );

  it("keeps known item controls when a detail refresh fails", async () => {
    let fail = false;

    const { slot } = setup({
      subPath: "work/all?item=ATL-311",
      getWorkItem: () => {
        if (fail) throw new Error("Item refresh failed [detail-123]");

        return { item: WORK_DETAIL };
      },
    });

    await ready(slot);
    expect(await slot.findByRole("button", { name: "Close" })).toBeDefined();
    fail = true;
    await slot.behavior.emitRealtime("work:changed", {});
    await slot.findByText("Item refresh failed [detail-123]");
    expect(slot.getByRole("button", { name: "Close" })).toBeDefined();
    expect(slot.getByRole("region", { name: "In progress" })).toBeDefined();
  });

  it("does not show the previous project's items while its replacement ledger is held", async () => {
    let hold = false;

    const { slot } = setup({
      listWorkItems: (_read, real) => (hold ? new Promise(() => {}) : real()),
    });

    await ready(slot);
    hold = true;
    await act(async () =>
      slot.lifecycle.rerender(
        <RouteHarness subPath={`work/all?project=${BEACON}`} />,
      ),
    );
    expect(slot.queryAllByRole("button", { name: /^ATL-\d+, / })).toHaveLength(
      0,
    );
  });
});

it("opens the public check preview for a private investigation without approving it", async () => {
  const head = "b".repeat(40);
  const revision = "a".repeat(64);

  const { slot } = setup({
    subPath: "work/all?finding=" + head + "." + revision,
    projectScope: { projectId: "proj_atl" },
    publication: true,
    finding: { head, revision },
  });

  const lint = await screen.findByRole("checkbox", { name: "Lint failure" });
  expect(lint).toHaveProperty("checked", true);
  expect(screen.getByRole("checkbox", { name: "Unrelated" })).toHaveProperty(
    "checked",
    false,
  );
  expect(screen.getByLabelText("Title")).toHaveProperty("value", "");
  expect(screen.queryByLabelText("Summary")).toBeNull();
  fireEvent.change(screen.getByLabelText("Title"), {
    target: { value: "Investigate lint" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  await waitFor(() =>
    expect(
      slot.inspection.rpcCalls.find((c) => c.method === "workReview")?.input,
    ).toMatchObject({
      appProjectId: "proj_atl",
      projectId: ATLAS,
      action: {
        kind: "create",
        title: "Investigate lint",
        summary: null,
        source: {
          kind: "finding",
          head,
          epoch: 1,
          watchId: "watch",
          selected: [revision],
        },
      },
    }),
  );
  expect(slot.inspection.rpcCalls.some((c) => c.method === "workAccept")).toBe(
    false,
  );
});

it("clears optional publication fields, reviews only a link and resets the destination when scope changes", async () => {
  const projectScope = { projectId: "proj_atl" };
  const { slot } = setup({ projectScope, publication: true });
  fireEvent.click(
    await screen.findByRole("button", { name: "Review a summary" }),
  );
  await screen.findByRole("option", { name: "Atlas (ATL)" });

  const change = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });

  change("Work project", ATLAS);
  change("Title", "Private title");
  change("Assignee", WORK_SESSION.members[0]!.userId);
  fireEvent.click(screen.getByLabelText("Include summary"));
  change("Summary", "Private report");
  change("Reference for the team", "Test failure");
  change("Change", "link");
  expect(screen.queryByLabelText("Assignee")).toBeNull();
  await screen.findByRole("option", { name: /ATL-1 · Test task/ });
  change("Work item", makeTask().id);
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  await screen.findByRole("button", { name: "Link to ATL-1" });
  const sent = slot.inspection.rpcCalls.find((c) => c.method === "workReview");
  expect(sent?.input).toEqual({
    appProjectId: "proj_atl",
    projectId: ATLAS,
    action: {
      kind: "link",
      taskId: makeTask().id,
      source: { kind: "manual", reference: "Test failure" },
    },
  });
  expect(screen.getByText(/Running attempts · 1/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  change("Change", "create");
  expect(
    (screen.getByLabelText("Include summary") as HTMLInputElement).checked,
  ).toBe(false);
  expect((screen.getByLabelText("Assignee") as HTMLSelectElement).value).toBe(
    "",
  );
  projectScope.projectId = "proj_bcn";
  await act(async () => slot.lifecycle.rerender(<RouteHarness subPath="" />));
  expect(
    (screen.getByLabelText("Work project") as HTMLSelectElement).value,
  ).toBe("");
  expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe(
    "Private title",
  );
  fireEvent.click(screen.getByRole("button", { name: "Keep private" }));
  expect(slot.inspection.rpcCalls.some((c) => c.method === "workAccept")).toBe(
    false,
  );
});

it.each(["link", "takeover"])(
  "reviews a %s with a running attempt before the decision",
  async (mode) => {
    const { slot } = setup({
      projectScope: { projectId: "proj_atl" },
      publication: true,
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Review a summary" }),
    );
    await screen.findByRole("option", { name: "Atlas (ATL)" });

    const change = (name: string, value: string) =>
      fireEvent.change(screen.getByLabelText(name), { target: { value } });

    change("Work project", ATLAS);
    change("Change", mode);
    await screen.findByRole("option", { name: /ATL-1 · Test task/ });
    change("Work item", makeTask().id);

    if (mode === "link") change("Reference for the team", "Test failure");
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    await screen.findByText(/Running attempts · 1/);

    if (mode === "takeover") {
      expect(
        screen.getByRole("button", { name: "Take over ATL-1" }),
      ).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(
        slot.inspection.rpcCalls.some((c) => c.method === "workAccept"),
      ).toBe(false);
    } else {
      fireEvent.click(screen.getByRole("button", { name: "Link to ATL-1" }));
      expect(await screen.findByText(/Reference linked/)).toBeTruthy();
      expect(
        slot.inspection.rpcCalls.filter((c) => c.method === "workAccept"),
      ).toHaveLength(1);
    }
  },
);

it("keeps a rejected draft, labels the invalid field and requires another comparison after an edit", async () => {
  const { slot } = setup({
    projectScope: { projectId: "proj_atl" },
    publication: true,
    acceptPublication() {
      throw new Error("Item changed");
    },
  });

  const trigger = await screen.findByRole("button", {
    name: "Review a summary",
  });

  trigger.focus();
  fireEvent.click(trigger);
  await screen.findByRole("option", { name: "Atlas (ATL)" });

  const change = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });

  change("Work project", ATLAS);
  change("Change", "link");
  await screen.findByRole("option", { name: /ATL-1 · Test task/ });
  change("Work item", makeTask().id);
  const input = screen.getByLabelText("Reference for the team");
  fireEvent.change(input, { target: { value: "thr_private" } });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  expect(await screen.findByText(/Remove chat IDs/)).toBeTruthy();
  expect(document.activeElement).toBe(input);
  expect(slot.inspection.rpcCalls.some((c) => c.method === "workReview")).toBe(
    false,
  );
  fireEvent.input(input, { target: { value: "Check attempt 3" } });
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  const accept = await screen.findByRole("button", { name: "Link to ATL-1" });
  expect(document.activeElement?.textContent).toBe("Link to ATL-1");
  fireEvent.click(accept);
  expect(await screen.findByText(/Compare the current values/)).toBeTruthy();
  expect(
    (screen.getByLabelText("Reference for the team") as HTMLInputElement).value,
  ).toBe("Check attempt 3");
  expect(screen.queryByRole("button", { name: "Link to ATL-1" })).toBeNull();
  fireEvent.keyDown(screen.getByLabelText("Reference for the team"), {
    key: "Escape",
  });
  await waitFor(() => expect(document.activeElement).toBe(trigger));
  expect(
    slot.inspection.rpcCalls.filter((c) => c.method === "workAccept"),
  ).toHaveLength(1);
});

it("recovers a minimized unknown Work result by receipt without sending twice", async () => {
  const view = { projectScope: { projectId: "proj_atl" }, publication: true };

  const lost = () => {
    throw new Error("Connection interrupted");
  };

  const { slot } = setup({ ...view, acceptPublication: lost, receipt: lost });
  fireEvent.click(
    await screen.findByRole("button", { name: "Review a summary" }),
  );
  await screen.findByRole("option", { name: "Atlas (ATL)" });

  const change = (name: string, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });

  change("Work project", ATLAS);
  change("Change", "link");
  await screen.findByRole("option", { name: /ATL-1 · Test task/ });
  change("Work item", makeTask().id);
  change("Reference for the team", "Test failure");
  fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
  fireEvent.click(await screen.findByRole("button", { name: "Link to ATL-1" }));

  const reconcile = await screen.findByRole("button", {
    name: "Reconcile this request",
  });

  fireEvent.keyDown(reconcile, { key: "Escape" });
  await screen.findByRole("button", { name: "Check pending change" });

  const [send] = slot.inspection.rpcCalls.filter(
    (c) => c.method === "workAccept",
  );

  const request = String(rpcInput(send!.input).request);
  expect(slot.inspection.experimental_viewState.get("work-review")).toBe(
    request,
  );
  slot.unmount();

  const recovered = setup({
    ...view,
    savedReview: request,
    receipt: () => ({
      state: "complete",
      result: {
        key: "ATL-1",
        taskId: makeTask().id,
        action: "link",
        generation: 2,
      },
    }),
  });

  expect(await screen.findByText(/Reference linked/)).toBeTruthy();
  expect(
    recovered.slot.inspection.rpcCalls
      .filter((c) => c.method === "workReceipt")
      .map((c) => c.input),
  ).toEqual([{ request, restore: true }]);
  expect(
    recovered.slot.inspection.rpcCalls.some((c) => c.method === "workAccept"),
  ).toBe(false);
});

it.each([true, false])(
  "keeps decisions explicit when closing a linked review (outstanding %s)",
  async (blocked) => {
    const item = {
      ...WORK_DETAIL,
      projectId: ATLAS,
      appProjectId: "proj_atl",
      responsibility: {
        bot: "Reviewer",
        pending: false,
        proposal: null,
        human: null,
        resume: null,
        history: [],
      },
      outstandingReviews: blocked
        ? [{ id: "w1", label: "Wait for the current worker.", threadId: null }]
        : [],
    };

    const { slot, state } = setup({
      subPath: "work/all?item=" + item.key,
      publication: true,
      getWorkItem: () => ({ item }),
    });

    const trigger = await screen.findByRole("button", {
      name: /Review closure/,
    });

    fireEvent.click(trigger);

    const confirm = () =>
      screen.getByRole("button", { name: "Close after settlement" });

    expect(confirm().hasAttribute("disabled")).toBe(blocked);
    fireEvent.click(screen.getByText("Keep open"));
    expect(state.updates).toEqual([]);
    fireEvent.click(trigger);

    if (blocked) {
      fireEvent.click(screen.getByRole("button", { name: "Take over" }));
      await screen.findByText(/Running attempts · 1/);
      expect(
        slot.inspection.rpcCalls.filter((c) => c.method === "workReview"),
      ).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(
        slot.inspection.rpcCalls.some((c) => c.method === "workAccept"),
      ).toBe(false);
      expect(state.updates).toEqual([]);
    } else {
      fireEvent.click(confirm());
      await waitFor(() =>
        expect(state.updates).toEqual([{ taskId: item.id, status: "done" }]),
      );
    }
  },
);

it("opens the owner’s private Linear review from the opaque connector receipt without publishing", async () => {
  const request = "fdc592d8-25aa-4456-8009-c779040966f1";
  let allowed = true;

  const { slot } = setup({
    linearAccess: () => allowed,
    subPath: "work/all?linear=" + request,
    projectScope: { projectId: "proj_atl" },
    publication: true,
  });

  expect(await screen.findByText("Doing → Review")).toBeTruthy();
  expect(screen.getByText(/Possible match · ATL-1/)).toBeTruthy();
  const calls = slot.inspection.rpcCalls;
  expect(calls.find((c) => c.method === "workLinear")?.input).toEqual({
    request,
  });
  expect(
    calls.some((c) => c.method === "workAccept" || c.method === "workReview"),
  ).toBe(false);
  allowed = false;
  fireEvent.click(
    screen.getByRole("button", { name: "Refresh Linear access" }),
  );
  expect(screen.queryByText("Doing → Review")).toBeNull();
  await screen.findByText(/The issue or its access changed/);
  expect(screen.queryByText(/Possible match · ATL-1/)).toBeNull();
});

it("does not fetch Linear evidence for members viewing a copied link", async () => {
  const { slot } = setup({
    subPath: "work/all?linear=fdc592d8-25aa-4456-8009-c779040966f1",
    session: MEMBER_SESSION,
  });

  await ready(slot);
  expect(slot.inspection.rpcCalls.some((c) => c.method === "workLinear")).toBe(
    false,
  );
});
