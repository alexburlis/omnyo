import { describe, expect, it } from "vitest";
import {
  ITEM_ID_PATTERN,
  assistantText,
  createClaudeDeltaHarness,
  sdkMsg,
  toolResult,
  toolUse,
} from "./delta-test-harness.js";

describe("claude tool-use translation (delta path)", () => {
  it("emits item/started for tool use blocks", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("Let me check"));
    expect(
      h.translate(toolUse("tool-1", "Bash", { command: "ls" })),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-1"),
          command: "ls",
          status: "pending",
        }),
      }),
    );
    expect(h.itemId("tool-1")).toMatch(ITEM_ID_PATTERN);
  });

  it("falls back to a generic tool call when Bash args are malformed", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("Let me check"));
    expect(
      h.translate(toolUse("tool-1", "Bash", { command: 42 })),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "toolCall",
          id: h.itemId("tool-1"),
          tool: "Bash",
          status: "pending",
        }),
      }),
    );
  });

  it("maps WebSearch and WebFetch tool uses into web items and preserves results", () => {
    const h = createClaudeDeltaHarness();

    const started = h.translate({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "tool-search-1",
            name: "WebSearch",
            input: { query: "react suspense" },
          },
          {
            type: "tool_use",
            id: "tool-fetch-1",
            name: "WebFetch",
            input: { url: "https://example.com", prompt: "page title" },
          },
        ],
      },
      session_id: "sess-1",
    });

    expect(started).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "webSearch",
          id: h.itemId("tool-search-1"),
          queries: ["react suspense"],
          resultText: null,
        }),
      }),
    );
    expect(started).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "webFetch",
          id: h.itemId("tool-fetch-1"),
          url: "https://example.com",
          prompt: "page title",
          pattern: null,
          resultText: null,
        }),
      }),
    );
    expect(
      h.translate(
        toolResult("tool-search-1", "Found the Suspense docs", {
          is_error: false,
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "webSearch",
          id: h.itemId("tool-search-1"),
          queries: ["react suspense"],
          resultText: "Found the Suspense docs",
        }),
      }),
    );
    expect(
      h.translate(
        toolResult("tool-fetch-1", "Example Domain", { is_error: false }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "webFetch",
          id: h.itemId("tool-fetch-1"),
          url: "https://example.com",
          prompt: "page title",
          pattern: null,
          resultText: "Example Domain",
        }),
      }),
    );
  });

  it("emits fileChange items with diffs for Edit tool uses", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("Let me patch that"));
    expect(
      h.translate(
        toolUse("tool-edit-1", "Edit", {
          file_path: "src/app.ts",
          old_string: "const answer = 1;",
          new_string: "const answer = 2;",
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "fileChange",
          id: h.itemId("tool-edit-1"),
          status: "pending",
          changes: [
            expect.objectContaining({
              path: "src/app.ts",
              diff: expect.stringContaining("const answer = 2;"),
            }),
          ],
        }),
      }),
    );
  });

  it.each(["src/app.ts", "another.ts"])(
    "anchors only the matching completed edit for %s",
    (filePath) => {
      const h = createClaudeDeltaHarness();
      h.translate(assistantText("Edit"));
      h.translate(
        toolUse("edit", "Edit", {
          file_path: "src/app.ts",
          old_string: "before",
          new_string: "after",
        }),
      );

      const done = h
        .translate({
          ...toolResult("edit", "done"),
          tool_use_result: {
            filePath,
            originalFile: "never copied",
            structuredPatch: [
              {
                oldStart: 7,
                oldLines: 2,
                newStart: 7,
                newLines: 2,
                lines: [" context", "-before", "+after"],
              },
            ],
          },
        })
        .find((e) => e.type === "item/completed");

      expect(done?.item).toMatchObject({
        type: "fileChange",
        status: "completed",
        changes: [
          expect.objectContaining({
            diff:
              filePath === "src/app.ts"
                ? "@@ -7,2 +7,2 @@\n context\n-before\n+after\n"
                : expect.not.stringContaining("@@"),
          }),
        ],
      });
      expect(JSON.stringify(done)).not.toContain("never copied");
    },
  );

  it("marks content-only Write tool uses as add changes", () => {
    const h = createClaudeDeltaHarness();

    const started = h
      .translate(
        toolUse("tool-write-1", "Write", {
          path: "src/app.ts",
          content: "console.log('updated');\n",
        }),
      )
      .find((e) => e.type === "item/started");

    expect(started?.item).toMatchObject({
      type: "fileChange",
      id: h.itemId("tool-write-1"),
      status: "pending",
      changes: [{ path: "src/app.ts", kind: "add" }],
    });

    if (!started || started.item.type !== "fileChange") return;
    expect(started.item.changes[0]?.diff).toContain("+++ b/src/app.ts");
  });

  it("preserves structured Agent arguments on tool calls", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("Let me delegate that"));
    expect(
      h.translate(
        toolUse("tool-agent-1", "Agent", {
          subagent_type: "Explore",
          description: "Inspect the docs tree",
          prompt: "List every markdown file",
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: {
          type: "delegation",
          id: h.itemId("tool-agent-1"),
          childRef: "tool-agent-1",
          label: "Inspect the docs tree",
          status: "pending",
          background: false,
          presentation: {
            label: {
              pending: "Running subagent",
              completed: "Subagent finished",
            },
            icon: { glyph: "UserRound" },
            title: "Inspect the docs tree",
            detail: "Explore agent",
          },
        },
      }),
    );
  });

  it("closes a delegation with the child's summary, without Claude's agent metadata", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      toolUse("tool-agent-2", "Agent", {
        subagent_type: "Explore",
        description: "Find the entry point",
        prompt: "Where does the server start?",
        model: "haiku",
      }),
    );
    expect(
      h.translate(
        toolResult("tool-agent-2", [
          {
            type: "text",
            text: "The server starts in apps/server/src/index.ts.\nagentId: abc123 (internal)\n<usage>total_tokens: 12</usage>",
          },
        ]),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: {
          type: "delegation",
          id: h.itemId("tool-agent-2"),
          childRef: "tool-agent-2",
          label: "Find the entry point",
          status: "completed",
          background: false,
          summary: "The server starts in apps/server/src/index.ts.",
          presentation: expect.objectContaining({
            title: "Find the entry point",
            detail: "Explore agent · model haiku",
          }),
        },
      }),
    );
  });

  it("marks a backgrounded Agent call as a background delegation that settles at the launch ack", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      toolUse("tool-agent-bg", "Agent", {
        subagent_type: "general-purpose",
        description: "Survey the build",
        prompt: "Map the build pipeline",
        run_in_background: true,
      }),
    );
    expect(
      h.translate(
        toolResult(
          "tool-agent-bg",
          "Async agent launched successfully.\nagentId: a1 (internal)",
        ),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/delegation/completed",
        scope: { kind: "thread" },
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("tool-agent-bg"),
          background: true,
          status: "completed",
          summary: "Async agent launched successfully.",
          presentation: expect.objectContaining({
            label: {
              pending: "Launching subagent",
              completed: "Launched subagent",
            },
          }),
        }),
      }),
    );
  });

  const imageBlock = {
    type: "image",
    source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
  };

  it.each([
    {
      name: "an image result",
      content: [imageBlock],
      isError: false,
      expected: { type: "imageView" },
    },
    {
      name: "mixed text and image",
      content: [{ type: "text", text: "64x64 PNG" }, imageBlock],
      isError: false,
      expected: { type: "imageView" },
    },
    {
      name: "a text result at an image path",
      content: "not actually an image",
      isError: false,
      expected: { type: "fileRead", status: "completed" },
    },
    {
      name: "a failed read",
      content: [imageBlock],
      isError: true,
      expected: { type: "fileRead", status: "failed" },
    },
  ])(
    "settles an image-path Read once from its result: $name",
    ({ content, isError, expected }) => {
      const harness = createClaudeDeltaHarness();

      const opened = harness.translate({
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: "tool-read-image",
              name: "Read",
              input: { file_path: "/workspace/diagram.png" },
            },
          ],
        },
        session_id: "sess-1",
      });

      expect(opened.filter((event) => event.type === "item/started")).toEqual(
        [],
      );

      const settled = harness.translate({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "tool-read-image",
              content,
              is_error: isError,
            },
          ],
        },
        session_id: "sess-1",
      });

      const lifecycle = settled.filter(
        (event) =>
          event.type === "item/started" || event.type === "item/completed",
      );

      expect(lifecycle.map((event) => event.type)).toEqual([
        "item/started",
        "item/completed",
      ]);

      const item = {
        type: expected.type,
        id: harness.itemId("tool-read-image"),
        path: "/workspace/diagram.png",
      };

      expect(lifecycle[0]).toMatchObject({ item });
      expect(lifecycle[1]).toMatchObject({ item: { ...expected, ...item } });

      if (expected.type === "imageView") {
        expect(lifecycle[1]).not.toHaveProperty("item.presentation");
      }
    },
  );

  it("maps Read, Grep, and Glob to fileRead and search items with presentation", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("Let me inspect the repo"));

    const events = h.translate({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "tool-read-1",
            name: "Read",
            input: { file_path: "src/index.ts" },
          },
          {
            type: "tool_use",
            id: "tool-grep-1",
            name: "Grep",
            input: { pattern: "TODO", path: "src" },
          },
          {
            type: "tool_use",
            id: "tool-glob-1",
            name: "Glob",
            input: { pattern: "**/*.ts", path: "src" },
          },
        ],
      },
      session_id: "sess-1",
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: {
          type: "fileRead",
          id: h.itemId("tool-read-1"),
          path: "src/index.ts",
          status: "pending",
          presentation: {
            label: { pending: "Reading file", completed: "Read file" },
            icon: { glyph: "FileText" },
            title: "index.ts",
          },
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: {
          type: "search",
          id: h.itemId("tool-grep-1"),
          mode: "content",
          query: "TODO",
          path: "src",
          status: "pending",
          presentation: {
            label: { pending: "Searching files", completed: "Searched files" },
            icon: { glyph: "Search" },
            title: "TODO",
          },
        },
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: {
          type: "search",
          id: h.itemId("tool-glob-1"),
          mode: "path",
          query: "**/*.ts",
          path: "src",
          status: "pending",
          presentation: {
            label: { pending: "Finding files", completed: "Found files" },
            icon: { glyph: "FolderOpen" },
            title: "**/*.ts",
          },
        },
      }),
    );

    const closed = h.translate({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "tool-read-1",
            content: "1\texport const x = 1;",
          },
          {
            type: "tool_result",
            tool_use_id: "tool-grep-1",
            content: "src/a.ts:3:// TODO",
          },
        ],
      },
      session_id: "sess-1",
    });

    expect(closed).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: {
          type: "fileRead",
          id: h.itemId("tool-read-1"),
          path: "src/index.ts",
          status: "completed",
          presentation: expect.objectContaining({ title: "index.ts" }),
        },
      }),
    );
    expect(closed).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "search",
          id: h.itemId("tool-grep-1"),
          status: "completed",
        }),
      }),
    );
  });

  it("falls back to generic tool calls for malformed structured args", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("Let me inspect that"));

    const events = h.translate({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          {
            type: "tool_use",
            id: "tool-read-bad-1",
            name: "Read",
            input: "not-an-object",
          },
        ],
      },
      session_id: "sess-1",
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "toolCall",
          id: h.itemId("tool-read-bad-1"),
          tool: "Read",
          status: "pending",
        }),
      }),
    );
    expect(events).not.toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          id: h.itemId("tool-read-bad-1"),
          arguments: expect.anything(),
        }),
      }),
    );
  });

  it("preserves parent_tool_use_id on nested sdk/message events", () => {
    const h = createClaudeDeltaHarness();

    const events = h.translate(
      sdkMsg(
        "",
        toolUse(
          "tool-1",
          "Bash",
          { command: "ls" },
          { parent_tool_use_id: "agent-parent-1" },
        ),
      ),
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-1"),
          parentToolCallId: h.itemId("agent-parent-1"),
        }),
      }),
    );
    expect(h.itemId("agent-parent-1")).not.toBe("agent-parent-1");
  });
});

describe("claude tool-result translation (delta path)", () => {
  it("emits item/completed for user tool results", () => {
    const h = createClaudeDeltaHarness();
    h.translate(assistantText("x"));
    expect(
      h.translate(toolResult("tool-1", "output text", { tool_name: "Bash" })),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-1"),
          status: "completed",
        }),
      }),
    );
  });

  it("folds a task-list result carried as JSON text when the envelope has none", () => {
    const h = createClaudeDeltaHarness();
    h.translate(toolUse("task-list-1", "TaskList", {}));
    expect(
      h.translate(
        toolResult(
          "task-list-1",
          JSON.stringify({
            tasks: [{ id: "1", subject: "Review", status: "in_progress" }],
          }),
        ),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "planSteps",
          steps: [{ step: "Review", status: "active" }],
        }),
      }),
    );
  });

  it("marks Bash tool results with is_error as failed", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      toolUse("tool-1", "Bash", { command: "npm test", cwd: "/repo" }),
    );
    expect(
      h.translate(
        toolResult("tool-1", "command failed", {
          tool_name: "Bash",
          is_error: true,
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-1"),
          command: "npm test",
          cwd: "/repo",
          aggregatedOutput: "command failed",
          exitCode: 1,
          status: "failed",
        }),
      }),
    );
  });

  it("prefers Claude stdout/stderr over placeholder Bash content", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      toolUse("tool-1", "Bash", { command: "printf hi", cwd: "/repo" }),
    );
    expect(
      h.translate(
        toolResult("tool-1", "(Bash completed with no output)", {
          tool_name: "Bash",
          tool_use_result: { stdout: "hi\n", stderr: "" },
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-1"),
          command: "printf hi",
          cwd: "/repo",
          aggregatedOutput: "hi\n",
          status: "completed",
        }),
      }),
    );
  });

  it("strips Claude no-output placeholders when stdout/stderr are empty", () => {
    const h = createClaudeDeltaHarness();
    h.translate(toolUse("tool-1", "Bash", { command: "true", cwd: "/repo" }));

    const completedEvent = h
      .translate(
        toolResult("tool-1", "(Bash completed with no output)", {
          tool_name: "Bash",
          tool_use_result: { stdout: "", stderr: "" },
        }),
      )
      .find((e) => e.type === "item/completed");

    expect(completedEvent?.item).toMatchObject({
      type: "commandExecution",
      id: h.itemId("tool-1"),
      command: "true",
      cwd: "/repo",
      status: "completed",
      exitCode: 0,
    });

    if (completedEvent?.item.type !== "commandExecution") {
      throw new Error("Expected commandExecution completion");
    }

    expect(completedEvent.item.aggregatedOutput).toBeUndefined();
  });

  it("inserts a newline between Claude stdout and stderr", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      toolUse("tool-1", "Bash", {
        command: "printf hi; printf warn >&2",
        cwd: "/repo",
      }),
    );
    expect(
      h.translate(
        toolResult("tool-1", "(Bash completed with no output)", {
          tool_name: "Bash",
          tool_use_result: { stdout: "hi", stderr: "warn\n" },
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-1"),
          aggregatedOutput: "hi\nwarn\n",
          status: "completed",
        }),
      }),
    );
  });

  it("falls back to Claude content when tool_use_result streams are empty", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      toolUse("tool-1", "Bash", { command: "cat output.txt", cwd: "/repo" }),
    );
    expect(
      h.translate(
        toolResult("tool-1", "file output\n", {
          tool_name: "Bash",
          tool_use_result: {},
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-1"),
          command: "cat output.txt",
          cwd: "/repo",
          aggregatedOutput: "file output\n",
          status: "completed",
        }),
      }),
    );
  });

  it("preserves string tool_use_result errors for Bash completions", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      toolUse("tool-1", "Bash", { command: "grep '(' file.txt", cwd: "/repo" }),
    );
    expect(
      h.translate(
        toolResult("tool-1", "(Bash completed with no output)", {
          tool_name: "Bash",
          is_error: true,
          tool_use_result: "Error: Exit code 2\ngrep: parentheses not balanced",
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-1"),
          command: "grep '(' file.txt",
          cwd: "/repo",
          aggregatedOutput:
            "Error: Exit code 2\ngrep: parentheses not balanced",
          exitCode: 2,
          status: "failed",
        }),
      }),
    );
  });

  it("parses explicit exit codes from Claude Bash failures and defaults to 1", () => {
    const h = createClaudeDeltaHarness();
    h.translate(
      toolUse("tool-127", "Bash", { command: "missing-bin", cwd: "/repo" }),
    );
    expect(
      h.translate(
        toolResult("tool-127", "Error: Exit code 127\ncommand not found", {
          tool_name: "Bash",
          is_error: true,
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-127"),
          exitCode: 127,
          status: "failed",
        }),
      }),
    );

    h.translate(
      toolUse("tool-1", "Bash", { command: "rg needle src/", cwd: "/repo" }),
    );
    expect(
      h.translate(
        toolResult("tool-1", "no output", {
          tool_name: "Bash",
          is_error: true,
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("tool-1"),
          exitCode: 1,
          status: "failed",
        }),
      }),
    );
  });

  it("recovers missing tool names from prior tool uses", () => {
    const h = createClaudeDeltaHarness();
    h.translate(toolUse("tool-1", "Edit", { file_path: "notes/todo.txt" }));
    expect(h.translate(toolResult("tool-1", "updated"))).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "fileChange",
          id: h.itemId("tool-1"),
          status: "completed",
        }),
      }),
    );
  });

  it("surfaces late tool results without turn context as unhandled", () => {
    const h = createClaudeDeltaHarness();
    const ctx = { threadId: "thread-1" };
    h.translate(
      toolUse("tool-1", "Bash", { command: "npm test", cwd: "/repo" }),
      ctx,
    );
    h.translate(
      { type: "result", subtype: "end_turn", session_id: "sess-1" },
      ctx,
    );
    expect(
      h.translate(
        toolResult("tool-1", "late output", { tool_name: "Bash" }),
        ctx,
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "provider/unhandled",
        rawType: "sdk/user:tool_result",
        scope: { kind: "thread" },
      }),
    );
  });
});
