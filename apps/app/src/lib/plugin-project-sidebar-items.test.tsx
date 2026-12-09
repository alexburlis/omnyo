// @vitest-environment jsdom
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type { ExperimentalProjectSidebarItem } from "@omnyo/plugin-sdk";
import { MemoryRouter } from "react-router-dom";
import { PluginContext, usePluginId } from "@/components/plugin/plugin-context";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import {
  removePluginSlotRegistrations,
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "./plugin-slots";
import {
  markSelectedProjectSidebarItem,
  ProjectSidebarItemsCollectors,
  useProjectSidebarItems,
} from "./plugin-project-sidebar-items";

vi.mock("./plugin-sidebar-hooks", () => ({
  useSidebarThreads: () => ({
    projects: [
      {
        id: "p1",
        name: "First",
        isPersonal: false,
        href: "/",
        settingsHref: "/",
      },
      {
        id: "p2",
        name: "Empty",
        isPersonal: true,
        href: "/",
        settingsHref: "/",
      },
    ],
  }),
}));

vi.mock("@/components/plugin/PluginSlotMount", () => ({
  PluginSlotMount: ({
    pluginId,
    children,
  }: {
    pluginId: string;
    children: ReactNode;
  }) => (
    <PluginContext.Provider value={pluginId}>{children}</PluginContext.Provider>
  ),
}));

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
});

function Rows() {
  const groups = useProjectSidebarItems();

  return (
    <output>
      {groups
        .map(
          (group) =>
            `${group.key}:${group.items.map((item) => item.label).join(",")}`,
        )
        .join("|")}
    </output>
  );
}

it("collects every project under the contributor identity and releases unloaded claims", () => {
  const owners: string[] = [];
  setPluginSlotRegistrations(
    "canvas",
    makePluginRegistrationSet({
      projectSidebarItems: [
        {
          id: "tree",
          useItems: ({ projects }) => {
            owners.push(usePluginId());

            return projects.map((project) => ({
              projectId: project.id,
              items: [
                {
                  id: "canvas",
                  label: project.name,
                  icon: "Layout",
                  href: "/plugins/canvas",
                  children:
                    project.id === "p1"
                      ? [
                          {
                            id: "chat",
                            label: "Chat",
                            icon: "MessageSquare",
                            href: "/",
                            threadId: "thr_1",
                          },
                        ]
                      : [],
                },
              ],
            }));
          },
        },
      ],
    }),
  );
  render(
    <MemoryRouter>
      <ProjectSidebarItemsCollectors />
      <Rows />
    </MemoryRouter>,
  );
  expect(screen.getByRole("status").textContent).toBe(
    "canvas/tree/p1:First|canvas/tree/p2:Empty",
  );
  expect(owners).toEqual(["canvas"]);
  act(() => removePluginSlotRegistrations("canvas"));
  expect(screen.getByRole("status").textContent).toBe("");
});

it("preserves experimental_claimedThreadIds, experimental_clickToToggle, experimental_defaultCollapsed, and coworker metadata", () => {
  let collectedGroups: ReturnType<typeof useProjectSidebarItems> = [];

  function Inspector() {
    collectedGroups = useProjectSidebarItems();

    return null;
  }

  setPluginSlotRegistrations(
    "state-machines",
    makePluginRegistrationSet({
      projectSidebarItems: [
        {
          id: "state-machines",
          useItems: () => [
            {
              projectId: "p1",
              items: [
                {
                  id: "sm:m1",
                  label: "Sentry Auto-Solve",
                  icon: "Workflow",
                  href: "/plugins/state-machines/panel",
                  threadId: "thr_home",
                  experimental_claimedThreadIds: ["thr_home", "thr_child_1"],
                  experimental_clickToToggle: true,
                  experimental_defaultCollapsed: true,
                  experimental_presentation: "coworker",
                  experimental_subtitle: "Watching · 1 skipped",
                  experimental_presence: "warning",
                  experimental_badge: { label: "1 skipped", tone: "warning" },
                  experimental_summaryBadges: [
                    {
                      count: 1,
                      tone: "warning",
                      label: "1 needs input or skipped",
                    },
                  ],
                  experimental_inboxScope: "group",
                  children: [
                    {
                      id: "sm:m1:t:thr_child_1",
                      label: "Attention child",
                      icon: "AlertTriangle",
                      href: "/projects/p1/threads/thr_child_1",
                      threadId: "thr_child_1",
                      experimental_rowState: "needs-input",
                    },
                  ],
                  experimental_finishedChildren: [
                    {
                      id: "sm:m1:t:thr_done_1",
                      label: "Finished child",
                      icon: "Check",
                      href: "/projects/p1/threads/thr_done_1",
                      experimental_rowState: "done",
                      experimental_completedAt: 1_700_000_000_000,
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    }),
  );

  render(
    <MemoryRouter>
      <ProjectSidebarItemsCollectors />
      <Inspector />
    </MemoryRouter>,
  );

  expect(collectedGroups).toHaveLength(1);
  const [item] = collectedGroups[0]!.items;
  expect(item).toMatchObject({
    id: "sm:m1",
    threadId: "thr_home",
    experimental_claimedThreadIds: ["thr_home", "thr_child_1"],
    experimental_clickToToggle: true,
    experimental_defaultCollapsed: true,
    experimental_presentation: "coworker",
    experimental_subtitle: "Watching · 1 skipped",
    experimental_presence: "warning",
    experimental_badge: { label: "1 skipped", tone: "warning" },
    experimental_summaryBadges: [
      { count: 1, tone: "warning", label: "1 needs input or skipped" },
    ],
    experimental_inboxScope: "group",
    children: [
      expect.objectContaining({
        id: "sm:m1:t:thr_child_1",
        experimental_rowState: "needs-input",
      }),
    ],
    experimental_finishedChildren: [
      expect.objectContaining({
        id: "sm:m1:t:thr_done_1",
        experimental_rowState: "done",
        experimental_completedAt: 1_700_000_000_000,
      }),
    ],
  });
});

describe("markSelectedProjectSidebarItem", () => {
  const machinePath = "/plugins/state-machines/machines/m/watcher";

  const groups = [
    {
      projectId: "p1",
      items: [
        {
          id: "machine",
          label: "GitHub events watcher",
          icon: "Workflow",
          href: machinePath,
          threadId: "thr_home",
          children: [
            {
              id: "run-1",
              label: "Run 1",
              icon: "GitBranch",
              href: `${machinePath}/i/run_1`,
              children: [
                {
                  id: "chat",
                  label: "Triage",
                  icon: "MessageCircle",
                  href: "/projects/p1/threads/thr_step",
                  threadId: "thr_step",
                },
              ],
            },
            {
              id: "issue-a",
              label: "#12",
              icon: "GitBranch",
              href: `${machinePath}/i/run_2`,
            },
            {
              id: "issue-b",
              label: "#13",
              icon: "GitBranch",
              href: `${machinePath}/i/run_2`,
            },
          ],
        },
      ],
    },
  ];

  function selectedIds(pathname: string): string[] {
    const ids: string[] = [];

    function visit(items: readonly ExperimentalProjectSidebarItem[]) {
      for (const item of items) {
        if (item.experimental_selected) ids.push(item.id);
        visit(item.children ?? []);
      }
    }

    for (const group of markSelectedProjectSidebarItem(groups, pathname))
      visit(group.items);

    return ids;
  }

  it("selects the deepest row whose page is open, including its subviews", () => {
    expect(selectedIds(`${machinePath}/i/run_1`)).toEqual(["run-1"]);
    expect(selectedIds(`${machinePath}/i/run_1/log`)).toEqual(["run-1"]);
    expect(selectedIds(`${machinePath}/graph`)).toEqual(["machine"]);
  });

  it("leaves rows that share one page unselected and selects the row they belong to", () => {
    expect(selectedIds(`${machinePath}/i/run_2`)).toEqual(["machine"]);
  });

  it("selects the parent when a child row shares its page", () => {
    const shared = [
      {
        projectId: "p1",
        items: [
          {
            id: "machine",
            label: "GitHub events watcher",
            icon: "Workflow",
            href: machinePath,
            children: [
              {
                id: "instance",
                label: "Review event",
                icon: "GitBranch",
                href: machinePath,
              },
            ],
          },
        ],
      },
    ];

    const [group] = markSelectedProjectSidebarItem(shared, machinePath);

    expect(group?.items[0]?.experimental_selected).toBe(true);
    expect(
      group?.items[0]?.children?.[0]?.experimental_selected,
    ).toBeUndefined();
  });

  it("selects the row for the open chat", () => {
    expect(selectedIds("/projects/p1/threads/thr_step")).toEqual(["chat"]);
    expect(selectedIds("/projects/p1/threads/thr_home")).toEqual(["machine"]);
  });

  it("keeps the same groups when no row matches", () => {
    expect(markSelectedProjectSidebarItem(groups, "/settings")).toBe(groups);
  });
});
