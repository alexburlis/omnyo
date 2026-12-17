import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost, makeThreadResponse } from "@omnyo/plugin-sdk/testing";
import plugin from "./server";
import { NOTIFICATION_CHANNEL, SOUND_IDS } from "./domain";

function publishedNotifications(harness: {
  inspection: { realtimeSignals: ReadonlyArray<{ channel: string; payload: unknown }> };
}) {
  return harness.inspection.realtimeSignals
    .filter((signal) => signal.channel === NOTIFICATION_CHANNEL)
    .map(
      (signal) =>
        (
          signal.payload as {
            notification: {
              id: string;
              kind: string;
              threadId: string;
              projectId: string;
              interactionId?: string;
              turnSeq?: number;
            };
          }
        ).notification,
    );
}

describe("Chime backend", () => {
  it("serves every themed sound as a WAV asset", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: { subscribe: () => () => {} },
    });
    await plugin(api);

    for (const soundId of SOUND_IDS) {
      const response = await harness.behavior.fetchHttp("GET", `/sound-${soundId}`);
      expect(response.headers.get("content-type")).toBe("audio/wav");
      expect(
        Buffer.from(await response.arrayBuffer())
          .subarray(0, 4)
          .toString(),
      ).toBe("RIFF");
    }
    await harness.lifecycle.dispose();
  });

  it("publishes lifecycle events without message content", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        subscribe: () => () => {},
        projects: { list: async () => [] },
        threads: {
          events: { list: async () => [] },
          interactions: { list: async () => [] },
          get: async () => makeThreadResponse({ id: "thread-1", projectId: "project-1" }),
        },
      },
    });
    await api.storage.kv.set("config", { eventEnabled: { started: true } });
    await plugin(api);

    await harness.behavior.emitThreadEvent("thread.active", {
      thread: makeThreadResponse({ id: "thread-1", projectId: "project-1" }),
    });
    const notifications = publishedNotifications(harness);

    expect(notifications).toEqual([
      expect.objectContaining({
        id: expect.any(String),
        kind: "started",
        threadId: "thread-1",
        projectId: "project-1",
      }),
    ]);
    expect(JSON.stringify(harness.inspection.realtimeSignals)).not.toContain("message");
    await harness.lifecycle.dispose();
  });

  it("honours muted projects before queueing", async () => {
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: { subscribe: () => () => {} },
    });
    await plugin(api);
    await harness.behavior.callRpc("updateConfig", {
      enabled: true,
      volume: 0.5,
      deliveryMode: "client",
      muteVisibleThread: false,
      mutedProjectIds: ["project-1"],
      eventEnabled: {
        started: true,
        completed: true,
        question: true,
        approval: true,
        failed: true,
        cancelled: true,
      },
      eventSounds: {
        started: "soft-rise",
        completed: "warm-resolve",
        question: "clear-question",
        approval: "gentle-knock",
        failed: "low-warning",
        cancelled: "soft-stop",
      },
    });
    expect(
      await harness.behavior.callRpc("nativeSound", { kind: "completed", projectId: "project-1" }),
    ).toEqual({ sound: null });
    expect(
      await harness.behavior.callRpc("nativeSound", { kind: "approval", projectId: "project-2" }),
    ).toEqual({ sound: "gentle-knock" });
    await harness.behavior.emitThreadEvent("thread.active", {
      thread: makeThreadResponse({ id: "thread-1", projectId: "project-1" }),
    });
    expect(publishedNotifications(harness)).toEqual([]);
    await harness.lifecycle.dispose();
  });

  it("publishes each pending interaction once", async () => {
    let changed: ((event: { id?: string; changes: readonly string[] }) => void) | undefined;
    const interactions = [
      {
        id: "interaction-1",
        status: "pending",
        payload: { kind: "user_question" },
      },
    ];
    const thread = makeThreadResponse({ id: "thread-1", projectId: "project-1" });
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        subscribe: ((args: { callback: typeof changed }) => {
          changed = args.callback;
          return () => {};
        }) as never,
        threads: {
          interactions: { list: async () => interactions as never },
          get: async () => thread,
        },
        experimental_attention: { history: async () => ({ questions: [], callbacks: [] }) },
      },
    });
    await plugin(api);

    changed?.({ id: "thread-1", changes: ["interactions-changed"] });
    changed?.({ id: "thread-1", changes: ["interactions-changed"] });

    await vi.waitFor(() => {
      expect(publishedNotifications(harness)).toEqual([
        expect.objectContaining({ kind: "question", interactionId: "interaction-1" }),
      ]);
    });
    await harness.lifecycle.dispose();
  });

  it("publishes pending questions and approvals immediately on interaction.pending without duplicate scan chimes", async () => {
    const interactions = [
      {
        id: "interaction-1",
        threadId: "thread-1",
        status: "pending",
        payload: { kind: "user_question" },
      },
    ];
    const thread = makeThreadResponse({ id: "thread-1", projectId: "project-1" });
    let changed: ((event: { id?: string; changes: readonly string[] }) => void) | undefined;
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        subscribe: ((args: { callback: typeof changed }) => {
          changed = args.callback;
          return () => {};
        }) as never,
        threads: {
          interactions: { list: async () => interactions as never },
          get: async () => thread,
        },
        experimental_attention: { history: async () => ({ questions: [], callbacks: [] }) },
      },
    });
    await plugin(api);

    await harness.behavior.emitThreadEvent("interaction.pending", {
      thread,
      interaction: interactions[0] as never,
    });
    await harness.behavior.emitThreadEvent("interaction.pending", {
      thread,
      interaction: {
        id: "interaction-2",
        threadId: "thread-1",
        status: "pending",
        payload: { kind: "approval" },
      } as never,
    });
    await harness.behavior.emitThreadEvent("interaction.pending", {
      thread,
      interaction: {
        id: "interaction-3",
        threadId: "thread-1",
        status: "pending",
        payload: { kind: "plugin" },
      } as never,
    });
    changed?.({ id: "thread-1", changes: ["interactions-changed"] });

    await vi.waitFor(() => {
      expect(publishedNotifications(harness)).toEqual([
        expect.objectContaining({ kind: "question", interactionId: "interaction-1" }),
        expect.objectContaining({ kind: "approval", interactionId: "interaction-2" }),
      ]);
    });
    await harness.lifecycle.dispose();
  });

  it("chimes once for each newly opened Omnyo question, optional or required", async () => {
    let changed: ((event: { id?: string; changes: readonly string[] }) => void) | undefined;
    const now = Date.now();
    const question = (
      id: string,
      mode: "optional" | "required",
      state: string,
      createdAt: number,
    ) => ({
      id,
      threadId: "thread-1",
      revision: 1,
      question: { prompt: `Question ${id}`, mode, options: [] },
      state,
      answer: null,
      queuedMessageId: null,
      createdAt,
      updatedAt: createdAt,
    });
    const questions = [
      question("optional", "optional", "open", now),
      question("stale", "required", "open", now - 10 * 60_000),
      question("answered", "required", "answered", now),
    ];
    let scans = 0;
    const thread = makeThreadResponse({ id: "thread-1", projectId: "project-1" });
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        subscribe: ((args: { callback: typeof changed }) => {
          changed = args.callback;
          return () => {};
        }) as never,
        threads: {
          interactions: { list: async () => [] },
          get: async () => thread,
        },
        experimental_attention: {
          history: async () => {
            scans += 1;
            return { questions: [...questions], callbacks: [] } as never;
          },
        },
      },
    });
    await plugin(api);

    const published = async () => publishedNotifications(harness);

    changed?.({ id: "thread-1", changes: ["interactions-changed"] });
    await vi.waitFor(async () =>
      expect(await published()).toEqual([
        expect.objectContaining({ kind: "question", interactionId: "question:optional" }),
      ]),
    );
    questions.push(question("required", "required", "open", now));
    changed?.({ id: "thread-1", changes: ["interactions-changed"] });
    changed?.({ id: "thread-1", changes: ["interactions-changed"] });
    await vi.waitFor(() => expect(scans).toBeGreaterThanOrEqual(2));

    await vi.waitFor(async () =>
      expect(await published()).toEqual([
        expect.objectContaining({ kind: "question", interactionId: "question:optional" }),
        expect.objectContaining({ kind: "question", interactionId: "question:required" }),
      ]),
    );
    await harness.lifecycle.dispose();
  });
});

function completedTurnEvents(threadId: string, status: "completed" | "failed" = "completed") {
  return [
    {
      id: "event-1",
      threadId,
      seq: 99,
      createdAt: Date.now(),
      scope: { kind: "turn" as const, turnId: "turn-1" },
      type: "turn/completed",
      data: { status, providerThreadId: "provider-thread-1" },
    },
  ];
}

function completedThreadsSdk(getThread: () => ReturnType<typeof makeThreadResponse>) {
  return {
    get: async () => getThread(),
    interactions: { list: async () => [] },
    events: {
      list: async (args: { types?: readonly string[] }) =>
        args.types?.includes("thread/goal/updated") ? [] : completedTurnEvents(getThread().id),
    },
  };
}

function sidebarSdk(readThread: () => ReturnType<typeof makeThreadResponse>) {
  return {
    projects: {
      sidebarBootstrap: async () =>
        ({
          sections: [],
          personalProject: { threads: [] },
          projects: [
            {
              threads: [
                {
                  ...readThread(),
                  queuedWork: "none",
                  hasPendingInteraction: false,
                  lastReadAt: 0,
                  latestAttentionAt: 1,
                  activity: {
                    activeBackgroundAgentCount: 0,
                    activeBackgroundCommandCount: 0,
                    activeWorkflowCount: 0,
                    activePlanModeCount: 0,
                    activeGoalCount: 0,
                  },
                },
              ],
            },
          ],
        }) as never,
    },
    plugins: { list: async () => ({ plugins: [] }) as never },
    experimental_attention: {
      history: async () =>
        ({
          callbackMarker: null,
          cleared: false,
          callbacks: [],
          questions: [],
        }) as never,
    },
  };
}

describe("completion delivery", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["hidden helper", { visibility: "hidden" }],
    ["resumed turn", { status: "active", runtime: { displayStatus: "active" } }],
    ["active runtime", { runtime: { displayStatus: "active" } }],
    ["queued continuation", { queuedMessageCount: 1 }],
    ["background work", { activeBackgroundAgentCount: 1 }],
  ] as const)("does not report completion for %s", async (_name, overrides) => {
    vi.useFakeTimers();
    const idle = makeThreadResponse({
      id: "thread-1",
      projectId: "project-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    const current = makeThreadResponse({ ...idle, ...overrides });
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        subscribe: () => () => {},
        ...sidebarSdk(() => current),
        threads: {
          get: async () => current,
          interactions: { list: async () => [] },
          events: {
            list: async (args) =>
              args.types?.includes("thread/goal/updated") ? [] : completedTurnEvents(idle.id),
          },
        },
      },
    });
    await plugin(api);
    try {
      await harness.behavior.emitThreadEvent("thread.idle", {
        thread: current.visibility === "hidden" ? current : idle,
        lastAssistantText: "done",
      });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(publishedNotifications(harness)).toEqual([]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it.each([
    "missing history",
    "newer turn",
    "failed turn",
    "provider interruption",
    "history failure",
    "pending question",
    "active goal",
  ])("does not report completion for %s", async (scenario) => {
    vi.useFakeTimers();
    const thread = makeThreadResponse({
      id: "thread-1",
      projectId: "project-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        subscribe: () => () => {},
        ...sidebarSdk(() => thread),
        threads: {
          get: async () => thread,
          interactions: {
            list: async () =>
              scenario === "pending question"
                ? ([{ id: "q1", status: "pending", payload: { kind: "user_question" } }] as never)
                : [],
          },
          events: {
            list: async (args) => {
              if (scenario === "history failure") throw new Error("history unavailable");
              if (args.types?.includes("thread/goal/updated"))
                return scenario === "active goal"
                  ? [
                      {
                        id: "goal-1",
                        threadId: thread.id,
                        seq: 98,
                        createdAt: Date.now(),
                        scope: { kind: "thread" },
                        type: "thread/goal/updated",
                        data: {
                          providerThreadId: "provider-thread-1",
                          status: "active",
                          objective: "finish",
                          tokenBudget: null,
                          tokensUsed: 1,
                          timeUsedSeconds: 1,
                        },
                      },
                    ]
                  : [];
              if (scenario === "missing history") return [];
              const base = {
                id: "event-1",
                threadId: thread.id,
                seq: 99,
                createdAt: Date.now(),
                scope: { kind: "turn" as const, turnId: "turn-1" },
              };
              if (scenario === "provider interruption")
                return [
                  {
                    ...base,
                    type: "system/thread/interrupted",
                    data: { reason: "provider-turn-idle" },
                  },
                ];
              if (scenario === "newer turn")
                return [
                  ...completedTurnEvents(thread.id),
                  {
                    ...base,
                    id: "event-2",
                    seq: 100,
                    type: "turn/started",
                    data: { providerThreadId: "provider-thread-1" },
                  },
                ];

              return completedTurnEvents(
                thread.id,
                scenario === "failed turn" ? "failed" : "completed",
              );
            },
          },
        },
      },
    });
    await plugin(api);
    try {
      await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "done" });
      await vi.advanceTimersByTimeAsync(2_000);
      expect(publishedNotifications(harness)).toEqual([]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("validates the same completed turn again at playback", async () => {
    vi.useFakeTimers();
    let thread = makeThreadResponse({
      id: "thread-1",
      projectId: "project-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        subscribe: () => () => {},
        ...sidebarSdk(() => thread),
        threads: completedThreadsSdk(() => thread),
      },
    });
    await plugin(api);
    try {
      await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "done" });
      await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "done" });
      const notifications = publishedNotifications(harness);
      expect(notifications).toHaveLength(1);
      expect(notifications[0]).toMatchObject({ kind: "completed", turnSeq: 99 });
      expect(
        await (
          await harness.behavior.fetchHttp("GET", "/completion?threadId=thread-1&turnSeq=99")
        ).json(),
      ).toEqual({ play: true });
      expect(
        await (
          await harness.behavior.fetchHttp("GET", "/completion?threadId=thread-1&turnSeq=98")
        ).json(),
      ).toEqual({ play: false });
      thread = makeThreadResponse({
        ...thread,
        status: "active",
        runtime: { displayStatus: "active" },
      });
      expect(
        await (
          await harness.behavior.fetchHttp("GET", "/completion?threadId=thread-1&turnSeq=99")
        ).json(),
      ).toEqual({ play: false });
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});

describe("sidebar completion agreement", () => {
  it.each([
    "background command",
    "workflow",
    "plan mode",
    "goal activity",
    "already read",
    "failed queued send",
    "pending sidebar input",
    "missing sidebar row",
    "unavailable sidebar",
    "native callback wait",
    "native open question",
    "open decision",
    "unavailable decisions",
    "legacy needs-you enabled with zero RPCs",
    "settled unread success",
  ])("matches the green rule for %s", async (scenario) => {
    const thread = makeThreadResponse({
      id: "thread-1",
      projectId: "project-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    const base = sidebarSdk(() => thread);
    const originalBootstrap = base.projects.sidebarBootstrap;
    const pluginStates =
      scenario === "open decision" || scenario === "unavailable decisions"
        ? [
            {
              id: "decisions",
              enabled: true,
              status: scenario === "unavailable decisions" ? "failed" : "running",
            },
          ]
        : scenario === "legacy needs-you enabled with zero RPCs"
          ? [{ id: "needs-you", enabled: true, status: "running" }]
          : [];
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        subscribe: () => () => {},
        experimental_attention: {
          history: async () =>
            ({
              callbackMarker: null,
              cleared: false,
              callbacks:
                scenario === "native callback wait"
                  ? [
                      {
                        id: "cb-1",
                        threadId: thread.id,
                        afterSeq: 1,
                        createdAt: Date.now(),
                        matchText: "",
                        reason: "waiting",
                        sourceState: "working",
                        sourceThreadId: "worker-1",
                        sourceTitle: "Worker",
                      },
                    ]
                  : [],
              questions:
                scenario === "native open question"
                  ? [{ id: "q-1", state: "open", createdAt: Date.now() }]
                  : [],
            }) as never,
        },
        projects: {
          sidebarBootstrap: async () => {
            if (scenario === "unavailable sidebar") throw new Error("sidebar unavailable");
            const bootstrap = (await originalBootstrap()) as {
              projects: Array<{
                threads: Array<{
                  activity: Record<string, number>;
                  lastReadAt: number;
                  latestAttentionAt: number;
                  queuedWork: string;
                  hasPendingInteraction: boolean;
                }>;
              }>;
            };
            const row = bootstrap.projects[0].threads[0];
            const activityKey = {
              "background command": "activeBackgroundCommandCount",
              workflow: "activeWorkflowCount",
              "plan mode": "activePlanModeCount",
              "goal activity": "activeGoalCount",
            }[scenario];
            if (activityKey) row.activity[activityKey] = 3;
            if (scenario === "already read") row.lastReadAt = row.latestAttentionAt;
            if (scenario === "failed queued send") row.queuedWork = "failed";
            if (scenario === "pending sidebar input") row.hasPendingInteraction = true;
            if (scenario === "missing sidebar row") bootstrap.projects[0].threads = [];
            return bootstrap as never;
          },
        },
        plugins: {
          list: async () => ({ plugins: pluginStates }) as never,
          callRpc: async (args) => {
            if (args.pluginId === "needs-you") {
              throw new Error("needs-you registers no RPCs");
            }
            if (args.method === "open_index")
              return {
                threads: scenario === "open decision" ? [{ threadId: thread.id, count: 1 }] : [],
              } as never;
            throw new Error("unexpected RPC");
          },
        },
        threads: completedThreadsSdk(() => thread),
      },
    });
    await plugin(api);
    try {
      await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "done" });
      const notifications = publishedNotifications(harness);
      const expectsPlay =
        scenario === "settled unread success" ||
        scenario === "legacy needs-you enabled with zero RPCs";
      expect(notifications).toHaveLength(expectsPlay ? 1 : 0);
      if (scenario === "legacy needs-you enabled with zero RPCs") {
        const completion = await harness.behavior.fetchHttp(
          "GET",
          "/completion?threadId=thread-1&turnSeq=99",
        );
        expect(completion.status).toBe(200);
        expect(await completion.json()).toEqual({ play: true });
      }
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});

describe("completion after remaining work", () => {
  it("waits for background commands, rechecks playback, and emits once when they finish", async () => {
    let activeCommands = 3;
    let changed:
      | ((event: {
          id: string;
          changes: string[];
          metadata?: { backgroundActivityChanged: boolean };
        }) => void)
      | undefined;
    const thread = makeThreadResponse({
      id: "thread-1",
      projectId: "project-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    const base = sidebarSdk(() => thread);
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        ...base,
        subscribe: ((args: { callback: typeof changed }) => {
          changed = args.callback;
          return () => {};
        }) as never,
        projects: {
          sidebarBootstrap: async () => {
            const result = (await base.projects.sidebarBootstrap()) as {
              projects: Array<{
                threads: Array<{ activity: { activeBackgroundCommandCount: number } }>;
              }>;
            };
            result.projects[0].threads[0].activity.activeBackgroundCommandCount = activeCommands;
            return result as never;
          },
        },
        threads: completedThreadsSdk(() => thread),
      },
    });
    await plugin(api);
    try {
      await harness.behavior.emitThreadEvent("thread.idle", { thread, lastAssistantText: "done" });
      expect(publishedNotifications(harness)).toHaveLength(0);
      activeCommands = 0;
      changed?.({
        id: thread.id,
        changes: ["status-changed"],
        metadata: { backgroundActivityChanged: true },
      });
      await vi.waitFor(() => expect(publishedNotifications(harness)).toHaveLength(1));
      activeCommands = 1;
      expect(
        await (
          await harness.behavior.fetchHttp("GET", "/completion?threadId=thread-1&turnSeq=99")
        ).json(),
      ).toEqual({ play: false });
      activeCommands = 0;
      changed?.({
        id: thread.id,
        changes: ["status-changed"],
        metadata: { backgroundActivityChanged: true },
      });
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(publishedNotifications(harness)).toHaveLength(1);
    } finally {
      await harness.lifecycle.dispose();
    }
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("explicit state machine concurrency invariants", () => {
  it("coalesces concurrent recheckCompletion SDK waterfalls", async () => {
    let activeCommands = 3;
    let sidebarCalls = 0;
    let firstGate = deferred<void>();
    let changed:
      | ((event: {
          id: string;
          changes: string[];
          metadata?: { backgroundActivityChanged: boolean };
        }) => void)
      | undefined;
    const thread = makeThreadResponse({
      id: "thread-1",
      projectId: "project-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    const base = sidebarSdk(() => thread);
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        ...base,
        subscribe: ((args: { callback: typeof changed }) => {
          changed = args.callback;
          return () => {};
        }) as never,
        projects: {
          sidebarBootstrap: async () => {
            sidebarCalls += 1;
            const snapshot = activeCommands;
            if (sidebarCalls === 1) await firstGate.promise;
            const result = (await base.projects.sidebarBootstrap()) as {
              projects: Array<{
                threads: Array<{ activity: { activeBackgroundCommandCount: number } }>;
              }>;
            };
            result.projects[0].threads[0].activity.activeBackgroundCommandCount = snapshot;
            return result as never;
          },
        },
        threads: completedThreadsSdk(() => thread),
      },
    });
    await plugin(api);
    try {
      const idlePromise = harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "done",
      });
      await vi.waitFor(() => expect(sidebarCalls).toBe(1));

      activeCommands = 0;
      for (let i = 0; i < 5; i += 1) {
        changed?.({
          id: thread.id,
          changes: ["status-changed"],
          metadata: { backgroundActivityChanged: true },
        });
      }

      firstGate.resolve();
      await idlePromise;
      await vi.waitFor(() => expect(publishedNotifications(harness)).toHaveLength(1));
      expect(sidebarCalls).toBe(2);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("drops stale thread.idle completion when thread.active fires mid-verification", async () => {
    const turnEventsGate = deferred<ReturnType<typeof completedTurnEvents>>();
    const thread = makeThreadResponse({
      id: "thread-1",
      projectId: "project-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    let changed: ((event: { id: string; changes: string[] }) => void) | undefined;
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        ...sidebarSdk(() => thread),
        subscribe: ((args: { callback: typeof changed }) => {
          changed = args.callback;
          return () => {};
        }) as never,
        threads: {
          get: async () => thread,
          interactions: { list: async () => [] },
          events: {
            list: async (args) => {
              if (args.types?.includes("thread/goal/updated")) return [];
              return turnEventsGate.promise;
            },
          },
        },
      },
    });
    await plugin(api);
    try {
      const idlePromise = harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "done",
      });
      await harness.behavior.emitThreadEvent("thread.active", {
        thread: makeThreadResponse({
          ...thread,
          status: "active",
          runtime: { displayStatus: "active" },
        }),
      });
      turnEventsGate.resolve(completedTurnEvents(thread.id));
      await idlePromise;

      changed?.({ id: thread.id, changes: ["status-changed"] });
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(publishedNotifications(harness)).toEqual([]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("prevents post-archive and post-delete resurrection of completions and interaction scans", async () => {
    const interactionsGate =
      deferred<Array<{ id: string; status: string; payload: { kind: string } }>>();
    const completionGetGate = deferred<ReturnType<typeof makeThreadResponse>>();
    let changed: ((event: { id: string; changes: string[] }) => void) | undefined;
    const thread = makeThreadResponse({
      id: "thread-1",
      projectId: "project-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    let gatedGet = false;
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        ...sidebarSdk(() => thread),
        subscribe: ((args: { callback: typeof changed }) => {
          changed = args.callback;
          return () => {};
        }) as never,
        threads: {
          get: async () => (gatedGet ? completionGetGate.promise : thread),
          interactions: { list: async () => interactionsGate.promise as never },
          events: {
            list: async (args) =>
              args.types?.includes("thread/goal/updated") ? [] : completedTurnEvents(thread.id),
          },
        },
      },
    });
    await plugin(api);
    try {
      changed?.({ id: thread.id, changes: ["interactions-changed"] });
      await harness.behavior.emitThreadEvent("thread.archived", { thread });
      interactionsGate.resolve([
        { id: "interaction-1", status: "pending", payload: { kind: "user_question" } },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 25));
      expect(publishedNotifications(harness)).toEqual([]);

      gatedGet = true;
      const idlePromise = harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "done",
      });
      await harness.behavior.emitThreadEvent("thread.deleted", { thread });
      completionGetGate.resolve(thread);
      await idlePromise;
      expect(publishedNotifications(harness)).toEqual([]);
    } finally {
      await harness.lifecycle.dispose();
    }
  });

  it("suppresses post-dispose chimes when in-flight SDK work resolves after dispose", async () => {
    vi.useFakeTimers();
    const turnEventsGate = deferred<ReturnType<typeof completedTurnEvents>>();
    const thread = makeThreadResponse({
      id: "thread-1",
      projectId: "project-1",
      status: "idle",
      runtime: { displayStatus: "idle" },
    });
    let getCalls = 0;
    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        ...sidebarSdk(() => thread),
        subscribe: () => () => {},
        threads: {
          get: async () => {
            getCalls += 1;
            return thread;
          },
          interactions: { list: async () => [] },
          events: {
            list: async (args) => {
              if (args.types?.includes("thread/goal/updated")) return [];
              return turnEventsGate.promise;
            },
          },
        },
      },
    });
    const kvGetSpy = vi.spyOn(api.storage.kv, "get");
    try {
      await plugin(api);

      const idlePromise = harness.behavior.emitThreadEvent("thread.idle", {
        thread,
        lastAssistantText: "done",
      });
      await harness.lifecycle.dispose();
      const getCallsAtDispose = getCalls;
      const kvCallsAtDispose = kvGetSpy.mock.calls.length;

      turnEventsGate.resolve(completedTurnEvents(thread.id));
      await idlePromise;

      expect(getCalls).toBe(getCallsAtDispose);
      expect(kvGetSpy.mock.calls.length).toBe(kvCallsAtDispose);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("suppresses duplicate chimes for active pending interactions with the same signature and re-chimes after resolution", async () => {
    let changed: ((event: { id?: string; changes: readonly string[] }) => void) | undefined;
    const thread = makeThreadResponse({ id: "thread-1", projectId: "project-1" });
    let activeInteractions: Array<{
      id: string;
      threadId: string;
      status: string;
      payload: unknown;
    }> = [
      {
        id: "interaction-1",
        threadId: "thread-1",
        status: "pending",
        payload: {
          kind: "approval",
          reason: "Run command",
          availableDecisions: ["allow_once", "deny"],
          subject: { kind: "command", itemId: "item-1", command: "pnpm test" },
        },
      },
      {
        id: "interaction-2",
        threadId: "thread-1",
        status: "pending",
        payload: {
          kind: "approval",
          reason: "Run command",
          availableDecisions: ["allow_once", "deny"],
          subject: { kind: "command", itemId: "item-2", command: "pnpm test" },
        },
      },
    ];

    const { api, harness } = createFakePluginHost({
      pluginId: "chime",
      sdk: {
        subscribe: ((args: { callback: typeof changed }) => {
          changed = args.callback;
          return () => {};
        }) as never,
        threads: {
          interactions: { list: async () => activeInteractions as never },
          get: async () => thread,
        },
        experimental_attention: { history: async () => ({ questions: [], callbacks: [] }) },
      },
    });
    await plugin(api);

    await harness.behavior.emitThreadEvent("interaction.pending", {
      thread,
      interaction: activeInteractions[0] as never,
    });
    await harness.behavior.emitThreadEvent("interaction.pending", {
      thread,
      interaction: activeInteractions[1] as never,
    });
    changed?.({ id: "thread-1", changes: ["interactions-changed"] });
    await vi.waitFor(() => {
      expect(publishedNotifications(harness)).toHaveLength(1);
    });

    const distinctInteraction = {
      id: "interaction-3",
      threadId: "thread-1",
      status: "pending",
      payload: {
        kind: "user_question",
        questions: [{ id: "q1", prompt: "Proceed with deploy?", multiSelect: false, allowFreeText: true }],
      },
    };
    activeInteractions = [...activeInteractions, distinctInteraction];
    await harness.behavior.emitThreadEvent("interaction.pending", {
      thread,
      interaction: distinctInteraction as never,
    });
    await vi.waitFor(() => {
      expect(publishedNotifications(harness)).toHaveLength(2);
    });

    activeInteractions = [];
    changed?.({ id: "thread-1", changes: ["interactions-changed"] });
    await new Promise((resolve) => setTimeout(resolve, 25));

    const postResolveRepeat = {
      id: "interaction-4",
      threadId: "thread-1",
      status: "pending",
      payload: {
        kind: "approval",
        reason: "Run command",
        availableDecisions: ["allow_once", "deny"],
        subject: { kind: "command", itemId: "item-4", command: "pnpm test" },
      },
    };
    activeInteractions = [postResolveRepeat];
    await harness.behavior.emitThreadEvent("interaction.pending", {
      thread,
      interaction: postResolveRepeat as never,
    });
    await vi.waitFor(() => {
      expect(publishedNotifications(harness)).toHaveLength(3);
    });
    expect(publishedNotifications(harness).map((n) => n.interactionId)).toEqual([
      "interaction-1",
      "interaction-3",
      "interaction-4",
    ]);

    await harness.lifecycle.dispose();
  });
});
