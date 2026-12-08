import assert from "node:assert/strict";
import { it } from "node:test";
import type { ExperimentalProjectSidebarGroup } from "@omnyo/plugin-sdk/app";
import {
  inboxCoworkerClaims,
  inboxCoworkerGroups,
  isCoworkerGroupItem,
  projectSidebarClaims,
  unclaimedProjectThreads,
} from "../lib/project-sidebar.ts";

const groups: readonly ExperimentalProjectSidebarGroup[] = [
  {
    projectId: "p1",
    key: "canvas/tree/p1",
    items: [
      {
        id: "canvas",
        label: "Canvas",
        icon: "Layout",
        href: "/plugins/canvas",
        children: [
          {
            id: "section",
            label: "Section",
            icon: "Layout",
            href: "/plugins/canvas/p1/section",
            children: [
              {
                id: "chat",
                label: "Canvas chat",
                icon: "MessageSquare",
                href: "/plugins/canvas/p1/chat",
                threadId: "claimed",
              },
            ],
          },
        ],
      },
    ],
  },
  {
    projectId: "p2",
    items: [{ id: "canvas", label: "Canvas", icon: "Layout", href: "/plugins/canvas/p2" }],
  },
  {
    projectId: "missing",
    items: [
      {
        id: "chat",
        label: "Unavailable project chat",
        icon: "MessageSquare",
        href: "/",
        threadId: "unavailable",
      },
    ],
  },
];

const rows = [
  { id: "claimed", projectId: "p1", isPinned: false },
  { id: "claimed", projectId: "p2", isPinned: false },
  { id: "normal", projectId: "p1", isPinned: false },
  { id: "unavailable", projectId: "missing", isPinned: false },
];

for (const row of [
  { view: "projects", isPinned: false, claimedRemains: false },
  { view: "projects", isPinned: true, claimedRemains: false },
  { view: "inbox", isPinned: false, claimedRemains: true },
  { view: "inbox", isPinned: true, claimedRemains: true },
] as const) {
  it(`honors recursive rendered-project claims only in ${row.view}, pinned=${row.isPinned}`, () => {
    const claims = projectSidebarClaims(groups, new Set(["p1", "p2"]));
    const threads = rows.map((thread) => ({ ...thread, isPinned: row.isPinned }));
    const visible = unclaimedProjectThreads(threads, claims, row.view);
    assert.equal(
      visible.some((thread) => thread.id === "claimed" && thread.projectId === "p1"),
      row.claimedRemains,
    );
    assert.equal(
      visible.some((thread) => thread.id === "claimed" && thread.projectId === "p2"),
      true,
    );
    assert.equal(
      visible.some((thread) => thread.id === "normal"),
      true,
    );
    assert.equal(
      visible.some((thread) => thread.id === "unavailable"),
      true,
    );
    assert.equal(claims.has("missing"), false);
    assert.equal(claims.get("p2")?.size, 0);
  });
}

it("releases every chat claim when its provider unloads", () => {
  const before = unclaimedProjectThreads(
    rows,
    projectSidebarClaims(groups, new Set(["p1", "p2"])),
    "projects",
  );

  assert.equal(before.length, 3);

  const after = unclaimedProjectThreads(
    rows,
    projectSidebarClaims([], new Set(["p1", "p2"])),
    "projects",
  );

  assert.deepEqual(after, rows);
});

it("combines contributors in one project without consuming another project's chat", () => {
  const claims = projectSidebarClaims(
    [
      ...groups,
      {
        projectId: "p1",
        key: "other/tree/p1",
        items: [{ id: "other", label: "Other", icon: "Layout", href: "/", threadId: "normal" }],
      },
    ],
    new Set(["p1", "p2"]),
  );

  assert.deepEqual(unclaimedProjectThreads(rows, claims, "projects"), [rows[1], rows[3]]);
});

it("claims experimental_claimedThreadIds without requiring child rows", () => {
  const claims = projectSidebarClaims(
    [
      {
        projectId: "p1",
        items: [
          {
            id: "sm:m1",
            label: "Watcher",
            icon: "Workflow",
            href: "/plugins/state-machines/machines/m/m1",
            experimental_claimedThreadIds: ["normal", "extra"],
          },
        ],
      },
    ],
    new Set(["p1"]),
  );

  assert.deepEqual([...(claims.get("p1") ?? [])].sort(), ["extra", "normal"]);
  assert.deepEqual(unclaimedProjectThreads(rows, claims, "projects"), [rows[0], rows[1], rows[3]]);
});

it("groups coworker items for Inbox while excluding claimed coworker threads cleanly", () => {
  const mixedGroups: readonly ExperimentalProjectSidebarGroup[] = [
    ...groups,
    {
      projectId: "p1",
      key: "state-machines/sidebar/p1",
      items: [
        {
          id: "sm:m1",
          label: "Sentry Auto-Solve",
          icon: "Workflow",
          href: "/plugins/state-machines/machines/m/m1",
          threadId: "thr_home",
          experimental_presentation: "coworker",
          experimental_inboxScope: "group",
          experimental_claimedThreadIds: ["thr_home", "thr_step_1"],
          children: [
            {
              id: "sm:m1:c:omnyo-n",
              label: "OMNYO-N",
              icon: "GitBranch",
              href: "/plugins/state-machines/machines/m/m1",
              children: [
                {
                  id: "sm:m1:t:thr_step_1",
                  label: "Replicate bug",
                  icon: "MessageCircle",
                  href: "/projects/p1/threads/thr_step_1",
                  threadId: "thr_step_1",
                },
              ],
            },
          ],
        },
      ],
    },
    {
      projectId: "p2",
      key: "state-machines/sidebar/p2",
      items: [
        {
          id: "sm:m2",
          label: "Legacy State Machine",
          icon: "Workflow",
          href: "/plugins/state-machines/machines/m/m2",
          threadId: "thr_legacy",
        },
      ],
    },
  ];

  assert.equal(isCoworkerGroupItem(mixedGroups[0]!.items[0]!, mixedGroups[0]!), false);
  assert.equal(isCoworkerGroupItem(mixedGroups[3]!.items[0]!, mixedGroups[3]!), true);
  assert.equal(isCoworkerGroupItem(mixedGroups[4]!.items[0]!, mixedGroups[4]!), true);

  const coworkerGroups = inboxCoworkerGroups(mixedGroups);
  assert.equal(coworkerGroups.length, 2);
  assert.deepEqual(
    coworkerGroups.flatMap((group) => group.items.map((item) => item.id)),
    ["sm:m1", "sm:m2"],
  );

  const coworkerClaims = inboxCoworkerClaims(mixedGroups);
  assert.deepEqual([...coworkerClaims].sort(), ["thr_home", "thr_legacy", "thr_step_1"]);
});

it("claims experimental_finishedChildren thread IDs under both project and inbox claims", () => {
  const withFinished: readonly ExperimentalProjectSidebarGroup[] = [
    {
      projectId: "p1",
      key: "state-machines/sidebar/p1",
      items: [
        {
          id: "sm:m1",
          label: "Sentry Auto-Solve",
          icon: "Workflow",
          href: "/plugins/state-machines/machines/m/m1",
          experimental_presentation: "coworker",
          experimental_summaryBadges: [{ count: 1, tone: "success", label: "1 ready" }],
          children: [
            {
              id: "sm:m1:run:active",
              label: "OMNYO-1 · Crash",
              icon: "CircleCheck",
              href: "/plugins/state-machines/machines/m/m1/i/i1/run/r1",
              experimental_rowState: "checkoff",
            },
          ],
          experimental_finishedChildren: [
            {
              id: "sm:m1:run:done",
              label: "OMNYO-0 · Old bug",
              icon: "Check",
              href: "/plugins/state-machines/machines/m/m1/i/i1/run/r0",
              threadId: "thr_finished",
              experimental_rowState: "done",
              experimental_completedAt: 1_700_000_000_000,
              experimental_claimedThreadIds: ["thr_finished_extra"],
            },
          ],
        },
      ],
    },
  ];

  const claims = projectSidebarClaims(withFinished, new Set(["p1"]));
  assert.deepEqual([...(claims.get("p1") ?? [])].sort(), ["thr_finished", "thr_finished_extra"]);
  assert.deepEqual([...inboxCoworkerClaims(withFinished)].sort(), [
    "thr_finished",
    "thr_finished_extra",
  ]);
});
