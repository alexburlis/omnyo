// @vitest-environment jsdom

import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type { ExperimentalPluginRpcCallerUser } from "@omnyo/plugin-sdk";
import {
  loadPluginApp,
  renderSlot,
  type RenderedSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { afterEach, describe, expect, it } from "vitest";
import type { Project, TaskThread } from "../shared/contract";
import { ALL_RPC_ACCESS } from "../access/rules";
import {
  OWNER,
  PRIYA,
  makeTask,
  makeWorkSession,
  rpcInput,
  withTasksTooltipProvider,
} from "../test-fixtures";

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (!Element.prototype.scrollIntoView)
  Element.prototype.scrollIntoView = () => {};

if (!window.matchMedia) {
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
}

await loadPluginApp(() => import("../app"));

const [
  { TasksNavigationPanel },
  { PropertiesRail },
  { ThreadsSection },
  { ManagePanel },
  { BoardView },
  { ListView },
  { TaskEmbedPanel },
  { TasksSidebarAccessory },
  { TasksRefreshProvider },
  { useWorkSession },
] = await Promise.all([
  import("../shell/navigation-panel"),
  import("./detail/rail"),
  import("./detail/threads"),
  import("./manage/manage-panel"),
  import("./board"),
  import("./list"),
  import("./embed"),
  import("../shell/sidebar-accessory"),
  import("../shell/refresh"),
  import("../shell/data"),
]);

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

const PROJECT: Project = {
  id: "01HZZZZZZZZZZZZZZZZZZZZZP1",
  name: "Shared project",
  prefix: "TSK",
  nextTaskNumber: 2,
  color: "blue",
  folderId: null,
  linkedAppProjectId: null,
  createdAt: "2026-12-05T12:00:00.000Z",
};

const TASK = makeTask({
  title: "Shared member work",
  projectId: PROJECT.id,
  key: "TSK-1",
  status: "in_progress",
  ownerUserId: PRIYA.userId,
  creatorUserId: PRIYA.userId,
});

const LABEL = {
  id: "01HZZZZZZZZZZZZZZZZZZZZZL1",
  projectId: PROJECT.id,
  name: "Shared label",
  color: "blue",
};

function thread(
  ownerUserId: string,
  suffix: "1" | "2",
  title: string,
): TaskThread {
  return {
    id: `01HZZZZZZZZZZZZZZZZZZZZZR${suffix}`,
    taskId: TASK.id,
    threadId: `thr_${suffix}`,
    presetName: "Linked",
    title,
    liveStatus: "working",
    ownerUserId,
    providerId: "codex",
    branchName: null,
    branchSeenAt: null,
    statusReportedAt: "2026-12-05T12:00:00.000Z",
    attachedAt: "2026-12-05T12:00:00.000Z",
    updatedAt: "2026-12-05T12:00:00.000Z",
  };
}

const THREADS = [
  thread(PRIYA.userId, "1", "Member chat"),
  thread(OWNER.userId, "2", "Owner chat"),
];

const SURFACES = [
  "navigation",
  "detail rail",
  "detail threads",
  "manage",
  "board",
  "list",
  "embed",
  "sidebar accessory",
] as const;

type Surface = (typeof SURFACES)[number];

const OWNER_METHODS = new Set(
  Object.entries(ALL_RPC_ACCESS)
    .filter(([, rule]) => rule === "owner")
    .map(([method]) => method),
);

function rpcFor(user: ExperimentalPluginRpcCallerUser) {
  const rpc: Record<string, (input?: unknown) => unknown> = {
    workSession: () => makeWorkSession(user),
    listProjects: () => ({ projects: [PROJECT] }),
    listFolders: () => ({ folders: [] }),
    listPresets: () => ({ presets: [] }),
    listMachines: () => ({ machines: [] }),
    listAppProjects: () => ({ appProjects: [] }),
    searchThreads: () => ({ threads: [] }),
    sidebarSummary: () => ({
      projects: [{ projectId: PROJECT.id, taskCount: 1, activeAgentCount: 1 }],
    }),
    sidebarOpenTaskCount: () => ({ openTaskCount: 1 }),
    getTaskByKey: () => ({ task: TASK }),
    getTask: () => ({ task: TASK }),
    listTasks: (input) => ({
      tasks: input && rpcInput(input).parentTaskId ? [] : [TASK],
      nextCursor: null,
    }),
    listLabels: () => ({ labels: [LABEL] }),
    listAttachments: () => ({ attachments: [] }),
    listTaskThreads: () => ({ taskThreads: THREADS }),
    listTaskPullRequests: () => ({
      pullRequests: [],
      unavailableThreadIds: [],
      stored: [],
    }),
    listComments: () => ({ comments: [] }),
  };

  if (user.role === "member") {
    for (const method of OWNER_METHODS) {
      rpc[method] = () => {
        throw new Error(`Member rendered owner-only RPC ${method}`);
      };
    }
  }

  return rpc;
}

function SessionProbe() {
  const session = useWorkSession();

  return (
    <output aria-label="Verified fixture user">
      {session.data?.currentUser.userId ?? "loading"}
    </output>
  );
}

function SurfaceHarness({ surface }: { surface: Surface }) {
  let content;

  switch (surface) {
    case "navigation":
      content = <TasksNavigationPanel subPath={PROJECT.id} />;
      break;
    case "detail rail":
      content = (
        <PropertiesRail
          task={TASK}
          project={PROJECT}
          projects={[PROJECT]}
          labels={[LABEL]}
          threads={THREADS}
          presets={[]}
          onUpdate={() => undefined}
          onMoveToProject={() => undefined}
          onError={() => undefined}
        />
      );
      break;
    case "detail threads":
      content = (
        <ThreadsSection
          threads={THREADS}
          pullRequests={[]}
          unavailableThreadIds={[]}
          onDetach={() => undefined}
          onOpenThread={() => undefined}
          onError={() => undefined}
        />
      );
      break;
    case "manage":
      content = <ManagePanel />;
      break;
    case "board":
      content = <BoardView projectId={PROJECT.id} />;
      break;
    case "list":
      content = <ListView projectId={PROJECT.id} />;
      break;
    case "embed":
      content = (
        <TaskEmbedPanel threadId="thr_context" params={{ taskKey: TASK.key }} />
      );
      break;
    case "sidebar accessory":
      content = <TasksSidebarAccessory />;
      break;
  }

  return (
    <TasksRefreshProvider>
      <SessionProbe />
      {content}
    </TasksRefreshProvider>
  );
}

function ownerCalls(slot: RenderedSlot) {
  return slot.inspection.rpcCalls.filter(({ method }) =>
    OWNER_METHODS.has(method),
  );
}

async function settled(
  slot: RenderedSlot,
  user: ExperimentalPluginRpcCallerUser,
  surface: Surface,
) {
  await waitFor(() =>
    expect(slot.getByLabelText("Verified fixture user").textContent).toBe(
      user.userId,
    ),
  );

  switch (surface) {
    case "navigation":
      await slot.findByText(PROJECT.name);
      break;
    case "detail rail":
      await slot.findByLabelText("Task properties");
      break;
    case "detail threads":
      await slot.findByText("Member chat");
      break;
    case "manage":
      await slot.findByRole("tab", { name: "Labels" });
      break;
    case "board":
    case "list":
    case "embed":
      await slot.findByText(TASK.title);
      break;
    case "sidebar accessory":
      await slot.findByText("1");
      break;
  }

  await act(async () => {
    await Promise.resolve();
  });
}

describe("member-safe existing Tasks surfaces", () => {
  it.each(SURFACES)(
    "renders %s for a member without owner RPCs initially or after live invalidation",
    async (surface) => {
      const slot = renderSlot(
        withTasksTooltipProvider({ component: SurfaceHarness }),
        { surface },
        { rpc: rpcFor(PRIYA) },
      );

      await settled(slot, PRIYA, surface);
      expect(ownerCalls(slot)).toEqual([]);
      expect(slot.queryByText("New project")).toBeNull();
      expect(slot.queryByText("New preset")).toBeNull();
      expect(
        slot.queryAllByRole("button", { name: "Add an agent preset" }),
      ).toEqual([]);
      expect(slot.queryAllByRole("button", { name: /Attach files/i })).toEqual(
        [],
      );
      expect(slot.queryByRole("tab", { name: "Presets" })).toBeNull();
      expect(slot.queryByRole("tab", { name: "Folders" })).toBeNull();
      expect(
        slot.queryByRole("button", { name: "Edit label Shared label" }),
      ).toBeNull();
      expect(
        slot.queryByRole("button", { name: "Delete label Shared label" }),
      ).toBeNull();

      await slot.behavior.emitRealtime("projects:changed", {
        projectId: PROJECT.id,
      });
      await slot.behavior.emitRealtime("work:changed", { taskIds: [TASK.id] });
      await act(async () => {
        await Promise.resolve();
      });
      expect(ownerCalls(slot)).toEqual([]);
    },
  );

  it.each(SURFACES)(
    "keeps %s usable for the owner with its administrative controls",
    async (surface) => {
      const slot = renderSlot(
        withTasksTooltipProvider({ component: SurfaceHarness }),
        { surface },
        { rpc: rpcFor(OWNER) },
      );

      await settled(slot, OWNER, surface);

      switch (surface) {
        case "navigation":
          expect(await slot.findByText("New project")).toBeDefined();
          expect(slot.getByText("New preset")).toBeDefined();
          break;
        case "detail rail":
        case "embed":
          await waitFor(() =>
            expect(
              slot.getAllByRole("button", { name: "Add an agent preset" })
                .length,
            ).toBeGreaterThan(0),
          );

          if (surface === "detail rail") {
            expect(
              slot.inspection.rpcCalls.some(
                ({ method }) => method === "listAppProjects",
              ),
            ).toBe(true);
          } else {
            expect(
              slot.getAllByRole("button", { name: /Attach files/i }).length,
            ).toBeGreaterThan(0);
          }

          break;
        case "detail threads":
          expect(
            slot.getByRole("button", { name: "Detach Owner chat" }),
          ).toBeDefined();
          break;
        case "manage":
          expect(slot.getByRole("tab", { name: "Presets" })).toBeDefined();
          expect(slot.getByRole("tab", { name: "Folders" })).toBeDefined();
          expect(
            await slot.findByRole("button", {
              name: "Edit label Shared label",
            }),
          ).toBeDefined();
          break;
        case "board":
        case "list":
          expect(slot.getByText(TASK.title)).toBeDefined();
          break;
        case "sidebar accessory":
          expect(slot.getByText("1")).toBeDefined();
          break;
      }
    },
  );

  it("lets a member open and detach only their own linked chats", async () => {
    const opened: string[] = [];

    function ChatHarness() {
      return (
        <TasksRefreshProvider>
          <SessionProbe />
          <ThreadsSection
            threads={THREADS}
            pullRequests={[]}
            unavailableThreadIds={[]}
            onDetach={() => undefined}
            onOpenThread={(threadId) => opened.push(threadId)}
            onError={() => undefined}
          />
        </TasksRefreshProvider>
      );
    }

    const slot = renderSlot(
      withTasksTooltipProvider({ component: ChatHarness }),
      {},
      { rpc: rpcFor(PRIYA) },
    );

    await settled(slot, PRIYA, "detail threads");
    const buttons = slot.getAllByRole("button", { name: "Open chat" });
    expect(buttons).toHaveLength(2);
    expect(buttons[0]?.hasAttribute("disabled")).toBe(false);
    expect(buttons[1]?.hasAttribute("disabled")).toBe(true);
    const hint = slot.getByLabelText("Only Alex can open this chat");
    expect(hint.getAttribute("tabindex")).toBe("0");
    fireEvent.keyDown(document, { key: "Tab" });
    await act(async () => {
      hint.focus();
    });
    expect(document.activeElement).toBe(hint);
    fireEvent.blur(hint);

    if (!buttons[0] || !buttons[1])
      throw new Error("Expected both linked chats");
    fireEvent.click(buttons[0]);
    fireEvent.click(buttons[1]);
    expect(opened).toEqual(["thr_1"]);
    expect(
      slot.getByRole("button", { name: "Detach Member chat" }),
    ).toBeDefined();
    expect(
      slot.queryByRole("button", { name: "Detach Owner chat" }),
    ).toBeNull();
    expect(ownerCalls(slot)).toEqual([]);
  });
});
