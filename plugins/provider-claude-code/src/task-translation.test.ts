import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ThreadEvent,
  ThreadEventBackgroundTaskItem,
  ThreadEventItem,
} from "@omnyo/plugin-sdk/provider-bridge/testing";
import {
  TURN_1,
  TURN_2,
  assistantText,
  createClaudeDeltaHarness,
  loadFixture,
  loadSessionFixture,
  sdkMsg,
  spawningToolUseFor,
  spawningToolUseMessage,
  threadScope,
  toolResult,
  turnScope,
} from "./delta-test-harness.js";

const STEP_MS = 501;

const isBackgroundTaskItem = (
  item: ThreadEventItem,
): item is ThreadEventBackgroundTaskItem => item.type === "backgroundTask";

function backgroundTaskItem(event: ThreadEvent): ThreadEventBackgroundTaskItem {
  if (
    (event.type === "item/started" ||
      event.type === "item/backgroundTask/progress" ||
      event.type === "item/backgroundTask/completed") &&
    isBackgroundTaskItem(event.item)
  ) {
    return event.item;
  }

  throw new Error(`Event ${event.type} did not carry a backgroundTask item`);
}

const TASK_EVENTS = new Set([
  "item/backgroundTask/progress",
  "item/backgroundTask/completed",
]);

const collectTaskEvents = (events: ThreadEvent[]) =>
  events.filter(
    (e) =>
      TASK_EVENTS.has(e.type) ||
      (e.type === "item/started" && isBackgroundTaskItem(e.item)),
  );

const endTurn = (subtype = "end_turn") => ({
  type: "result",
  subtype,
  session_id: "sess-1",
});

const taskUpdated = (
  task_id: string,
  patch: Record<string, unknown>,
  uuid = "u-1",
) => ({
  type: "system",
  subtype: "task_updated",
  task_id,
  patch,
  uuid,
  session_id: "s-1",
});

const taskStartedMsg = (fields: Record<string, unknown>) => ({
  type: "system",
  subtype: "task_started",
  session_id: "s-1",
  ...fields,
});

const taskNotifiedMsg = (fields: Record<string, unknown>) => ({
  type: "system",
  subtype: "task_notification",
  output_file: "",
  session_id: "s-1",
  ...fields,
});

describe("claude-code background task translation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);

  const setupTask = (
    fixtureName: string,
    opts?: {
      threadId?: string;
      intro?: string;
      startedPatch?: Record<string, unknown>;
    },
  ) => {
    const harness = createClaudeDeltaHarness();
    const ctx = { threadId: opts?.threadId ?? "omnyo-thread-1" };

    if (opts?.intro !== undefined) {
      harness.translate(assistantText(opts.intro), ctx);
    }

    const fixture = loadFixture(fixtureName);

    harness.translate(spawningToolUseFor(fixture), ctx);

    const started = harness.translate(
      opts?.startedPatch ? { ...fixture, ...opts.startedPatch } : fixture,
      ctx,
    );

    return { harness, ctx, started };
  };

  function startShellTask(
    harness: ReturnType<typeof createClaudeDeltaHarness>,
    taskId: string,
    toolUseId: string,
    isBackgrounded?: boolean,
  ) {
    const ctx = { threadId: "omnyo-thread-1" };

    harness.translate(
      spawningToolUseMessage({
        toolUseId,
        toolName: "Bash",
        input: { command: "pnpm exec vitest run" },
      }),
      ctx,
    );

    return harness.translate(
      taskStartedMsg({
        task_id: taskId,
        tool_use_id: toolUseId,
        description: "Run the focused tests",
        task_type: "local_bash",
        ...(isBackgrounded !== undefined
          ? { is_backgrounded: isBackgrounded }
          : {}),
        uuid: `${taskId}-started`,
      }),
      ctx,
    );
  }

  const shellNotified = (taskId: string, toolUseId: string) =>
    taskNotifiedMsg({
      task_id: taskId,
      tool_use_id: toolUseId,
      status: "completed",
      summary: "Command completed",
      uuid: `${taskId}-notified`,
    });

  const shellLifecycle = (taskId: string, toolUseId: string) => [
    {
      type: "system",
      subtype: "task_progress",
      task_id: taskId,
      tool_use_id: toolUseId,
      description: "Run the focused tests",
      usage: { total_tokens: 0, tool_uses: 0, duration_ms: 900 },
      uuid: `${taskId}-progress`,
      session_id: "s-1",
    },
    taskUpdated(
      taskId,
      { status: "completed", end_time: 1 },
      `${taskId}-updated`,
    ),
    shellNotified(taskId, toolUseId),
  ];

  const translateAll = (
    harness: ReturnType<typeof createClaudeDeltaHarness>,
    messages: Record<string, unknown>[],
    ctx = { threadId: "omnyo-thread-1" },
  ) =>
    messages.flatMap((msg) => {
      advance(STEP_MS);

      return harness.translate(msg, ctx);
    });

  it("translates a captured workflow session into one started/progress/completed lifecycle", () => {
    const harness = createClaudeDeltaHarness();

    const taskEvents = collectTaskEvents(
      translateAll(harness, loadSessionFixture("workflow-mini.ndjson")),
    );

    const started = taskEvents.filter((e) => e.type === "item/started");

    const progress = taskEvents.filter(
      (e) => e.type === "item/backgroundTask/progress",
    );

    const completed = taskEvents.filter(
      (e) => e.type === "item/backgroundTask/completed",
    );

    expect(started).toHaveLength(1);
    expect(progress.length).toBeGreaterThanOrEqual(1);
    expect(completed).toHaveLength(1);

    expect(backgroundTaskItem(started[0]!)).toMatchObject({
      id: harness.itemId("task:wu7ol9ras", "omnyo-thread-1"),
      taskType: "local_workflow",
      workflowName: "fixture-mini",
      status: "pending",
      taskStatus: "running",
      skipTranscript: false,
      parentToolCallId: harness.itemId(
        "toolu_012BkJCmbBgNqL6SXPKNfPvE",
        "omnyo-thread-1",
      ),
    });
    expect(started[0]!.scope.kind).toBe("turn");

    for (const event of [...progress, ...completed]) {
      expect(event.scope).toEqual(threadScope());
    }

    const finalItem = backgroundTaskItem(completed[0]!);
    expect(finalItem.status).toBe("completed");
    expect(finalItem.taskStatus).toBe("completed");
    expect(finalItem.summary).toBe(
      'Dynamic workflow "Tiny fixture workflow for BB capture" completed',
    );
    expect(finalItem.usage).toEqual({
      totalTokens: 26674,
      toolUses: 0,
      durationMs: 3277,
    });
    expect(finalItem.workflow?.agents.map((a) => a.label)).toEqual([
      "alpha",
      "bravo",
      "combine",
    ]);
    expect(finalItem.workflow?.agents.map((a) => a.state)).toEqual([
      "done",
      "done",
      "done",
    ]);
    expect(finalItem.workflow?.phases.map((p) => p.title)).toEqual([
      "Scan",
      "Summarize",
    ]);
  });

  it("folds delta batches: agents from earlier batches survive later partial batches", () => {
    const { harness, ctx } = setupTask("task-started-workflow.json");
    advance(STEP_MS);

    const batch1 = harness.translate(
      loadFixture("task-progress-workflow-batch1.json"),
      ctx,
    );

    expect(backgroundTaskItem(batch1[0]!).workflow?.agents).toHaveLength(2);

    advance(STEP_MS);

    const batch2Item = backgroundTaskItem(
      harness.translate(
        loadFixture("task-progress-workflow-delta.json"),
        ctx,
      )[0]!,
    );

    expect(batch2Item.workflow?.agents.map((a) => a.label)).toEqual([
      "alpha",
      "bravo",
    ]);
    expect(batch2Item.workflow?.agents[0]).toMatchObject({
      state: "running",
      tokens: 8886,
    });
    expect(batch2Item.workflow?.agents[1]).toMatchObject({
      state: "running",
      label: "bravo",
    });
    expect(batch2Item.workflow?.agents[1]?.tokens).toBeUndefined();
    expect(batch2Item.workflow?.phases).toHaveLength(2);
  });

  it("throttles progress events but flushes status transitions immediately", () => {
    const { harness, ctx } = setupTask("task-started-workflow.json");
    advance(100);
    expect(
      collectTaskEvents(
        harness.translate(
          loadFixture("task-progress-workflow-batch1.json"),
          ctx,
        ),
      ),
    ).toHaveLength(0);

    advance(100);

    const updatedTaskEvents = collectTaskEvents(
      harness.translate(taskUpdated("wu7ol9ras", { status: "paused" }), ctx),
    );

    expect(updatedTaskEvents).toHaveLength(1);
    const pausedItem = backgroundTaskItem(updatedTaskEvents[0]!);
    expect(pausedItem.taskStatus).toBe("paused");
    expect(pausedItem.status).toBe("pending");
    expect(pausedItem.workflow?.agents).toHaveLength(2);

    advance(STEP_MS);
    expect(
      collectTaskEvents(
        harness.translate(
          loadFixture("task-progress-workflow-delta.json"),
          ctx,
        ),
      ),
    ).toHaveLength(1);
  });

  it("maps killed to a failed item and stopped to an interrupted item", () => {
    const { harness, ctx } = setupTask("task-started-workflow.json");

    const killedItem = backgroundTaskItem(
      collectTaskEvents(
        harness.translate(
          taskUpdated("wu7ol9ras", {
            status: "killed",
            error: "killed by user",
          }),
          ctx,
        ),
      )[0]!,
    );

    expect(killedItem.status).toBe("failed");
    expect(killedItem.taskStatus).toBe("killed");
    expect(killedItem.error).toBe("killed by user");

    const stoppedEvents = collectTaskEvents(
      harness.translate(
        taskNotifiedMsg({
          task_id: "wu7ol9ras",
          status: "stopped",
          summary: "Dynamic workflow stopped",
          uuid: "u-2",
        }),
        ctx,
      ),
    );

    expect(stoppedEvents[0]?.type).toBe("item/backgroundTask/completed");
    const stoppedItem = backgroundTaskItem(stoppedEvents[0]!);
    expect(stoppedItem.status).toBe("interrupted");
    expect(stoppedItem.taskStatus).toBe("stopped");
    expect(stoppedItem.outputFile).toBeUndefined();
  });

  it("materializes subagent tasks while preserving the delegation tool call", () => {
    const harness = createClaudeDeltaHarness();

    const allEvents = translateAll(
      harness,
      loadSessionFixture("subagent-foreground.ndjson"),
    );

    const taskEvents = collectTaskEvents(allEvents);
    expect(taskEvents.map((e) => e.type)).toEqual([
      "item/started",
      "item/backgroundTask/completed",
    ]);

    const id = harness.itemId("task:a35aa0d9e98a8e8e6", "omnyo-thread-1");
    expect(backgroundTaskItem(taskEvents[0]!)).toMatchObject({
      id,
      taskType: "local_agent",
      description: "Single subagent reply test",
      status: "pending",
      taskStatus: "running",
      parentToolCallId: harness.itemId(
        "toolu_01W1cLr7AsTRvbya9LM5LSAV",
        "omnyo-thread-1",
      ),
    });
    expect(backgroundTaskItem(taskEvents[1]!)).toMatchObject({
      id,
      taskType: "local_agent",
      status: "completed",
      taskStatus: "completed",
      summary: "Single subagent reply test",
    });
    expect(
      allEvents.some(
        (e) => e.type === "item/started" && e.item.type === "toolCall",
      ),
    ).toBe(true);
  });

  it("ignores progress for unknown task ids (daemon restarted mid-run)", () => {
    const harness = createClaudeDeltaHarness();
    expect(
      harness.translate(loadFixture("task-progress-workflow-batch1.json"), {
        threadId: "omnyo-thread-1",
      }),
    ).toHaveLength(0);
  });

  it("keeps monitors out of the timeline", () => {
    const harness = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-monitor" };
    expect(
      harness.translate(
        taskStartedMsg({
          task_id: "monitor-1",
          description: "Watch the build",
          task_type: "monitor",
          uuid: "u-monitor-1",
          session_id: "s-monitor-1",
        }),
        ctx,
      ),
    ).toEqual([]);
    expect(
      harness.translate(
        taskNotifiedMsg({
          task_id: "monitor-1",
          status: "completed",
          summary: "Build complete",
          uuid: "u-monitor-2",
          session_id: "s-monitor-1",
        }),
        ctx,
      ),
    ).toEqual([]);
  });

  it("preserves skip_transcript on the item", () => {
    const { started } = setupTask("task-started-workflow.json", {
      startedPatch: { skip_transcript: true },
    });

    expect(
      backgroundTaskItem(collectTaskEvents(started)[0]!).skipTranscript,
    ).toBe(true);
  });

  it("settles open tasks as interrupted when the thread resumes", () => {
    const { harness, ctx } = setupTask("task-started-workflow.json");
    harness.translate(
      toolResult(
        "toolu_012BkJCmbBgNqL6SXPKNfPvE",
        "Workflow started in the background",
      ),
      ctx,
    );

    const events = harness.settleSession("omnyo-thread-1");

    const completed = events.filter(
      (e) => e.type === "item/backgroundTask/completed",
    );

    expect(completed).toHaveLength(1);
    expect(backgroundTaskItem(completed[0]!)).toMatchObject({
      id: harness.itemId("task:wu7ol9ras", "omnyo-thread-1"),
      status: "interrupted",
      taskStatus: "stopped",
    });
    expect(events[0]).toMatchObject({
      type: "turn/completed",
      status: "interrupted",
    });
    expect(
      harness
        .settleSession("omnyo-thread-1")
        .filter((e) => e.type === "item/backgroundTask/completed"),
    ).toHaveLength(0);
  });

  it("settling preserves an already-completed status reported before the terminal notification", () => {
    const { harness, ctx } = setupTask("task-started-workflow.json");
    harness.translate(taskUpdated("wu7ol9ras", { status: "completed" }), ctx);

    const completed = harness
      .settleSession("omnyo-thread-1")
      .filter((e) => e.type === "item/backgroundTask/completed");

    expect(completed).toHaveLength(1);
    expect(backgroundTaskItem(completed[0]!)).toMatchObject({
      id: harness.itemId("task:wu7ol9ras", "omnyo-thread-1"),
      status: "completed",
      taskStatus: "completed",
    });
  });

  it("preserves the parent link when a settled Claude task restarts", () => {
    const { harness, ctx } = setupTask("task-started-workflow.json");
    harness.translate(loadFixture("task-notification-workflow.json"), ctx);
    advance(STEP_MS);
    expect(
      collectTaskEvents(
        harness.translate(
          loadFixture("task-progress-workflow-batch1.json"),
          ctx,
        ),
      ),
    ).toHaveLength(0);

    const reopenedStarted = collectTaskEvents(
      harness.translate(
        {
          ...loadFixture("task-started-workflow.json"),
          tool_use_id: "toolu_send_message_1",
        },
        ctx,
      ),
    ).filter((e) => e.type === "item/started");

    expect(reopenedStarted).toHaveLength(1);

    const secondGenId = harness.itemId("task:wu7ol9ras#2", "omnyo-thread-1");
    expect(secondGenId).not.toBe("");
    expect(secondGenId).not.toBe(
      harness.itemId("task:wu7ol9ras", "omnyo-thread-1"),
    );
    expect(backgroundTaskItem(reopenedStarted[0]!)).toMatchObject({
      id: secondGenId,
      familyId: "wu7ol9ras",
      parentToolCallId: harness.itemId(
        "toolu_send_message_1",
        "omnyo-thread-1",
      ),
    });
  });

  it("materializes a backgrounded shell command (task_type local_bash)", () => {
    const harness = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-1" };
    harness.translate(
      spawningToolUseMessage({
        toolUseId: "toolu_bash_1",
        toolName: "Bash",
        input: {
          command: "for i in 1 2 3 4 5 6; do echo $i; sleep 1; done",
          run_in_background: true,
        },
      }),
      ctx,
    );

    const desc = "Count ticks from 1 to 6 with 1 second delays";

    const startedTask = collectTaskEvents(
      harness.translate(
        taskStartedMsg({
          task_id: "bmn5wv33k",
          tool_use_id: "toolu_bash_1",
          description: desc,
          task_type: "local_bash",
          uuid: "u-1",
        }),
        ctx,
      ),
    );

    expect(startedTask).toHaveLength(1);
    expect(startedTask[0]!.type).toBe("item/started");

    const startedItem = backgroundTaskItem(startedTask[0]!);
    expect(startedItem).toMatchObject({
      id: harness.itemId("task:bmn5wv33k", "omnyo-thread-1"),
      familyId: "bmn5wv33k",
      taskType: "local_bash",
      description: desc,
      status: "pending",
      taskStatus: "running",
      skipTranscript: false,
      parentToolCallId: harness.itemId("toolu_bash_1", "omnyo-thread-1"),
    });
    expect(startedItem.workflow).toBeUndefined();
    expect(startedItem.workflowName).toBeUndefined();

    const summary = `Background command "${desc}" completed (exit code 0)`;

    const completed = harness
      .translate(
        taskNotifiedMsg({
          task_id: "bmn5wv33k",
          tool_use_id: "toolu_bash_1",
          status: "completed",
          output_file: "/tmp/tasks/bmn5wv33k.output",
          summary,
          uuid: "u-2",
        }),
        ctx,
      )
      .filter((e) => e.type === "item/backgroundTask/completed");

    expect(completed).toHaveLength(1);
    expect(backgroundTaskItem(completed[0]!)).toMatchObject({
      id: harness.itemId("task:bmn5wv33k", "omnyo-thread-1"),
      taskType: "local_bash",
      status: "completed",
      taskStatus: "completed",
      summary,
    });
  });

  it("keeps a foreground shell command (is_backgrounded false) out of background tasks", () => {
    const harness = createClaudeDeltaHarness();

    const events = [
      ...startShellTask(harness, "fg-bash", "toolu_fg_bash", false),
      ...translateAll(harness, shellLifecycle("fg-bash", "toolu_fg_bash")),
      ...harness.settleSession("omnyo-thread-1"),
    ];

    expect(collectTaskEvents(events)).toEqual([]);
  });

  it("settles a still-running foreground shell command without a background task", () => {
    const harness = createClaudeDeltaHarness();

    const events = [
      ...startShellTask(harness, "fg-open-bash", "toolu_fg_open_bash", false),
      ...harness.settleSession("omnyo-thread-1"),
    ];

    expect(collectTaskEvents(events)).toEqual([]);
  });

  it.each([true, undefined])(
    "materializes a shell command whose is_backgrounded is %s",
    (isBackgrounded) => {
      const harness = createClaudeDeltaHarness();

      const events = [
        ...startShellTask(harness, "bg-bash", "toolu_bg_bash", isBackgrounded),
        ...translateAll(harness, shellLifecycle("bg-bash", "toolu_bg_bash")),
      ];

      const taskEvents = collectTaskEvents(events);
      expect(taskEvents[0]?.type).toBe("item/started");
      expect(taskEvents.at(-1)?.type).toBe("item/backgroundTask/completed");
      expect(backgroundTaskItem(taskEvents[0]!)).toMatchObject({
        id: harness.itemId("task:bg-bash", "omnyo-thread-1"),
        taskType: "local_bash",
        taskStatus: "running",
      });
    },
  );

  it("opens a foreground shell command when Claude moves it to the background", () => {
    const harness = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-1" };
    expect(
      collectTaskEvents(
        startShellTask(harness, "moved-bash", "toolu_moved_bash", false),
      ),
    ).toEqual([]);

    advance(STEP_MS);
    expect(
      collectTaskEvents(
        harness.translate(
          taskUpdated(
            "moved-bash",
            { description: "Run the slow suite" },
            "moved-bash-renamed",
          ),
          ctx,
        ),
      ),
    ).toEqual([]);

    advance(STEP_MS);

    const movedTaskEvents = collectTaskEvents(
      harness.translate(
        taskUpdated(
          "moved-bash",
          { is_backgrounded: true },
          "moved-bash-backgrounded",
        ),
        ctx,
      ),
    );

    expect(movedTaskEvents.map((e) => e.type)).toEqual(["item/started"]);
    expect(backgroundTaskItem(movedTaskEvents[0]!)).toMatchObject({
      id: harness.itemId("task:moved-bash", "omnyo-thread-1"),
      taskType: "local_bash",
      description: "Run the slow suite",
      status: "pending",
      taskStatus: "running",
      parentToolCallId: harness.itemId("toolu_moved_bash", "omnyo-thread-1"),
    });

    advance(STEP_MS);

    const completed = harness
      .translate(shellNotified("moved-bash", "toolu_moved_bash"), ctx)
      .filter((e) => e.type === "item/backgroundTask/completed");

    expect(completed).toHaveLength(1);
    expect(backgroundTaskItem(completed[0]!)).toMatchObject({
      id: harness.itemId("task:moved-bash", "omnyo-thread-1"),
      status: "completed",
      summary: "Command completed",
    });
  });

  it("ignores tasks spawned by an unforwarded child (workflow agent)", () => {
    const { harness, ctx } = setupTask("task-started-workflow.json");
    expect(harness.translate(endTurn(), ctx)).toContainEqual(
      expect.objectContaining({ type: "turn/completed" }),
    );

    expect(
      harness.translate(
        taskStartedMsg({
          task_id: "b0blaygur",
          tool_use_id: "toolu_workflow_child_bash",
          description: "Gate runner progress",
          task_type: "local_bash",
          is_backgrounded: true,
          uuid: "u-child-1",
        }),
        ctx,
      ),
    ).toEqual([]);
    expect(harness.itemId("toolu_workflow_child_bash", "omnyo-thread-1")).toBe(
      "",
    );

    expect(
      harness.translate(
        taskStartedMsg({
          task_id: "a-child-agent",
          tool_use_id: "toolu_workflow_child_agent",
          description: "Review one file",
          task_type: "local_agent",
          subagent_type: "general-purpose",
          uuid: "u-child-2",
        }),
        ctx,
      ),
    ).toEqual([]);

    expect(
      harness.translate(
        taskNotifiedMsg({
          task_id: "b0blaygur",
          tool_use_id: "toolu_workflow_child_bash",
          status: "completed",
          output_file: "/tmp/tasks/b0blaygur.output",
          summary:
            'Background command "Gate runner progress" completed (exit code 0)',
          uuid: "u-child-3",
        }),
        ctx,
      ),
    ).toEqual([]);

    harness.translate(
      spawningToolUseMessage({
        toolUseId: "toolu_parent_bash",
        toolName: "Bash",
        input: { command: "sleep 30", run_in_background: true },
      }),
      ctx,
    );

    const parentCommand = harness.translate(
      taskStartedMsg({
        task_id: "parent-bash",
        tool_use_id: "toolu_parent_bash",
        description: "Sleep",
        task_type: "local_bash",
        uuid: "u-parent-1",
      }),
      ctx,
    );

    expect(collectTaskEvents(parentCommand)).toHaveLength(1);
    expect(
      backgroundTaskItem(collectTaskEvents(parentCommand)[0]!),
    ).toMatchObject({
      taskType: "local_bash",
      parentToolCallId: harness.itemId("toolu_parent_bash", "omnyo-thread-1"),
    });
  });

  it("materializes background subagents with legacy task_type local_subagent", () => {
    const harness = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-1" };
    harness.translate(
      spawningToolUseMessage({
        toolUseId: "toolu_sub_1",
        toolName: "Agent",
        input: {
          description: "background subagent",
          prompt: "background subagent",
          subagent_type: "Explore",
          run_in_background: true,
        },
      }),
      ctx,
    );

    const taskEvents = collectTaskEvents(
      harness.translate(
        taskStartedMsg({
          task_id: "sub-1",
          tool_use_id: "toolu_sub_1",
          description: "background subagent",
          task_type: "local_subagent",
          subagent_type: "Explore",
          uuid: "u-1",
        }),
        ctx,
      ),
    );

    expect(taskEvents).toHaveLength(1);
    expect(backgroundTaskItem(taskEvents[0]!)).toMatchObject({
      id: harness.itemId("task:sub-1", "omnyo-thread-1"),
      taskType: "local_subagent",
      description: "background subagent",
      status: "pending",
      taskStatus: "running",
      parentToolCallId: harness.itemId("toolu_sub_1", "omnyo-thread-1"),
    });
  });

  it("keeps one logical turn open across Claude background-agent reinvocations", () => {
    const { harness, ctx } = setupTask("task-started-subagent.json", {
      intro: "I will wait for the agent.",
    });

    const intermediate = harness.translate(endTurn(), ctx);
    expect(intermediate).not.toContainEqual(
      expect.objectContaining({ type: "turn/completed" }),
    );
    expect(intermediate).toContainEqual(
      expect.objectContaining({
        type: "turn/mainRun/updated",
        scope: turnScope(TURN_1),
        state: "idle",
      }),
    );
    expect(harness.translate(endTurn(), ctx)).not.toContainEqual(
      expect.objectContaining({ type: "turn/mainRun/updated" }),
    );
    expect(
      harness.translate(loadFixture("task-notification-subagent.json"), ctx),
    ).not.toContainEqual(
      expect.objectContaining({ type: "turn/mainRun/updated" }),
    );

    const resumed = harness.translate(
      assistantText("The agent finished."),
      ctx,
    );

    expect(resumed).not.toContainEqual(
      expect.objectContaining({ type: "turn/started" }),
    );
    expect(resumed[0]).toMatchObject({
      type: "turn/mainRun/updated",
      scope: turnScope(TURN_1),
      state: "running",
    });
    expect(resumed).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(TURN_1),
        item: expect.objectContaining({
          type: "agentMessage",
          text: "The agent finished.",
        }),
      }),
    );

    const finalResult = harness.translate(endTurn(), ctx);
    expect(finalResult).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "completed",
      }),
    );
    expect(finalResult).not.toContainEqual(
      expect.objectContaining({ type: "turn/mainRun/updated" }),
    );
  });

  it("keeps a held turn's main run idle while only a sub-agent streams", () => {
    const { harness, ctx } = setupTask("task-started-subagent.json", {
      intro: "I will wait for the agent.",
    });

    const subId = "toolu_01W1cLr7AsTRvbya9LM5LSAV";

    expect(harness.translate(endTurn(), ctx)).toContainEqual(
      expect.objectContaining({ type: "turn/mainRun/updated", state: "idle" }),
    );

    const streamDelta = {
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "beta" },
      },
      session_id: "sess-1",
    };

    const subagentMessages = [
      harness.translate(
        sdkMsg("omnyo-thread-1", {
          ...assistantText("beta"),
          parent_tool_use_id: subId,
        }),
        ctx,
      ),
      harness.translate(
        sdkMsg("omnyo-thread-1", { ...streamDelta, parent_tool_use_id: subId }),
        ctx,
      ),
      harness.translate(streamDelta, { ...ctx, parentToolCallId: subId }),
    ];

    for (const events of subagentMessages) {
      expect(events).not.toContainEqual(
        expect.objectContaining({ type: "turn/mainRun/updated" }),
      );
    }

    const resumed = harness.translate(
      sdkMsg("omnyo-thread-1", {
        ...assistantText("The agent finished."),
        parent_tool_use_id: null,
      }),
      ctx,
    );

    expect(resumed[0]).toMatchObject({
      type: "turn/mainRun/updated",
      scope: turnScope(TURN_1),
      state: "running",
    });
  });

  it("treats legacy subagents as completion-blocking", () => {
    const harness = createClaudeDeltaHarness();
    const ctx = { threadId: "omnyo-thread-0" };

    const task = taskStartedMsg({
      task_id: "subagent-1",
      tool_use_id: "tool-subagent-1",
      description: "Legacy subagent",
      task_type: "local_subagent",
      subagent_type: "Explore",
      uuid: "uuid-subagent-1",
      session_id: "sess-1",
    });

    harness.translate(assistantText("waiting"), ctx);
    harness.translate(spawningToolUseFor(task), ctx);
    harness.translate(task, ctx);
    expect(harness.translate(endTurn(), ctx)).not.toContainEqual(
      expect.objectContaining({ type: "turn/completed" }),
    );
  });

  it.each([
    {
      task_id: "bash-1",
      task_type: "local_bash",
      description: "Run a detached server",
    },
    {
      task_id: "ambient-agent-1",
      task_type: "local_agent",
      description: "Ambient agent",
      skip_transcript: true,
    },
  ])(
    "does not let detached or ambient task $task_id block turn completion",
    (task) => {
      const harness = createClaudeDeltaHarness();
      const ctx = { threadId: `omnyo-thread-${task.task_id}` };
      harness.translate(assistantText("done"), ctx);
      harness.translate(
        spawningToolUseFor({ tool_use_id: `tool-${task.task_id}`, ...task }),
        ctx,
      );
      harness.translate(
        taskStartedMsg({
          tool_use_id: `tool-${task.task_id}`,
          uuid: `uuid-${task.task_id}`,
          session_id: "sess-1",
          ...task,
        }),
        ctx,
      );
      expect(harness.translate(endTurn(), ctx)).toContainEqual(
        expect.objectContaining({
          type: "turn/completed",
          scope: turnScope(TURN_1),
          status: "completed",
        }),
      );
    },
  );

  it("opens a fresh turn when a settled workflow reinvokes the model", () => {
    const { harness, ctx } = setupTask("task-started-workflow.json", {
      threadId: "omnyo-thread-workflow-settle",
      intro: "started the workflow",
    });

    harness.translate(endTurn(), ctx);
    harness.translate(loadFixture("task-notification-workflow.json"), ctx);

    expect(
      harness.translate(assistantText("The workflow finished."), ctx),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(TURN_2),
      }),
    );
    expect(harness.translate(endTurn(), ctx)).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_2),
        status: "completed",
      }),
    );
  });

  it("closes a failed result even while a background agent is open", () => {
    const { harness, ctx } = setupTask("task-started-subagent.json", {
      intro: "x",
    });

    expect(harness.translate(endTurn("error"), ctx)).toContainEqual(
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(TURN_1),
        status: "failed",
      }),
    );
  });
});
