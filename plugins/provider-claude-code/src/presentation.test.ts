import type { ThreadEvent } from "@omnyo/plugin-sdk/provider-bridge/testing";
import { describe, expect, it } from "vitest";
import {
  assistantText,
  createClaudeDeltaHarness,
  spawningToolUseFor,
  toolResult,
  toolUse,
} from "./delta-test-harness.js";
import { createClaudeDeltaTranslator } from "./delta-translation.js";

const blocksMsg = (content: Record<string, unknown>[]) => ({
  type: "assistant",
  message: { role: "assistant", content },
  session_id: "sess-1",
});

const block = (id: string, name: string, input: unknown) => ({
  type: "tool_use",
  id,
  name,
  input,
});

const startedItems = (events: ThreadEvent[]) =>
  events.flatMap((e) => (e.type === "item/started" ? [e.item] : []));

const completedItems = (events: ThreadEvent[]) =>
  events.flatMap((e) => (e.type === "item/completed" ? [e.item] : []));

const presentationOf = (
  item: ReturnType<typeof startedItems>[number] | undefined,
) =>
  item !== undefined && "presentation" in item ? item.presentation : undefined;

describe("claude item presentation", () => {
  it("emits a TodoWrite call as a collapsed tool row plus a settled planSteps snapshot", () => {
    const harness = createClaudeDeltaHarness();

    const events = harness.translate(
      toolUse("todo-1", "TodoWrite", {
        todos: [
          { content: "Read the spec", status: "completed" },
          {
            content: "Write the code",
            status: "in_progress",
            activeForm: "Writing the code",
          },
          { content: "Run the tests", status: "pending" },
          { content: "Mystery", status: "cancelled" },
        ],
      }),
    );

    expect(startedItems(events)).toEqual([
      expect.objectContaining({
        type: "toolCall",
        tool: "TodoWrite",
        presentation: {
          label: { pending: "Updating todos", completed: "Updated todos" },
          icon: { glyph: "ListTodo" },
          suppress: true,
        },
      }),
    ]);
    expect(completedItems(events)).toEqual([
      {
        type: "planSteps",
        id: expect.any(String),
        steps: [
          { step: "Read the spec", status: "completed" },
          { step: "Writing the code", status: "active" },
          { step: "Run the tests", status: "pending" },
        ],
        status: "completed",
        presentation: {
          label: { pending: "Updating plan", completed: "Updated plan" },
          icon: { glyph: "ListTodo" },
          suppress: true,
          title: "Writing the code",
        },
      },
    ]);
  });

  it("folds TaskCreate/TaskUpdate/TaskList results into planSteps snapshots", () => {
    const harness = createClaudeDeltaHarness();

    harness.translate(
      toolUse("create-1", "TaskCreate", {
        subject: "Ship the bridge",
        activeForm: "Shipping the bridge",
      }),
    );

    const created = harness.translate(
      toolResult("create-1", "Task #1 created successfully: Ship the bridge", {
        tool_use_result: { task: { id: "1", subject: "Ship the bridge" } },
      }),
    );

    expect(completedItems(created)).toEqual([
      expect.objectContaining({
        type: "toolCall",
        tool: "TaskCreate",
        result: "Task #1 created successfully: Ship the bridge",
        presentation: expect.objectContaining({
          suppress: true,
          title: "Ship the bridge",
        }),
      }),
      expect.objectContaining({
        type: "planSteps",
        steps: [{ step: "Ship the bridge", status: "pending" }],
      }),
    ]);

    harness.translate(
      toolUse("update-1", "TaskUpdate", { taskId: "1", status: "in_progress" }),
    );

    const updated = harness.translate(
      toolResult("update-1", "Updated task #1 status", {
        tool_use_result: { success: true, taskId: "1" },
      }),
    );

    expect(completedItems(updated)).toEqual([
      expect.objectContaining({ type: "toolCall", tool: "TaskUpdate" }),
      expect.objectContaining({
        type: "planSteps",
        steps: [{ step: "Shipping the bridge", status: "active" }],
        presentation: expect.objectContaining({ title: "Shipping the bridge" }),
      }),
    ]);

    harness.translate(
      toolUse("update-2", "TaskUpdate", { taskId: "9", status: "completed" }),
    );

    const unknown = harness.translate(
      toolResult("update-2", "Updated task #9 status", {
        tool_use_result: { success: true, taskId: "9" },
      }),
    );

    expect(completedItems(unknown).map((item) => item.type)).toEqual([
      "toolCall",
    ]);

    harness.translate(toolUse("list-1", "TaskList", {}));

    const listed = harness.translate(
      toolResult("list-1", "2 tasks", {
        tool_use_result: {
          tasks: [
            { id: "1", subject: "Ship the bridge", status: "completed" },
            { id: "2", subject: "Old task", status: "deleted" },
            { id: "3", subject: "Review", status: "pending" },
          ],
        },
      }),
    );

    expect(completedItems(listed)).toContainEqual(
      expect.objectContaining({
        type: "planSteps",
        steps: [
          { step: "Ship the bridge", status: "completed" },
          { step: "Review", status: "pending" },
        ],
      }),
    );
  });

  it("collapses the low-value housekeeping calls and titles them from their arguments", () => {
    const harness = createClaudeDeltaHarness();

    const events = harness.translate(
      blocksMsg([
        block("ts-1", "ToolSearch", {
          query: "select:Monitor",
          max_results: 1,
        }),
        block("to-1", "TaskOutput", {}),
        block("mon-1", "Monitor", { command: "tail -f build.log" }),
        block("sw-1", "ScheduleWakeup", {
          delaySeconds: 600,
          reason: "watching CI",
        }),
        block("sm-1", "SendMessage", { to: "reviewer", message: "done" }),
        block("q-1", "AskUserQuestion", {}),
      ]),
    );

    const byTool = new Map(
      startedItems(events).flatMap((item) =>
        item.type === "toolCall" ? [[item.tool, item] as const] : [],
      ),
    );

    expect(byTool.get("ToolSearch")?.presentation).toEqual({
      label: { pending: "Searching tools", completed: "Searched tools" },
      icon: { glyph: "Toolbox" },
      suppress: true,
      title: "select:Monitor",
    });
    expect(byTool.get("TaskOutput")?.presentation).toMatchObject({
      suppress: true,
    });
    expect(byTool.get("Monitor")?.presentation).toMatchObject({
      suppress: true,
      title: "tail -f build.log",
    });
    expect(byTool.get("ScheduleWakeup")?.presentation).toMatchObject({
      suppress: true,
      title: "watching CI",
    });
    expect(byTool.get("SendMessage")?.presentation).toMatchObject({
      suppress: true,
      title: "reviewer",
    });
    expect(byTool.get("AskUserQuestion")?.presentation).toMatchObject({
      suppress: true,
    });
  });

  it("splits an MCP-served tool into server and tool with a generic presentation", () => {
    const harness = createClaudeDeltaHarness();

    const events = harness.translate(
      toolUse("mcp-1", "mcp__claude_ai_Intuit__expert_search", { q: "cpa" }),
    );

    expect(startedItems(events)).toEqual([
      expect.objectContaining({
        type: "toolCall",
        server: "claude_ai_Intuit",
        tool: "expert_search",
        arguments: { q: "cpa" },
        presentation: {
          label: {
            pending: "Running expert_search",
            completed: "Ran expert_search",
          },
          icon: { glyph: "Toolbox" },
          title: "claude_ai_Intuit",
        },
      }),
    ]);
  });

  it("emits an Omnyo-injected tool call as server:omnyo with the definition's presentation", () => {
    const translator = createClaudeDeltaTranslator({ sandboxEnabled: false });

    translator.configureInjectedTools([
      {
        name: "omnyo_workflow_result",
        presentation: {
          label: {
            pending: "Reading workflow result",
            completed: "Read workflow result",
          },
          icon: { glyph: "Workflow" },
          suppress: true,
        },
      },
      { name: "omnyo_thread_list" },
    ]);

    const deltas = translator.translate(
      blocksMsg([
        block("omnyo-1", "mcp__omnyo-bridge__omnyo_workflow_result", {
          runId: "wfr_1",
        }),
        block("omnyo-2", "mcp__omnyo-bridge__omnyo_thread_list", {}),
        block("omnyo-3", "mcp__omnyo-bridge__not_in_session", {}),
      ]),
      { threadId: "t" },
    );

    expect(deltas.filter((d) => d.kind === "item.open")).toEqual([
      expect.objectContaining({
        item: {
          type: "tool",
          tool: "omnyo_workflow_result",
          server: "omnyo",
          args: { runId: "wfr_1" },
        },
        presentation: {
          label: {
            pending: "Reading workflow result",
            completed: "Read workflow result",
          },
          icon: { glyph: "Workflow" },
          suppress: true,
        },
      }),
      expect.objectContaining({
        item: {
          type: "tool",
          tool: "omnyo_thread_list",
          server: "omnyo",
          args: {},
        },
        presentation: {
          label: {
            pending: "Running omnyo_thread_list",
            completed: "Ran omnyo_thread_list",
          },
          icon: { glyph: "Toolbox" },
        },
      }),
      expect.objectContaining({
        item: {
          type: "tool",
          tool: "not_in_session",
          server: "omnyo",
          args: {},
        },
      }),
    ]);
  });

  it("presents an unknown tool generically, without suppression", () => {
    const harness = createClaudeDeltaHarness();

    const events = harness.translate(
      toolUse("x-1", "BrandNewTool", { anything: 1 }),
    );

    expect(presentationOf(startedItems(events)[0])).toEqual({
      label: { pending: "Running BrandNewTool", completed: "Ran BrandNewTool" },
      icon: { glyph: "Toolbox" },
    });
  });

  it("labels an inline Skill call as loading once its result arrives", () => {
    const harness = createClaudeDeltaHarness();

    const events = [
      ...harness.translate(toolUse("skill-1", "Skill", { skill: "debugging" })),
      ...harness.translate(toolResult("skill-1", "Launching skill: debugging")),
    ];

    const loading = {
      label: { pending: "Loading skill", completed: "Loaded skill" },
      icon: { glyph: "Zap" },
      title: "debugging",
    };

    expect(events.map((e) => e.type)).toEqual([
      "turn/started",
      "item/started",
      "item/completed",
    ]);
    expect(presentationOf(startedItems(events)[0])).toEqual(loading);
    expect(presentationOf(completedItems(events)[0])).toEqual(loading);
  });

  it("labels a forked Skill call as running before its subagent task", () => {
    const harness = createClaudeDeltaHarness();

    const events = [
      ...harness.translate(
        toolUse("skill-1", "Skill", { skill: "code-review" }),
      ),
      ...harness.translate({
        type: "system",
        subtype: "task_started",
        task_id: "task-1",
        tool_use_id: "skill-1",
        description: "/code-review",
        task_type: "local_agent",
        skip_transcript: true,
        session_id: "sess-1",
      }),
      ...harness.translate(
        toolResult(
          "skill-1",
          'Skill "code-review" completed (forked execution).',
        ),
      ),
    ];

    const running = {
      label: { pending: "Running skill", completed: "Ran skill" },
      icon: { glyph: "Zap" },
      title: "code-review",
    };

    expect(startedItems(events).map((i) => i.type)).toEqual([
      "toolCall",
      "backgroundTask",
    ]);
    expect(presentationOf(startedItems(events)[0])).toEqual(running);
    expect(presentationOf(completedItems(events)[0])).toEqual(running);
  });

  it("opens a Skill call before a tool call sharing its assistant message", () => {
    const harness = createClaudeDeltaHarness();

    const events = harness.translate(
      blocksMsg([
        block("skill-1", "Skill", { skill: "debugging" }),
        block("read-1", "Read", { file_path: "/workspace/a.ts" }),
      ]),
    );

    expect(startedItems(events).map(presentationOf)).toMatchObject([
      { label: { pending: "Loading skill" }, title: "debugging" },
      { title: "a.ts" },
    ]);
  });

  it("does not label an inline Skill as running for another tool's task", () => {
    const harness = createClaudeDeltaHarness();

    const events = [
      ...harness.translate(toolUse("skill-1", "Skill", { skill: "debugging" })),
      ...harness.translate({
        type: "system",
        subtype: "task_started",
        task_id: "task-other",
        tool_use_id: "agent-other",
        description: "Another agent",
        task_type: "local_agent",
        session_id: "sess-1",
      }),
    ];

    expect(presentationOf(startedItems(events)[0])).toMatchObject({
      label: { pending: "Loading skill" },
      title: "debugging",
    });
  });

  it("opens a held Skill before reporting a provider error", () => {
    const harness = createClaudeDeltaHarness();
    const ctx = { threadId: "skill-error-thread" };

    const events = [
      ...harness.translate(
        toolUse("skill-1", "Skill", { skill: "debugging" }),
        ctx,
      ),
      ...harness.translate(
        {
          jsonrpc: "2.0",
          method: "error",
          params: { message: "bridge failed" },
        },
        ctx,
      ),
    ];

    expect(events.map((e) => e.type)).toEqual([
      "turn/started",
      "item/started",
      "provider/error",
      "turn/completed",
    ]);
    expect(presentationOf(startedItems(events)[0])).toMatchObject({
      label: { pending: "Loading skill" },
      title: "debugging",
    });
  });

  it("keeps a Skill call whose session settles before its result", () => {
    const harness = createClaudeDeltaHarness();

    const events = [
      ...harness.translate(toolUse("skill-1", "Skill", { skill: "debugging" })),
      ...harness.settleSession(),
    ];

    expect(startedItems(events)).toHaveLength(1);
    expect(presentationOf(startedItems(events)[0])).toMatchObject({
      label: { pending: "Loading skill" },
      title: "debugging",
    });
  });

  it("maps MultiEdit and NotebookEdit to file changes with their own verbs", () => {
    const harness = createClaudeDeltaHarness();

    const started = startedItems(
      harness.translate(
        blocksMsg([
          block("me-1", "MultiEdit", {
            file_path: "/repo/src/a.ts",
            edits: [
              { old_string: "a", new_string: "b" },
              { old_string: "c", new_string: "d" },
            ],
          }),
          block("nb-1", "NotebookEdit", {
            notebook_path: "/repo/nb.ipynb",
            new_source: "print(1)",
          }),
          block("w-1", "Write", { file_path: "/repo/new.txt", content: "hi" }),
        ]),
      ),
    );

    expect(started[0]).toMatchObject({
      type: "fileChange",
      changes: [
        { path: "/repo/src/a.ts", kind: "update" },
        { path: "/repo/src/a.ts", kind: "update" },
      ],
      presentation: {
        label: { pending: "Editing file", completed: "Edited file" },
        icon: { glyph: "EditFile" },
        title: "a.ts",
      },
    });
    expect(started[1]).toMatchObject({
      type: "fileChange",
      changes: [{ path: "/repo/nb.ipynb", kind: "update" }],
      presentation: {
        label: { pending: "Editing notebook", completed: "Edited notebook" },
        title: "nb.ipynb",
      },
    });
    expect(started[2]).toMatchObject({
      type: "fileChange",
      changes: [{ path: "/repo/new.txt", kind: "add" }],
      presentation: {
        label: { pending: "Writing file", completed: "Wrote file" },
        title: "new.txt",
      },
    });
  });

  it("labels a backgrounded Bash call as a launch and titles commands by their first line", () => {
    const harness = createClaudeDeltaHarness();

    const started = startedItems(
      harness.translate(
        blocksMsg([
          block("b-1", "Bash", {
            command: "pnpm dev\n# keep going",
            run_in_background: true,
          }),
          block("b-2", "Bash", { command: "ls -la" }),
        ]),
      ),
    );

    expect(presentationOf(started[0])).toEqual({
      label: {
        pending: "Starting background command",
        completed: "Started background command",
      },
      icon: { glyph: "Terminal" },
      title: "pnpm dev",
    });
    expect(presentationOf(started[1])).toEqual({
      label: { pending: "Running command", completed: "Ran command" },
      icon: { glyph: "Terminal" },
      title: "ls -la",
    });
  });

  it("badges a Bash call that opts out of the session sandbox", () => {
    const harness = createClaudeDeltaHarness({ sandboxEnabled: true });

    const started = startedItems(
      harness.translate(
        blocksMsg([
          block("b-1", "Bash", {
            command: "ls -la ~/.claude/ide",
            dangerouslyDisableSandbox: true,
          }),
          block("b-2", "Bash", { command: "ls -la ~/.claude/ide" }),
        ]),
      ),
    );

    expect(presentationOf(started[0])).toEqual({
      label: { pending: "Running command", completed: "Ran command" },
      icon: { glyph: "Terminal" },
      title: "ls -la ~/.claude/ide",
      badge: {
        glyph: "SquareUnlock02",
        label: "Outside of sandbox",
        hint: "Outside of sandbox",
        tone: "destructive",
      },
    });
    expect(presentationOf(started[1])).not.toHaveProperty("badge");
  });

  it("omits the sandbox badge when the session never enabled the sandbox", () => {
    const harness = createClaudeDeltaHarness({ sandboxEnabled: false });

    const events = harness.translate(
      toolUse("b-1", "Bash", {
        command: "ls",
        dangerouslyDisableSandbox: true,
      }),
    );

    expect(presentationOf(startedItems(events)[0])).not.toHaveProperty("badge");
  });

  it("presents a close without an open from the tool name alone", () => {
    const harness = createClaudeDeltaHarness();

    harness.translate(assistantText("hi"));

    const events = harness.translate({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "lost-1",
            tool_name: "Edit",
            content: "ok",
          },
        ],
      },
      session_id: "sess-1",
    });

    expect(completedItems(events)).toEqual([
      expect.objectContaining({
        type: "fileChange",
        changes: [],
        presentation: {
          label: { pending: "Editing file", completed: "Edited file" },
          icon: { glyph: "EditFile" },
        },
      }),
    ]);
  });

  it("attaches a presentation to every item.open and item.close delta", () => {
    const translator = createClaudeDeltaTranslator({ sandboxEnabled: false });
    const ctx = { threadId: "t" };

    const calls = [
      ["Bash", { command: "ls" }],
      ["Read", { file_path: "/a" }],
      ["Grep", { pattern: "x" }],
      ["Glob", { pattern: "*" }],
      ["Edit", { file_path: "/a", old_string: "a", new_string: "b" }],
      ["WebSearch", { query: "q" }],
      ["WebFetch", { url: "https://x" }],
      ["Agent", { description: "d", prompt: "p", subagent_type: "Explore" }],
      ["TodoWrite", { todos: [] }],
      ["ToolSearch", { query: "q" }],
      ["Whatever", {}],
      ["mcp__srv__tool", {}],
      ["Bash", "bad"],
      ["Read", {}],
    ] as const;

    const deltas = [
      ...translator.translate(
        blocksMsg(
          calls.map(([name, input], i) => block(String(i + 1), name, input)),
        ),
        ctx,
      ),
      ...translator.translate(
        {
          type: "user",
          message: {
            role: "user",
            content: calls.map((_, i) => ({
              type: "tool_result",
              tool_use_id: String(i + 1),
              content: "done",
            })),
          },
          session_id: "sess-1",
        },
        ctx,
      ),
      ...translator.translate(
        {
          type: "system",
          subtype: "status",
          status: "compacting",
          session_id: "sess-1",
        },
        ctx,
      ),
      ...translator.translate(
        {
          type: "system",
          subtype: "status",
          status: null,
          session_id: "sess-1",
        },
        ctx,
      ),
    ];

    const lifecycle = deltas.filter(
      (d) => d.kind === "item.open" || d.kind === "item.close",
    );

    expect(lifecycle.length).toBeGreaterThanOrEqual(30);

    for (const delta of lifecycle) {
      expect(
        delta.kind === "item.open" || delta.kind === "item.close"
          ? delta.presentation
          : undefined,
        `${delta.kind} ${JSON.stringify("item" in delta ? delta.item : null)}`,
      ).toBeDefined();
    }
  });
});

describe("claude background-task presentation", () => {
  const taskStarted = (
    taskType: string,
    extra: Record<string, unknown> = {},
  ) => ({
    type: "system",
    subtype: "task_started",
    task_id: `task-${taskType}`,
    tool_use_id: `call-${taskType}`,
    description: "Survey the build",
    task_type: taskType,
    session_id: "sess-1",
    ...extra,
  });

  it("presents workflows, background commands and background subagents on open and close", () => {
    const harness = createClaudeDeltaHarness();
    const presentations = new Map<string, unknown>();

    for (const [taskType, extra] of [
      ["local_workflow", { workflow_name: "review-changes" }],
      ["local_bash", {}],
      ["local_agent", { subagent_type: "Explore" }],
    ] as const) {
      harness.translate(spawningToolUseFor(taskStarted(taskType, extra)));
      const opened = harness.translate(taskStarted(taskType, extra));
      presentations.set(
        `${taskType}:open`,
        presentationOf(startedItems(opened)[0]),
      );

      const closed = harness.translate({
        type: "system",
        subtype: "task_notification",
        task_id: `task-${taskType}`,
        tool_use_id: `call-${taskType}`,
        status: "completed",
        output_file: "",
        summary: "done",
        session_id: "sess-1",
      });

      const completed = closed.find(
        (e) => e.type === "item/backgroundTask/completed",
      );

      presentations.set(
        `${taskType}:close`,
        completed?.type === "item/backgroundTask/completed"
          ? completed.item.presentation
          : undefined,
      );
    }

    expect(presentations.get("local_workflow:open")).toEqual({
      label: { pending: "Running workflow", completed: "Workflow finished" },
      icon: { glyph: "Workflow" },
      title: "review-changes",
    });
    expect(presentations.get("local_workflow:close")).toEqual(
      presentations.get("local_workflow:open"),
    );
    expect(presentations.get("local_bash:open")).toEqual({
      label: {
        pending: "Running background command",
        completed: "Background command finished",
      },
      icon: { glyph: "Terminal" },
      title: "Survey the build",
    });
    expect(presentations.get("local_agent:close")).toEqual({
      label: {
        pending: "Running background agent",
        completed: "Background agent finished",
      },
      icon: { glyph: "UserRound" },
      title: "Survey the build",
    });
  });
});
