// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ContextType } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { NativeMenuBridgeContext } from "@/components/ui/context-menu";
import { makeTask } from "../../test-fixtures";
import type { Project } from "../../shared/contract";
import { TaskContextMenu } from "./property-menus";

afterEach(cleanup);

it.each(["Status", "Priority", "Due date", "Labels", "Move to project"])(
  "collects all five task submenus and selects %s",
  async (selectedMenu) => {
    type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

    const task = makeTask();
    const onEdit = vi.fn();
    const onMoveToProject = vi.fn();
    const reportError = vi.fn();

    const projects: Project[] = [
      {
        id: task.projectId,
        name: "Original",
        prefix: "OLD",
        nextTaskNumber: 2,
        color: "#777777",
        folderId: null,
        linkedAppProjectId: null,
        createdAt: task.createdAt,
      },
      {
        id: "other_project",
        name: "Other",
        prefix: "NEW",
        nextTaskNumber: 1,
        color: "#888888",
        folderId: null,
        linkedAppProjectId: null,
        createdAt: task.createdAt,
      },
    ];

    const show = vi.fn<Bridge["show"]>(async ({ items }) => {
      expect(
        items.filter((item) => item.type === "item").map((item) => item.label),
      ).toEqual([
        "Status",
        "Priority",
        "Due date",
        "Labels",
        "Move to project",
        "Copy key",
        "Copy link",
      ]);

      const menu = items.find(
        (item) => item.type === "item" && item.label === selectedMenu,
      );

      if (menu?.type !== "item") throw new Error("missing task submenu");

      const choice =
        selectedMenu === "Status"
          ? menu.submenu?.find(
              (item) => item.type === "item" && item.label === "In Progress",
            )
          : selectedMenu === "Priority"
            ? menu.submenu?.find(
                (item) => item.type === "item" && item.label === "High",
              )
            : selectedMenu === "Move to project"
              ? menu.submenu?.find(
                  (item) =>
                    item.type === "item" && item.label.startsWith("Other"),
                )
              : menu.submenu?.find((item) => item.type === "item");

      if (selectedMenu === "Labels")
        expect(choice).toMatchObject({ checked: false, checkKind: "checkbox" });

      return choice?.id ?? null;
    });

    render(
      <NativeMenuBridgeContext.Provider
        value={{ show, reportError, navigate: vi.fn() }}
      >
        <TaskContextMenu
          task={task}
          onEdit={onEdit}
          projects={projects}
          onMoveToProject={onMoveToProject}
          projectLabels={[
            {
              id: "label_native",
              projectId: task.projectId,
              name: "Important",
              color: "#999999",
            },
          ]}
        >
          <button type="button">Task row</button>
        </TaskContextMenu>
      </NativeMenuBridgeContext.Provider>,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: "Task row" }));
    await waitFor(() => {
      if (selectedMenu === "Move to project")
        expect(onMoveToProject).toHaveBeenCalledWith(task, "other_project");
      else
        expect(onEdit).toHaveBeenCalledWith(
          task,
          selectedMenu === "Status"
            ? { status: "in_progress" }
            : selectedMenu === "Priority"
              ? { priority: "high" }
              : selectedMenu === "Labels"
                ? { labelIds: ["label_native"] }
                : { dueDate: expect.any(String) },
        );
    });
    expect(show).toHaveBeenCalledOnce();
    expect(reportError).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  },
);

it("collects the host replacement action alongside the existing task menus", async () => {
  type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

  const onOpenBeside = vi.fn();
  const onEdit = vi.fn();

  const show = vi.fn<Bridge["show"]>(async ({ items }) => {
    expect(
      items.filter((item) => item.type === "item").map((item) => item.label),
    ).toContain("Status");

    return (
      items.find(
        (item) => item.type === "item" && item.label === "Replace this chat",
      )?.id ?? null
    );
  });

  render(
    <NativeMenuBridgeContext.Provider
      value={{ show, reportError: vi.fn(), navigate: vi.fn() }}
    >
      <TaskContextMenu
        task={makeTask()}
        onEdit={onEdit}
        projects={[]}
        projectLabels={[]}
        onMoveToProject={vi.fn()}
        onOpenBeside={onOpenBeside}
        openBesideLabel="Replace this chat"
      >
        <button type="button">Task pane action</button>
      </TaskContextMenu>
    </NativeMenuBridgeContext.Provider>,
  );
  fireEvent.contextMenu(
    screen.getByRole("button", { name: "Task pane action" }),
  );
  await waitFor(() => expect(onOpenBeside).toHaveBeenCalledTimes(1));
  expect(onEdit).not.toHaveBeenCalled();
});
