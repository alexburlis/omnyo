import type { PluginSidebarProject, PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import { describe, expect, test, vi } from "vitest";

import type { SidebarCycle, SidebarInstance, SidebarMachine } from "../../src/ui/data/contract.js";
import { buildStateMachineSidebarGroups } from "../../src/ui/sidebar/project-sidebar.js";

function makeProject(id = "proj_1", name = "Omnyo"): PluginSidebarProject {
  return {
    id,
    name,
    isPersonal: false,
    href: `/projects/${id}`,
    settingsHref: `/projects/${id}/settings`,
  };
}

function makeThread(overrides: Partial<PluginSidebarThread> & { id: string }): PluginSidebarThread {
  const { id, ...rest } = overrides;
  const projectId = rest.projectId ?? "proj_1";

  return {
    id,
    projectId,
    title: `Thread ${id}`,
    titleFallback: null,
    displayTitle: rest.title ?? `Thread ${id}`,
    experimental_subtitle: null,
    parentThreadId: null,
    lifecycleOwnerThreadId: null,
    sourceThreadId: null,
    sectionId: null,
    originKind: null,
    originPluginId: null,
    providerId: "codex",
    status: "idle",
    runtimeStatus: "idle",
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      workflows: 0,
      backgroundAgents: 0,
      backgroundCommands: 0,
      planMode: 0,
      goals: 0,
    },
    indicator: "open",
    indicatorLabel: null,
    isUnread: false,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    isArchived: false,
    archivedAt: null,
    experimental_shelvedAt: null,
    experimental_shelfSortKey: null,
    href: `/projects/${projectId}/threads/${id}`,
    isHidden: false,
    environment: null,
    host: null,
    createdAt: 1,
    updatedAt: 1,
    lastReadAt: 1,
    latestAttentionAt: 1,
    lastMessageAt: null,
    ...rest,
  };
}

type CycleInput = Omit<Partial<SidebarCycle>, "steps" | "completedAt" | "attentionKind"> & {
  key: string;
  label: string;
  steps: (Omit<
    Partial<SidebarCycle["steps"][number]>,
    "invocationId" | "threadId" | "stateId" | "stateTitle"
  > & {
    invocationId: string;
    threadId: string;
    stateId: string;
    stateTitle: string;
  })[];
  completedAt?: number | null;
  attentionKind?: "checkoff" | "needs-input" | null;
};

type InstanceInput = Omit<
  Partial<SidebarInstance>,
  "cycles" | "skippedExceptionCount" | "openCheckoffCount" | "openBlockedCount"
> & {
  instanceId: string;
  cycles?: CycleInput[];
  skippedExceptionCount?: number;
  openCheckoffCount?: number;
  openBlockedCount?: number;
};

function makeInstance(overrides: InstanceInput): SidebarInstance {
  const { cycles = [], ...rest } = overrides;

  return {
    lifecycle: "running",
    phase: "waiting",
    stateId: "watch",
    stateTitle: "Watch",
    homeThreadId: null,
    openAttentionCount: 0,
    openCheckoffCount: 0,
    openBlockedCount: 0,
    skippedExceptionCount: 0,
    activeStepThreadIds: [],
    stepThreadIds: [],
    updatedAt: 10,
    ...rest,
    cycles: cycles.map((cycle) => ({
      title: null,
      updatedAt: 10,
      completedAt: null,
      attentionKind: null,
      ...cycle,
      steps: cycle.steps.map((step) => ({
        status: "succeeded" as const,
        attempt: 1,
        dispatchedAt: 10,
        completedAt: 12,
        failureReason: null,
        dismissedAt: null,
        skipped: false,
        ...step,
      })),
    })),
  };
}

function makeMachine(
  overrides: Omit<
    Partial<SidebarMachine>,
    "instances" | "openCheckoffCount" | "openBlockedCount"
  > & {
    machineId: string;
    instances?: InstanceInput[];
    openCheckoffCount?: number;
    openBlockedCount?: number;
  },
): SidebarMachine {
  const { instances = [], ...rest } = overrides;

  return {
    projectId: "proj_1",
    name: overrides.machineId,
    openAttentionCount: 0,
    openCheckoffCount: 0,
    openBlockedCount: 0,
    instances: instances.map(makeInstance),
    updatedAt: 10,
    ...rest,
  };
}

describe("state machine sidebar groups", () => {
  test("keeps a worker check visible without a needs-input badge", () => {
    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread: vi.fn(),
      threads: [],
      machines: [
        makeMachine({
          machineId: "mch_sentry",
          instances: [
            {
              instanceId: "ins_s",
              phase: "uncertain",
              cycles: [
                {
                  key: "run_s",
                  label: "OMNYO-2V",
                  steps: [
                    {
                      invocationId: "inv_r",
                      threadId: "thr_r",
                      stateId: "reproduce",
                      stateTitle: "Replicate bug",
                      status: "uncertain",
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });

    const machine = groups[0]!.items[0]!;
    expect(machine.experimental_summaryBadges).toBeUndefined();
    expect(machine.children?.[0]).toMatchObject({
      label: "OMNYO-2V",
      experimental_subtitle: "Checking worker status",
      indicator: "runtime",
    });
  });

  test.each([
    ["timed-out", null, "Replication timed out"],
    [
      "failed",
      "This content was flagged for possible cybersecurity risk.",
      "Provider cybersecurity block",
    ],
    [
      "failed",
      "This session was not authenticated with one of your authorized hardware keys.",
      "Hardware key required",
    ],
    [
      "failed",
      "You’ve hit your usage limit. Try again at Dec 9th, 2026 3:39 AM.",
      "Usage limit until Dec 9th 3:39 AM",
    ],
    ["failed", "You've hit your usage limit. Try again later.", "Usage limit reached"],
    ["failed", "Runner unavailable", "Runner unavailable"],
    ["failed", null, "Replication failed"],
  ] as const)(
    "labels a replication stop from its recorded outcome (%s, %s)",
    (status, failureReason, expected) => {
      const groups = buildStateMachineSidebarGroups({
        projects: [makeProject()],
        pluginId: "state-machines",
        openMachine: vi.fn(),
        openThread: vi.fn(),
        threads: [],
        machines: [
          makeMachine({
            machineId: "mch_sentry",
            instances: [
              {
                instanceId: "ins_s",
                cycles: [
                  {
                    key: "run_s",
                    label: "OMNYO-19",
                    title: "?(assets/startup-shell-BYrEtISR)",
                    steps: [
                      {
                        invocationId: "inv_r",
                        threadId: "thr_r",
                        stateId: "reproduce",
                        stateTitle: "Replicate bug",
                        status,
                        failureReason,
                        skipped: true,
                      },
                    ],
                  },
                ],
              },
            ],
          }),
        ],
      });

      const run = groups[0]?.items[0]?.children?.[0];
      expect(run?.label).toBe("OMNYO-19 · startup-shell");
      expect(run?.experimental_subtitle).toBe(expected);
    },
  );

  test("labels non-reproduce step timeouts and failures cleanly", () => {
    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread: vi.fn(),
      threads: [],
      machines: [
        makeMachine({
          machineId: "mch_sentry",
          instances: [
            {
              instanceId: "ins_s",
              cycles: [
                {
                  key: "run_timeout",
                  label: "OMNYO-21",
                  title: "?(assets/startup-shell-plugins-CFJ-XVl2)",
                  updatedAt: 20,
                  steps: [
                    {
                      invocationId: "inv_fix_1",
                      threadId: "thr_fix_1",
                      stateId: "fix",
                      stateTitle: "Fix bug",
                      status: "timed-out",
                      failureReason: null,
                      skipped: true,
                    },
                  ],
                },
                {
                  key: "run_failed",
                  label: "OMNYO-22",
                  title: "?(api/v1/plugin-app-assets/0123abcd/app)",
                  updatedAt: 10,
                  steps: [
                    {
                      invocationId: "inv_fix_2",
                      threadId: "thr_fix_2",
                      stateId: "fix",
                      stateTitle: "Fix bug",
                      status: "failed",
                      failureReason: null,
                      skipped: true,
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });

    const children = groups[0]?.items[0]?.children ?? [];
    expect(children.map((c) => [c.label, c.experimental_subtitle])).toEqual([
      ["OMNYO-21 · startup-shell-plugins", "Step timed out"],
      ["OMNYO-22 · plugin app bundle", "Step failed"],
    ]);
  });

  test("hides completed-only machines with no issues and keeps active coworkers without subtitles or chevrons", () => {
    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread: vi.fn(),
      threads: [makeThread({ id: "thr_done", title: "Completed task", updatedAt: 5 })],
      machines: [
        makeMachine({
          machineId: "mch_done",
          name: "Finished One-Off",
          instances: [
            {
              instanceId: "ins_done",
              lifecycle: "completed",
              phase: null,
              stateId: "end",
              stateTitle: "Done",
              stepThreadIds: ["thr_done"],
            },
          ],
        }),
        makeMachine({
          machineId: "mch_watch",
          name: "Sentry Auto-Solve",
          instances: [
            {
              instanceId: "ins_watch",
              lifecycle: "running",
              phase: "waiting",
              stateId: "watch",
              stateTitle: "Watch Sentry",
            },
          ],
        }),
      ],
    });

    expect(groups).toHaveLength(1);
    const coworker = groups[0]!.items[0]!;
    expect(coworker.id).toBe("sm:mch_watch");
    expect(coworker.experimental_presentation).toBe("coworker");
    expect(coworker.experimental_subtitle).toBeUndefined();
    expect(coworker.experimental_badge).toBeUndefined();
    expect(coworker.experimental_defaultCollapsed).toBeUndefined();
  });

  test("projects Option C summary circle badges, flat run states, and separates finished cycles", () => {
    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread: vi.fn(),
      threads: [
        makeThread({ id: "thr_home", title: "Watcher Home", updatedAt: 10 }),
        makeThread({ id: "thr_checkoff", parentThreadId: "thr_home", updatedAt: 40 }),
        makeThread({
          id: "thr_skip",
          parentThreadId: "thr_home",
          indicator: "dependency-failed",
          updatedAt: 35,
        }),
        makeThread({
          id: "thr_running",
          parentThreadId: "thr_home",
          status: "active",
          indicator: "runtime",
          updatedAt: 30,
        }),
        makeThread({ id: "thr_done", parentThreadId: "thr_home", updatedAt: 20 }),
      ],
      machines: [
        makeMachine({
          machineId: "mch_sentry",
          name: "Omnyo Sentry Auto-Solve",
          openAttentionCount: 1,
          openCheckoffCount: 1,
          openBlockedCount: 1,
          instances: [
            {
              instanceId: "ins_s",
              lifecycle: "running",
              phase: "needs-person",
              stateId: "approve-merge",
              stateTitle: "Approve PR merge",
              homeThreadId: "thr_home",
              openAttentionCount: 1,
              openCheckoffCount: 1,
              openBlockedCount: 1,
              skippedExceptionCount: 1,
              activeStepThreadIds: ["thr_running"],
              stepThreadIds: ["thr_checkoff", "thr_skip", "thr_running", "thr_done"],
              cycles: [
                {
                  key: "run_green",
                  label: "OMNYO-M",
                  title: "PR #412 merge gate",
                  attentionKind: "checkoff",
                  updatedAt: 40,
                  steps: [
                    {
                      invocationId: "inv_g",
                      threadId: "thr_checkoff",
                      stateId: "solve",
                      stateTitle: "Solve",
                      status: "succeeded",
                    },
                  ],
                },
                {
                  key: "run_yellow",
                  label: "OMNYO-N",
                  title: "Repro harness timeout",
                  attentionKind: "needs-input",
                  updatedAt: 35,
                  steps: [
                    {
                      invocationId: "inv_y",
                      threadId: "thr_skip",
                      stateId: "reproduce",
                      stateTitle: "Reproduce",
                      status: "failed",
                      skipped: true,
                      failureReason: "Timed out",
                    },
                  ],
                },
                {
                  key: "run_blue",
                  label: "OMNYO-P",
                  title: "Fixing type narrowing",
                  updatedAt: 30,
                  steps: [
                    {
                      invocationId: "inv_r",
                      threadId: "thr_running",
                      stateId: "solve",
                      stateTitle: "Solve",
                      status: "running",
                      completedAt: null,
                    },
                  ],
                },
                {
                  key: "run_done",
                  label: "OMNYO-A",
                  title: "Old resolved fix",
                  completedAt: 22,
                  updatedAt: 22,
                  steps: [
                    {
                      invocationId: "inv_d",
                      threadId: "thr_done",
                      stateId: "solve",
                      stateTitle: "Solve",
                      status: "succeeded",
                      completedAt: 22,
                    },
                  ],
                },
              ],
            },
          ],
        }),
      ],
    });

    const coworker = groups[0]!.items[0]!;
    expect(coworker.experimental_summaryBadges).toEqual([
      { count: 1, tone: "success", label: "1 ready to check off" },
      { count: 1, tone: "warning", label: "1 needs input or skipped" },
    ]);
    expect(coworker.experimental_subtitle).toBeUndefined();
    expect(coworker.experimental_badge).toBeUndefined();

    expect(
      coworker.children?.map((child) => ({
        label: child.label,
        subtitle: child.experimental_subtitle,
        rowState: child.experimental_rowState,
        completedAt: child.experimental_completedAt,
        hasChildren: Boolean(child.children?.length),
        href: child.href,
        status: child.status,
      })),
    ).toEqual([
      {
        label: "OMNYO-M · PR #412 merge gate",
        subtitle: undefined,
        rowState: "checkoff",
        completedAt: undefined,
        hasChildren: false,
        href: "/plugins/state-machines/machines/m/mch_sentry/i/ins_s/run/run_green",
        status: undefined,
      },
      {
        label: "OMNYO-N · Repro harness timeout",
        subtitle: "Replication timed out",
        rowState: "needs-input",
        completedAt: undefined,
        hasChildren: false,
        href: "/plugins/state-machines/machines/m/mch_sentry/i/ins_s/run/run_yellow",
        status: undefined,
      },
      {
        label: "OMNYO-P · Fixing type narrowing",
        subtitle: undefined,
        rowState: "running",
        completedAt: undefined,
        hasChildren: false,
        href: "/plugins/state-machines/machines/m/mch_sentry/i/ins_s/run/run_blue",
        status: undefined,
      },
      {
        label: "OMNYO-A · Old resolved fix",
        subtitle: undefined,
        rowState: "done",
        completedAt: 22,
        hasChildren: false,
        href: "/plugins/state-machines/machines/m/mch_sentry/i/ins_s/run/run_done",
        status: { icon: "Check", label: "22" },
      },
    ]);

    expect(coworker.experimental_finishedChildren).toBeUndefined();

    // Finished threads remain claimed so they never leak into the main chat list.
    expect([...(coworker.experimental_claimedThreadIds ?? [])].sort()).toEqual([
      "thr_checkoff",
      "thr_done",
      "thr_home",
      "thr_running",
      "thr_skip",
    ]);
  });

  test("keeps item IDs unique when multiple instances share the same cycle key", () => {
    const groups = buildStateMachineSidebarGroups({
      projects: [makeProject()],
      pluginId: "state-machines",
      openMachine: vi.fn(),
      openThread: vi.fn(),
      threads: [
        makeThread({ id: "thr_home_1", title: "Root 1", updatedAt: 10 }),
        makeThread({
          id: "thr_step_1",
          title: "Step A",
          status: "active",
          indicator: "runtime",
          updatedAt: 20,
        }),
        makeThread({
          id: "thr_step_2",
          title: "Step B",
          status: "active",
          indicator: "runtime",
          updatedAt: 30,
        }),
      ],
      machines: [
        makeMachine({
          machineId: "mch_rc",
          name: "Omnyo Sentry root-cause maintenance",
          instances: [
            {
              instanceId: "ins_old",
              lifecycle: "running",
              phase: "executing",
              stateId: "investigate",
              stateTitle: "Investigate",
              homeThreadId: null,
              activeStepThreadIds: ["thr_step_1"],
              stepThreadIds: ["thr_step_1"],
              cycles: [
                {
                  key: "run_8806627f",
                  label: "Cycle shared",
                  title: "Old run",
                  updatedAt: 20,
                  steps: [
                    {
                      invocationId: "inv_1",
                      threadId: "thr_step_1",
                      stateId: "investigate",
                      stateTitle: "Investigate",
                      status: "running",
                      completedAt: null,
                    },
                  ],
                },
              ],
              updatedAt: 20,
            },
            {
              instanceId: "ins_new",
              lifecycle: "running",
              phase: "executing",
              stateId: "fix",
              stateTitle: "Fix",
              homeThreadId: "thr_home_1",
              activeStepThreadIds: ["thr_step_2"],
              stepThreadIds: ["thr_step_2"],
              cycles: [
                {
                  key: "run_8806627f",
                  label: "Cycle shared",
                  title: "New run",
                  updatedAt: 30,
                  steps: [
                    {
                      invocationId: "inv_2b",
                      threadId: "thr_step_2",
                      stateId: "fix",
                      stateTitle: "Fix",
                      status: "running",
                      completedAt: null,
                    },
                  ],
                },
              ],
              updatedAt: 30,
            },
          ],
        }),
      ],
    });

    const holder = groups[0]!.items[0]!;
    expect(holder.children?.map((child) => child.id)).toEqual([
      "sm:mch_rc:i:ins_new:c:run_8806627f",
      "sm:mch_rc:i:ins_old:c:run_8806627f",
    ]);
  });
});
