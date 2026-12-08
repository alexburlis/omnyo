// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ExperimentalProjectSidebarGroup } from "@omnyo/plugin-sdk/app";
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
          key: "canvas/canvas/p1",
          projectId: "p1",
          items: [
            {
              id: "canvas",
              label: "Canvas Watcher",
              icon: "Workflow",
              href: "/plugins/canvas/p1",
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

  const row = screen.getByRole("link", { name: "Canvas Watcher" });
  fireEvent.click(row);
  expect(onNavigate).not.toHaveBeenCalled();
  expect(screen.getByRole("link", { name: "Fixing panic" })).toBeTruthy();
  expect(
    localStorage.getItem("omnyo.sidebar.projectItems.canvas/canvas/p1.canvas"),
  ).toBe("expanded");

  fireEvent.click(row, { metaKey: true });
  expect(onNavigate).toHaveBeenCalledTimes(1);
});

it("renders Option C coworker rows without project pills, subtitles, or chevrons, and toggles finished runs", () => {
  const now = Date.now();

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
          experimental_inboxScope: "group" as const,
          experimental_summaryBadges: [
            {
              count: 1,
              tone: "success" as const,
              label: "1 ready to check off",
            },
            { count: 2, tone: "warning" as const, label: "2 needs input" },
          ],
          children: [
            {
              id: "sm:m1:cycle:green",
              label: "OMNYO-M · Merge checkoff",
              icon: "CircleCheck",
              href: "/plugins/state-machines/machines/m/m1/i/i1/run/r1",
              experimental_rowState: "checkoff" as const,
            },
            {
              id: "sm:m1:cycle:yellow",
              label: "OMNYO-N · Repro timeout",
              icon: "AlertTriangle",
              href: "/plugins/state-machines/machines/m/m1/i/i1/run/r2",
              experimental_rowState: "needs-input" as const,
            },
            {
              id: "sm:m1:cycle:run",
              label: "OMNYO-P · Solving",
              icon: "Loading",
              href: "/plugins/state-machines/machines/m/m1/i/i1/run/r3",
              experimental_rowState: "running" as const,
            },
          ],
          experimental_finishedChildren: [
            {
              id: "sm:m1:cycle:done",
              label: "OMNYO-A · Fixed startup",
              icon: "Check",
              href: "/plugins/state-machines/machines/m/m1/i/i1/run/r0",
              experimental_rowState: "done" as const,
              experimental_completedAt: now - 4 * 60 * 60 * 1000,
              experimental_claimedThreadIds: ["thr_done"],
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
  expect(screen.queryByText(/omnyo ·/i)).toBeNull();
  expect(screen.queryByText(/paraspeech ·/i)).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Collapse Omnyo Sentry Auto-Solve/i }),
  ).toBeNull();

  expect(
    document.querySelector('[data-summary-tone="success"]')?.textContent,
  ).toBe("1");
  expect(
    document.querySelector('[data-summary-tone="warning"]')?.textContent,
  ).toBe("2");

  expect(
    screen.getByRole("link", { name: "OMNYO-M · Merge checkoff" }),
  ).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "OMNYO-N · Repro timeout" }),
  ).toBeTruthy();
  expect(screen.getByRole("link", { name: "OMNYO-P · Solving" })).toBeTruthy();
  expect(
    screen.queryByRole("link", { name: "OMNYO-A · Fixed startup" }),
  ).toBeNull();

  fireEvent.click(
    screen.getByRole("button", { name: /Show finished runs \(1\)/i }),
  );
  expect(
    screen.getByRole("link", { name: "OMNYO-A · Fixed startup" }),
  ).toBeTruthy();
  expect(document.querySelector("[data-finished-run-age]")?.textContent).toBe(
    "4h",
  );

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
  expect(
    screen.getByRole("link", { name: "Omnyo Sentry Auto-Solve" }),
  ).toBeTruthy();
});

it("infers Option C circles, row states without trailing duplicate indicators, and finished toggle when host strips new fields", () => {
  const fourHoursAgo = Date.now() - 4 * 60 * 60 * 1000;

  const strippedGroups: ExperimentalProjectSidebarGroup[] = [
    {
      projectId: "p1",
      key: "state-machines/state-machines/p1",
      items: [
        {
          id: "sm:m_stripped",
          label: "Omnyo Sentry Auto-Solve",
          icon: "Workflow",
          href: "/plugins/state-machines/panel/m/m_stripped",
          experimental_presentation: "coworker",
          experimental_inboxScope: "group",
          experimental_presence: "attention",
          children: [
            {
              id: "sm:m_stripped:c1",
              label: "OMNYO-M · Merge gate",
              icon: "CircleCheck",
              href: "/plugins/state-machines/panel/m/m_stripped/i/i1/run/r1",
            },
            {
              id: "sm:m_stripped:c2",
              label: "OMNYO-N · Repro blocked",
              icon: "AlertTriangle",
              href: "/plugins/state-machines/panel/m/m_stripped/i/i1/run/r2",
              indicator: "waiting-for-input",
            },
            {
              id: "sm:m_stripped:c3",
              label: "OMNYO-P · Solving",
              icon: "Loading",
              href: "/plugins/state-machines/panel/m/m_stripped/i/i1/run/r3",
              indicator: "runtime",
            },
            {
              id: "sm:m_stripped:c4",
              label: "OMNYO-A · Old fix",
              icon: "Check",
              href: "/plugins/state-machines/panel/m/m_stripped/i/i1/run/r4",
              status: { icon: "Check", label: String(fourHoursAgo) },
            },
          ],
        },
      ],
    },
  ];

  renderSlot(
    {
      component: () => (
        <SidebarRenameProvider>
          <SidebarCoworkersSection projects={[{ id: "p1", name: "omnyo" }]} />
        </SidebarRenameProvider>
      ),
    },
    {},
    { projectSidebarItems: strippedGroups },
  );

  expect(screen.getByLabelText("1 ready to check off").textContent).toBe("1");
  expect(screen.getByLabelText("1 needs input or skipped").textContent).toBe(
    "1",
  );
  expect(screen.queryByLabelText("Needs you")).toBeNull();
  expect(screen.queryByLabelText("Working")).toBeNull();
  expect(screen.queryByText("OMNYO-A · Old fix")).toBeNull();

  fireEvent.click(
    screen.getByRole("button", { name: "Show finished runs (1)…" }),
  );
  expect(screen.getByText("OMNYO-A · Old fix")).toBeTruthy();
  expect(screen.getByText("4h")).toBeTruthy();
});

it("highlights the open page's row and expands its parents to show it", async () => {
  localStorage.setItem("omnyo.sidebar.projectItems.p1/0.machine", "collapsed");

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
              id: "machine",
              label: "GitHub events watcher",
              icon: "Workflow",
              href: "/plugins/state-machines/machines/m/watcher",
              children: [
                {
                  id: "run",
                  label: "Run 1",
                  icon: "GitBranch",
                  href: "/plugins/state-machines/machines/m/watcher/i/run_1",
                  experimental_selected: true,
                },
              ],
            },
          ],
        },
      ],
    },
  );

  const run = await screen.findByRole("link", { name: "Run 1" });

  expect(run.getAttribute("aria-current")).toBe("page");
  expect(
    screen
      .getByRole("link", { name: "GitHub events watcher" })
      .getAttribute("aria-current"),
  ).toBeNull();
});
