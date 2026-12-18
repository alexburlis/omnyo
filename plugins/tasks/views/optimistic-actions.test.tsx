// @vitest-environment jsdom

import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import {
  makeTask,
  makeWorkSession,
  withTasksTooltipProvider,
} from "../test-fixtures.js";

const toastSpies = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
}));

vi.mock("sonner", () => ({
  toast: toastSpies,
}));

vi.mock("../editor/tasks-editor.js", () => ({
  TasksEditor: (props: {
    value: string;
    variant?: string;
    onChange: (value: string) => void;
    onSubmit?: () => void;
  }) => (
    <textarea
      aria-label={props.variant === "doc" ? "Task description" : "Comment body"}
      value={props.value}
      onChange={(event) => props.onChange(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !props.onSubmit) return;
        event.preventDefault();
        props.onSubmit();
      }}
    />
  ),
}));

if (!globalThis.ResizeObserver) {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (!Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

if (!window.matchMedia) {
  window.matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
}

const app = await loadPluginApp(() => import("../app"));

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  toastSpies.success.mockClear();
  toastSpies.error.mockClear();
});

const PROJECT_ID = "01HZZZZZZZZZZZZZZZZZZZZZP1";

const TASK_ID = "01HZZZZZZZZZZZZZZZZZZZZZT1";

const FOLDER_ID = "01HZZZZZZZZZZZZZZZZZZZZZF1";

const LABEL_ID = "01HZZZZZZZZZZZZZZZZZZZZZL1";

const PRESET_ID = "01HZZZZZZZZZZZZZZZZZZZZZS1";

const project = {
  id: PROJECT_ID,
  name: "Tasks Plugin",
  prefix: "TSK",
  nextTaskNumber: 5,
  color: "blue",
  folderId: null,
  linkedAppProjectId: null,
  createdAt: "2026-07-15T00:00:00.000Z",
};

const baseTask = makeTask({
  id: TASK_ID,
  projectId: PROJECT_ID,
  number: 1,
  key: "TSK-1",
  title: "Ship optimistic actions",
  status: "todo",
  position: 1,
});

function baseDetailRpc(overrides: Record<string, unknown> = {}) {
  return {
    workSession: () => makeWorkSession(),
    listProjects: () => ({ projects: [project] }),
    listFolders: () => ({ folders: [] }),
    listPresets: () => ({ presets: [] }),
    listLabels: () => ({ labels: [] }),
    listAppProjects: () => ({ appProjects: [] }),
    sidebarSummary: () => ({ projects: [] }),
    listTasks: () => ({ tasks: [], nextCursor: null }),
    getTaskByKey: () => ({ task: baseTask }),
    listAttachments: () => ({ attachments: [] }),
    listTaskThreads: () => ({ taskThreads: [] }),
    listTaskPullRequests: () => ({
      pullRequests: [],
      unavailableThreadIds: [],
    }),
    listComments: () => ({ comments: [] }),
    ...overrides,
  };
}

describe("Tasks optimistic actions", () => {
  it("shows a proposed destination in both project pickers until a task move fails", async () => {
    const target = {
      ...project,
      id: "01HZZZZZZZZZZZZZZZZZZZZZP2",
      name: "Website",
      prefix: "WEB",
    };

    let reject!: (reason: Error) => void;

    const moveTaskToProject = vi.fn(
      () =>
        new Promise((_resolve, refuse) => {
          reject = refuse;
        }),
    );

    renderSlot(
      withTasksTooltipProvider(app.navPanels[0]!),
      { subPath: "task/TSK-1" },
      {
        rpc: baseDetailRpc({
          listProjects: () => ({ projects: [project, target] }),
          moveTaskToProject,
        }),
      },
    );

    const menus = () =>
      screen.getAllByRole("button", { name: "Move to project" });

    await screen.findByText("Ship optimistic actions");
    fireEvent.click(menus()[0]!);
    fireEvent.click(await screen.findByRole("option", { name: /Website/ }));
    expect(menus()).toHaveLength(2);

    for (const button of menus()) {
      expect(button.textContent).toContain("Website");
      expect(button.getAttribute("aria-busy")).toBe("true");
      expect(button.hasAttribute("disabled")).toBe(true);
    }

    expect(moveTaskToProject).toHaveBeenCalledOnce();
    reject(new Error("Cannot move this task"));
    await waitFor(() =>
      expect(toastSpies.error).toHaveBeenCalledWith("Cannot move this task"),
    );

    for (const button of menus()) {
      expect(button.textContent).toContain("Tasks Plugin");
      expect(button.hasAttribute("disabled")).toBe(false);
    }
  });

  it("optimistically creates a subtask, removes an attachment, detaches a thread, and posts a comment, rolling back on failure", async () => {
    let rejectSubtask: ((reason?: unknown) => void) | undefined;
    let rejectAttachment: ((reason?: unknown) => void) | undefined;
    let rejectDetach: ((reason?: unknown) => void) | undefined;
    let rejectComment: ((reason?: unknown) => void) | undefined;

    const attachment = {
      id: "01HZZZZZZZZZZZZZZZZZZZZZA1",
      taskId: TASK_ID,
      commentId: null,
      fileName: "spec.txt",
      mime: "text/plain",
      sizeBytes: 42,
      isImage: false,
      createdAt: "2026-07-15T00:00:00.000Z",
    };

    const taskThread = {
      id: "01HZZZZZZZZZZZZZZZZZZZZZR1",
      taskId: TASK_ID,
      threadId: "thr_123",
      title: "Agent run",
      presetName: "Default",
      liveStatus: "idle" as const,
      attachedAt: "2026-07-15T00:00:00.000Z",
    };

    renderSlot(
      withTasksTooltipProvider(app.navPanels[0]!),
      { subPath: "task/TSK-1" },
      {
        rpc: baseDetailRpc({
          listAttachments: () => ({ attachments: [attachment] }),
          listTaskThreads: () => ({ taskThreads: [taskThread] }),
          createTask: () =>
            new Promise((_, reject) => {
              rejectSubtask = reject;
            }),
          deleteAttachment: () =>
            new Promise((_, reject) => {
              rejectAttachment = reject;
            }),
          taskThreadsDetach: () =>
            new Promise((_, reject) => {
              rejectDetach = reject;
            }),
          createComment: () =>
            new Promise((_, reject) => {
              rejectComment = reject;
            }),
        }),
      },
    );

    await screen.findByText("Ship optimistic actions");

    fireEvent.click(screen.getByRole("button", { name: "Add sub-task" }));

    const subtaskInput = (await screen.findByRole("textbox", {
      name: "New sub-task title",
    })) as HTMLInputElement;

    fireEvent.change(subtaskInput, { target: { value: "Write tests" } });
    fireEvent.keyDown(subtaskInput, { key: "Enter" });

    expect(subtaskInput.value).toBe("");
    await screen.findByText("Write tests");

    await waitFor(() => expect(rejectSubtask).toBeTypeOf("function"));
    rejectSubtask?.(new Error("subtask create failed"));

    await waitFor(() => expect(screen.queryByText("Write tests")).toBeNull());
    await waitFor(() => expect(subtaskInput.value).toBe("Write tests"));
    expect(toastSpies.error).toHaveBeenCalledWith("subtask create failed");

    await screen.findByText("spec.txt");
    fireEvent.click(screen.getByRole("button", { name: "Remove spec.txt" }));
    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));

    expect(screen.queryByText("spec.txt")).toBeNull();
    expect(screen.queryByRole("status", { name: "Removing" })).toBeNull();

    await waitFor(() => expect(rejectAttachment).toBeTypeOf("function"));
    rejectAttachment?.(new Error("attachment locked"));

    await screen.findByText("spec.txt");
    expect(toastSpies.error).toHaveBeenCalledWith("attachment locked");

    await screen.findByText("Agent run");
    fireEvent.click(screen.getByRole("button", { name: "Detach Agent run" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Detach$/u }));

    expect(screen.queryByText("Agent run")).toBeNull();

    await waitFor(() => expect(rejectDetach).toBeTypeOf("function"));
    rejectDetach?.(new Error("detach failed"));

    await screen.findByText("Agent run");
    expect(toastSpies.error).toHaveBeenCalledWith("detach failed");

    const commentBox = screen.getByRole("textbox", {
      name: "Comment body",
    }) as HTMLTextAreaElement;

    fireEvent.change(commentBox, { target: { value: "Optimistic reply" } });
    fireEvent.click(screen.getByRole("button", { name: "Comment" }));

    expect(commentBox.value).toBe("");
    await screen.findByText("Optimistic reply");

    await waitFor(() => expect(rejectComment).toBeTypeOf("function"));
    rejectComment?.(new Error("comment failed"));

    await screen.findByText("comment failed");
    expect(commentBox.value).toBe("Optimistic reply");
    expect(screen.getAllByText("Optimistic reply")).toHaveLength(1);
  });

  it("optimistically updates status and title in detail view and rolls back on failure", async () => {
    let rejectUpdate: ((reason?: unknown) => void) | undefined;

    renderSlot(
      withTasksTooltipProvider(app.navPanels[0]!),
      { subPath: "task/TSK-1" },
      {
        rpc: baseDetailRpc({
          updateTask: () =>
            new Promise((_, reject) => {
              rejectUpdate = reject;
            }),
        }),
      },
    );

    const heading = await screen.findByRole("textbox", { name: "Task title" });
    expect(heading.textContent).toBe("Ship optimistic actions");

    heading.textContent = "Renamed optimistically";
    fireEvent.blur(heading);

    expect(
      screen.getByRole("textbox", { name: "Task title" }).textContent,
    ).toBe("Renamed optimistically");

    await waitFor(() => expect(rejectUpdate).toBeTypeOf("function"));
    rejectUpdate?.(new Error("rename denied"));

    await waitFor(() =>
      expect(
        screen.getByRole("textbox", { name: "Task title" }).textContent,
      ).toBe("Ship optimistic actions"),
    );
    expect(toastSpies.error).toHaveBeenCalledWith("rename denied");
  });

  it("optimistically manages labels, presets, and folders in ManagePanel and rolls back on failure", async () => {
    let rejectCreateLabel: ((reason?: unknown) => void) | undefined;
    let rejectDeleteLabel: ((reason?: unknown) => void) | undefined;
    let rejectDeletePreset: ((reason?: unknown) => void) | undefined;
    let rejectRenameFolder: ((reason?: unknown) => void) | undefined;

    const existingLabel = {
      id: LABEL_ID,
      projectId: PROJECT_ID,
      name: "Backend",
      color: "blue",
    };

    const existingPreset = {
      id: PRESET_ID,
      name: "Fast agent",
      providerId: "claude",
      modelId: "claude-opus-5",
      reasoningLevel: "medium" as const,
      serviceTier: null,
      permissionMode: "auto" as const,
      environmentKind: "project-default" as const,
      baseBranch: null,
      machineId: null,
      instructions: "",
      builtin: false,
      createdAt: "2026-07-15T00:00:00.000Z",
    };

    const existingFolder = {
      id: FOLDER_ID,
      name: "Core",
      parentFolderId: null,
      createdAt: "2026-07-15T00:00:00.000Z",
    };

    renderSlot(
      withTasksTooltipProvider(app.navPanels[0]!),
      { subPath: "manage" },
      {
        rpc: baseDetailRpc({
          listLabels: () => ({ labels: [existingLabel] }),
          listPresets: () => ({ presets: [existingPreset] }),
          listMachines: () => ({ machines: [] }),
          listFolders: () => ({ folders: [existingFolder] }),
          createLabel: () =>
            new Promise((_, reject) => {
              rejectCreateLabel = reject;
            }),
          deleteLabel: () =>
            new Promise((_, reject) => {
              rejectDeleteLabel = reject;
            }),
          deletePreset: () =>
            new Promise((_, reject) => {
              rejectDeletePreset = reject;
            }),
          renameFolder: () =>
            new Promise((_, reject) => {
              rejectRenameFolder = reject;
            }),
        }),
      },
    );

    await screen.findByText("Backend");

    const labelInput = screen.getByPlaceholderText(
      "Label name",
    ) as HTMLInputElement;

    fireEvent.change(labelInput, { target: { value: "Urgent" } });
    fireEvent.click(screen.getByRole("button", { name: "Add label" }));

    expect(labelInput.value).toBe("");
    await screen.findByText("Urgent");

    await waitFor(() => expect(rejectCreateLabel).toBeTypeOf("function"));
    rejectCreateLabel?.(new Error("label create failed"));

    await waitFor(() => expect(screen.queryByText("Urgent")).toBeNull());
    await screen.findByText("label create failed");

    fireEvent.click(
      screen.getByRole("button", { name: "Delete label Backend" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete label" }),
    );

    expect(screen.queryByText("Backend")).toBeNull();
    await waitFor(() => expect(rejectDeleteLabel).toBeTypeOf("function"));
    rejectDeleteLabel?.(new Error("label delete failed"));

    await screen.findByText("Backend");
    await screen.findByText("label delete failed");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Presets" }));
    await screen.findByText("Fast agent");
    fireEvent.click(
      screen.getByRole("button", { name: "Delete preset Fast agent" }),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Delete preset" }),
    );

    expect(screen.queryByText("Fast agent")).toBeNull();
    await waitFor(() => expect(rejectDeletePreset).toBeTypeOf("function"));
    rejectDeletePreset?.(new Error("preset in use"));

    await screen.findByText("Fast agent");
    await screen.findByText("preset in use");

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Folders" }));
    await screen.findByText("Core");
    fireEvent.click(screen.getByRole("button", { name: "Rename folder Core" }));

    const folderInput = await screen.findByDisplayValue("Core");
    fireEvent.change(folderInput, { target: { value: "Renamed Core" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByText("Renamed Core");
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    await waitFor(() => expect(rejectRenameFolder).toBeTypeOf("function"));
    rejectRenameFolder?.(new Error("folder rename failed"));

    await screen.findByText("Core");
    await screen.findByText("folder rename failed");
  });
});
