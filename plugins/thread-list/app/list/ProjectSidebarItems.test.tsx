// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  installTestPluginRuntime,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import { SidebarRenameProvider } from "../rows/SidebarInlineRename.js";
import {
  ProjectSidebarItems,
  SidebarCoworkersSection,
  projectSidebarClaims,
} from "./ProjectSidebarItems.js";

installTestPluginRuntime();

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it("claims descendant chats only for projects whose trees render", () => {
  const claims = projectSidebarClaims(
    [
      {
        projectId: "p1",
        items: [
          {
            id: "canvas",
            label: "Canvas",
            icon: "Layout",
            href: "/",
            children: [
              {
                id: "chat",
                label: "Chat",
                icon: "MessageSquare",
                href: "/",
                threadId: "thr_claimed",
              },
            ],
          },
        ],
      },
      {
        projectId: "p2",
        items: [
          {
            id: "chat",
            label: "Other",
            icon: "Layout",
            href: "/",
            threadId: "thr_other",
          },
        ],
      },
    ],
    new Set(["p1"]),
  );

  expect([...(claims.get("p1") ?? [])]).toEqual(["thr_claimed"]);
  expect(claims.has("p2")).toBe(false);
});

it("keeps an empty project's root childless and navigable", async () => {
  await renderSlot(
    {
      component: () => (
        <SidebarRenameProvider>
          <ProjectSidebarItems projectId="p1" />
        </SidebarRenameProvider>
      ),
    },
    {},
    {
      projectSidebarItems: [
        {
          projectId: "p1",
          items: [
            {
              id: "canvas",
              label: "Canvas",
              icon: "Layout",
              href: "/plugins/canvas/p/p1",
            },
          ],
        },
      ],
    },
  );
  expect(
    screen.getByRole("link", { name: "Canvas" }).getAttribute("href"),
  ).toBe("/plugins/canvas/p/p1");
  expect(screen.queryByRole("button", { name: /Expand|Collapse/ })).toBeNull();
});

it("renames through the shared editor and persists collapsed state", async () => {
  const onRename = vi.fn(async () => {});
  await renderSlot(
    {
      component: () => (
        <SidebarRenameProvider>
          <ProjectSidebarItems projectId="p1" />
        </SidebarRenameProvider>
      ),
    },
    {},
    {
      projectSidebarItems: [
        {
          projectId: "p1",
          items: [
            {
              id: "canvas",
              label: "Canvas",
              icon: "Layout",
              href: "/",
              children: [
                {
                  id: "section",
                  label: "Revenue",
                  icon: "Layout",
                  href: "/",
                  onRename,
                },
              ],
            },
          ],
        },
      ],
    },
  );
  fireEvent.doubleClick(screen.getByRole("link", { name: "Revenue" }));
  const editor = screen.getByRole("textbox", { name: "Name" });
  fireEvent.change(editor, { target: { value: "Sales" } });
  fireEvent.keyDown(editor, { key: "Enter" });
  await waitFor(() => expect(onRename).toHaveBeenCalledWith("Sales"));
  fireEvent.click(screen.getByRole("button", { name: "Collapse Canvas" }));
  expect(screen.queryByRole("link", { name: "Revenue" })).toBeNull();
  expect(localStorage.getItem("omnyo.sidebar.projectItems.p1/0.canvas")).toBe(
    "collapsed",
  );
});

it("reorders siblings before accepting a cross-section chat drop", async () => {
  const onReorder = vi.fn(async () => {});
  const onDrop = vi.fn(async () => {});
  renderSlot(
    {
      component: () => (
        <SidebarRenameProvider>
          <ProjectSidebarItems projectId="p1" />
        </SidebarRenameProvider>
      ),
    },
    {},
    {
      projectSidebarItems: [
        {
          key: "canvas/tree/p1",
          projectId: "p1",
          items: [
            {
              id: "canvas",
              label: "Canvas",
              icon: "Layout",
              href: "/",
              onReorder,
              children: [
                { id: "a", label: "First", icon: "Layout", href: "/", onDrop },
                {
                  id: "b",
                  label: "Second",
                  icon: "Layout",
                  href: "/",
                  children: [
                    {
                      id: "chat",
                      label: "Chat",
                      icon: "MessageSquare",
                      href: "/",
                      threadId: "thr_1",
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  );
  const target = screen.getByRole("link", { name: "First" }).parentElement;

  if (!target) throw new Error("Missing drop target");

  const drop = (id: string) =>
    fireEvent.drop(target, {
      dataTransfer: {
        types: ["application/x-omnyo-project-sidebar-item"],
        getData: () => JSON.stringify({ owner: "canvas/tree/p1", id }),
      },
    });

  drop("b");
  await waitFor(() => expect(onReorder).toHaveBeenCalledWith(["b", "a"]));
  expect(onDrop).not.toHaveBeenCalled();
  drop("chat");
  await waitFor(() => expect(onDrop).toHaveBeenCalledWith("chat"));
});

it("navigates the tree and expands rows with the keyboard", () => {
  renderSlot(
    {
      component: () => (
        <SidebarRenameProvider>
          <ProjectSidebarItems projectId="p1" />
        </SidebarRenameProvider>
      ),
    },
    {},
    {
      projectSidebarItems: [
        {
          projectId: "p1",
          items: [
            {
              id: "canvas",
              label: "Canvas",
              icon: "Layout",
              href: "/",
              children: [
                { id: "section", label: "Section", icon: "Layout", href: "/" },
              ],
            },
          ],
        },
      ],
    },
  );
  const canvas = screen.getByRole("link", { name: "Canvas" });
  fireEvent.keyDown(canvas, { key: "ArrowDown" });
  expect(document.activeElement).toBe(
    screen.getByRole("link", { name: "Section" }),
  );
  fireEvent.keyDown(canvas, { key: "ArrowLeft" });
  expect(screen.queryByRole("link", { name: "Section" })).toBeNull();
  fireEvent.keyDown(canvas, { key: "ArrowRight" });
  expect(screen.getByRole("link", { name: "Section" })).toBeTruthy();
});

it("claims experimental_claimedThreadIds and supports click-to-toggle and defaultCollapsed", () => {
  const claims = projectSidebarClaims(
    [
      {
        projectId: "p1",
        items: [
          {
            id: "sm",
            label: "Sentry Watcher",
            icon: "Workflow",
            href: "/plugins/state-machines/machines/m/m1",
            experimental_claimedThreadIds: ["thr_home", "thr_step"],
            experimental_clickToToggle: true,
            experimental_defaultCollapsed: true,
            children: [
              {
                id: "child",
                label: "Fixing panic",
                icon: "MessageCircle",
                href: "/projects/p1/threads/thr_step",
                threadId: "thr_step",
              },
            ],
          },
        ],
      },
    ],
    new Set(["p1"]),
  );

  expect([...(claims.get("p1") ?? [])].sort()).toEqual([
    "thr_home",
    "thr_step",
  ]);

  const onNavigate = vi.fn();

  renderSlot(
    {
      component: () => (
        <SidebarRenameProvider>
          <ProjectSidebarItems projectId="p1" onNavigate={onNavigate} />
        </SidebarRenameProvider>
      ),
    },
    {},
    {
      projectSidebarItems: [
        {
          key: "state-machines/state-machines/p1",
          projectId: "p1",
          items: [
            {
              id: "sm",
              label: "Sentry Watcher",
              icon: "Workflow",
              href: "/plugins/state-machines/machines/m/m1",
              experimental_claimedThreadIds: ["thr_home", "thr_step"],
              experimental_clickToToggle: true,
              experimental_defaultCollapsed: true,
              children: [
                {
                  id: "child",
                  label: "Fixing panic",
                  icon: "MessageCircle",
                  href: "/projects/p1/threads/thr_step",
                  threadId: "thr_step",
                },
              ],
            },
          ],
        },
      ],
    },
  );

  expect(screen.queryByRole("link", { name: "Fixing panic" })).toBeNull();

  const row = screen.getByRole("link", { name: "Sentry Watcher" });
  fireEvent.click(row);
  expect(onNavigate).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Fixing panic" })).toBeTruthy();
  expect(
    localStorage.getItem(
      "omnyo.sidebar.projectItems.state-machines/state-machines/p1.sm",
    ),
  ).toBe("expanded");

  fireEvent.click(row, { metaKey: true });
  expect(onNavigate).toHaveBeenCalledTimes(1);
});

it("renders coworker styling, excludes coworkers under non-coworkers filter, and renders SidebarCoworkersSection across projects", () => {
  const sidebarGroups = [
    {
      key: "state-machines/state-machines/p1",
      projectId: "p1",
      items: [
        {
          id: "sm:m1",
          label: "Omnyo Sentry Auto-Solve",
          icon: "Workflow",
          href: "/plugins/state-machines/machines/m/m1",
          experimental_presentation: "coworker" as const,
          experimental_presence: "warning" as const,
          experimental_subtitle: "Watching · 1 skipped",
          experimental_badge: { label: "1 skipped", tone: "warning" as const },
          experimental_inboxScope: "group" as const,
          children: [
            {
              id: "sm:m1:cycle",
              label: "OMNYO-N",
              icon: "GitBranch",
              href: "/plugins/state-machines/machines/m/m1",
              experimental_badge: {
                label: "Skipped",
                tone: "warning" as const,
              },
              children: [
                {
                  id: "sm:m1:step",
                  label: "Replicate bug",
                  icon: "MessageCircle",
                  href: "/projects/p1/threads/thr_step",
                  threadId: "thr_step",
                  experimental_badge: {
                    label: "Skipped",
                    tone: "warning" as const,
                  },
                },
              ],
            },
          ],
        },
      ],
    },
    {
      key: "canvas/canvas/p1",
      projectId: "p1",
      items: [
        {
          id: "canvas",
          label: "Canvas",
          icon: "Layout",
          href: "/plugins/canvas/p/p1",
        },
      ],
    },
    {
      key: "state-machines/state-machines/p2",
      projectId: "p2",
      items: [
        {
          id: "sm:m2",
          label: "GitHub Watcher",
          icon: "Workflow",
          href: "/plugins/state-machines/machines/m/m2",
          experimental_presentation: "coworker" as const,
          experimental_presence: "watching" as const,
          experimental_subtitle: "Watching CI",
          experimental_inboxScope: "group" as const,
        },
      ],
    },
  ];

  renderSlot(
    {
      component: () => (
        <SidebarRenameProvider>
          <SidebarCoworkersSection
            projects={[
              { id: "p1", name: "omnyo" },
              { id: "p2", name: "paraspeech" },
            ]}
          />
          <ProjectSidebarItems projectId="p1" filter="non-coworkers" />
        </SidebarRenameProvider>
      ),
    },
    {},
    { projectSidebarItems: sidebarGroups },
  );

  const coworkerRow = document.querySelector(
    '[data-coworker="true"][data-presence="warning"]',
  );

  expect(coworkerRow).not.toBeNull();
  expect(screen.getByText("omnyo · Watching · 1 skipped")).toBeTruthy();
  expect(screen.getByText("paraspeech · Watching CI")).toBeTruthy();
  expect(screen.getByText("1 skipped")).toBeTruthy();
  expect(screen.getByRole("link", { name: "OMNYO-N" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Replicate bug" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Canvas" })).toBeTruthy();
  expect(
    document.querySelectorAll('[data-sidebar-coworkers="true"] a[href]'),
  ).toHaveLength(4);

  cleanup();

  renderSlot(
    {
      component: () => (
        <SidebarRenameProvider>
          <SidebarCoworkersSection projects={[{ id: "p1", name: "omnyo" }]} />
        </SidebarRenameProvider>
      ),
    },
    {},
    { projectSidebarItems: sidebarGroups },
  );

  expect(screen.queryByText("GitHub Watcher")).toBeNull();
  expect(screen.getByText("Watching · 1 skipped")).toBeTruthy();
  expect(screen.queryByText("omnyo · Watching · 1 skipped")).toBeNull();
});
