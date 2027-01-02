import type { TimelineRow } from "@omnyo/server-contract";
import { describe, expect, it } from "vitest";
import { buildThreadTimelineTurnDetailsFromEvents } from "../src/index.js";
import {
  createTimelineEventFactory,
  fromRows,
  renderTimelineFixture,
} from "./timeline-test-harness.js";
import type { TimelineEventFactory } from "./timeline-test-harness.js";

type TimelineFixtureEvent = ReturnType<
  TimelineEventFactory[keyof TimelineEventFactory]
>;

type TimelineTurnRow = Extract<TimelineRow, { kind: "turn" }>;

type TimelineWorkRow = Extract<TimelineRow, { kind: "work" }>;

interface RenderCompletedTimelineArgs {
  events: TimelineFixtureEvent[];
  workspaceRoot?: string;
}

function renderCompletedTimeline(args: RenderCompletedTimelineArgs) {
  return renderTimelineFixture({
    events: args.events,
    projectionOptions: {
      threadStatus: "idle",
      turnMessageDetail: "summary",
    },
    workspaceRoot: args.workspaceRoot ?? null,
  });
}

function rowSignature(row: TimelineRow): string {
  if (row.kind === "conversation") {
    return `conversation:${row.role}`;
  }

  if (row.kind === "system") {
    return `system:${row.systemKind}`;
  }

  if (row.kind === "work") {
    return `work:${row.workKind}`;
  }

  return `turn:${row.sourceSeqStart}-${row.sourceSeqEnd}`;
}

function rowSignatures(rows: readonly TimelineRow[]): string[] {
  return rows.map(rowSignature);
}

function turnRows(rows: readonly TimelineRow[]): TimelineTurnRow[] {
  return rows.filter((row): row is TimelineTurnRow => row.kind === "turn");
}

function topLevelWorkRows(rows: readonly TimelineRow[]): TimelineWorkRow[] {
  return rows.filter((row): row is TimelineWorkRow => row.kind === "work");
}

function requireOnlyTurnRow(rows: readonly TimelineRow[]): TimelineTurnRow {
  const rowsForTurns = turnRows(rows);
  expect(rowsForTurns).toHaveLength(1);
  const row = rowsForTurns[0];

  if (!row) {
    throw new Error("Expected one turn row");
  }

  return row;
}

describe("completed turn summary rendering", () => {
  it("keeps an assistant answer visible when the provider re-queries and the model answers again", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "SQLite vs Postgres for a desktop app? End with a question.",
    });

    const answer =
      "- SQLite is a file, zero ops.\n- Postgres needs a server.\n**Question for you**: multi-user someday?";

    const hookReply =
      "The verify gate is open: no fresh fast-loop verdict for HEAD, nothing actionable this turn.";

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.turnStarted(),
        event.inputAccepted({ clientRequestId: request.data.requestId }),
        event.assistantCompleted({ itemId: "assistant-1", text: answer }),
        event.assistantCompleted({ itemId: "assistant-2", text: hookReply }),
        event.turnCompleted(),
      ],
    });

    expect(rowSignatures(timeline.rows)).toEqual([
      "conversation:user",
      "conversation:assistant",
      "conversation:assistant",
    ]);
    expect(
      timeline.rows.flatMap((row) =>
        row.kind === "conversation" && row.role === "assistant"
          ? [row.text]
          : [],
      ),
    ).toEqual([answer, hookReply]);
    expect(turnRows(timeline.rows)).toHaveLength(0);
  });

  it("folds narration before work but keeps the answer that precedes a hook reply", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Is the daemon command blob pruning durable?",
    });

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.turnStarted(),
        event.inputAccepted({ clientRequestId: request.data.requestId }),
        event.assistantCompleted({
          itemId: "assistant-1",
          text: "Let me check the pruning code.",
        }),
        event.commandCompleted({ itemId: "tool-1", command: "rg prune" }),
        event.assistantCompleted({
          itemId: "assistant-2",
          text: "Yes: pruning runs inside the daemon transaction, so it is durable.",
        }),
        event.assistantCompleted({
          itemId: "assistant-3",
          text: "The verify gate is still open for HEAD.",
        }),
        event.turnCompleted(),
      ],
    });

    expect(rowSignatures(timeline.rows)).toEqual([
      "conversation:user",
      "turn:4-5",
      "conversation:assistant",
      "conversation:assistant",
    ]);
    const turnRow = requireOnlyTurnRow(timeline.rows);
    expect(turnRow).toMatchObject({
      startedAt: 2,
      completedAt: 8,
      summaryCount: 2,
    });
    expect(rowSignatures(turnRow.children ?? [])).toEqual([
      "conversation:assistant",
      "work:command",
    ]);
  });

  it("keeps turn-scoped environment directory update operations inside the completed turn summary", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "move this thread to the new worktree",
    });

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.turnStarted({ turnId: "turn-env-switch" }),
        event.inputAccepted({
          clientRequestId: request.data.requestId,
          turnId: "turn-env-switch",
        }),
        event.toolCallCompleted({
          itemId: "tool-env-switch",
          tool: "update_environment_directory",
          arguments: {
            path: "/tmp/new-worktree",
          },
          result: "Environment directory updated to /tmp/new-worktree.",
          turnId: "turn-env-switch",
        }),
        event.systemOperation({
          message: "Updated environment directory to /tmp/new-worktree",
          operation: "environment_directory_update",
          operationId: "op-env-switch",
          status: "completed",
          turnId: "turn-env-switch",
        }),
        event.assistantCompleted({
          itemId: "assistant-1",
          text: "Moved the thread to `/tmp/new-worktree`.",
          turnId: "turn-env-switch",
        }),
        event.turnCompleted({ turnId: "turn-env-switch" }),
      ],
    });

    expect(rowSignatures(timeline.rows)).toEqual([
      "conversation:user",
      "turn:4-5",
      "conversation:assistant",
    ]);
    expect(topLevelWorkRows(timeline.rows)).toHaveLength(0);
    expect(timeline.rows.some((row) => row.kind === "system")).toBe(false);

    const turnRow = requireOnlyTurnRow(timeline.rows);
    expect(turnRow.summaryCount).toBe(2);
    expect(rowSignatures(turnRow.children ?? [])).toEqual([
      "work:tool",
      "system:operation",
    ]);
  });

  it("emits summary rows when every completed turn starts from accepted user input", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const firstRequest = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Investigate the timeline behavior",
    });

    const events: TimelineFixtureEvent[] = [
      firstRequest,
      event.turnStarted({ turnId: "turn-1" }),
      event.inputAccepted({
        clientRequestId: firstRequest.data.requestId,
        turnId: "turn-1",
      }),
      event.commandCompleted({
        command: "rg turn-summary packages/thread-view",
        itemId: "tool-1",
        turnId: "turn-1",
      }),
      event.assistantCompleted({
        itemId: "assistant-1",
        text: "The renderer flattens segmented summaries.",
        turnId: "turn-1",
      }),
      event.turnCompleted({ turnId: "turn-1" }),
    ];

    const secondRequest = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Apply the focused fix",
    });

    events.push(
      secondRequest,
      event.turnStarted({ turnId: "turn-2" }),
      event.inputAccepted({
        clientRequestId: secondRequest.data.requestId,
        turnId: "turn-2",
      }),
      event.fileChangeCompleted({
        changes: [
          {
            kind: "update",
            path: "packages/thread-view/src/build-thread-timeline.ts",
          },
        ],
        itemId: "edit-1",
        turnId: "turn-2",
      }),
      event.assistantCompleted({
        itemId: "assistant-2",
        text: "Updated the completed-turn renderer.",
        turnId: "turn-2",
      }),
      event.turnCompleted({ turnId: "turn-2" }),
    );

    const thirdRequest = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Run validation",
    });

    events.push(
      thirdRequest,
      event.turnStarted({ turnId: "turn-3" }),
      event.inputAccepted({
        clientRequestId: thirdRequest.data.requestId,
        turnId: "turn-3",
      }),
      event.commandCompleted({
        command: "pnpm exec turbo run test --filter=@omnyo/thread-view",
        itemId: "tool-3",
        turnId: "turn-3",
      }),
      event.assistantCompleted({
        itemId: "assistant-3",
        text: "Thread-view validation passed.",
        turnId: "turn-3",
      }),
      event.turnCompleted({ turnId: "turn-3" }),
    );

    const timeline = renderCompletedTimeline({ events });

    expect(rowSignatures(timeline.rows)).toEqual([
      "conversation:user",
      "turn:4-4",
      "conversation:assistant",
      "conversation:user",
      "turn:10-10",
      "conversation:assistant",
      "conversation:user",
      "turn:16-16",
      "conversation:assistant",
    ]);
    expect(topLevelWorkRows(timeline.rows)).toHaveLength(0);
    expect(turnRows(timeline.rows).map((row) => row.summaryCount)).toEqual([
      1, 1, 1,
    ]);
    expect(
      turnRows(timeline.rows).map((row) => rowSignatures(row.children ?? [])),
    ).toEqual([["work:command"], ["work:file-change"], ["work:command"]]);
  });

  it("keeps summary rows on both sides of an accepted in-turn steer", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const events: TimelineFixtureEvent[] = [
      event.turnStarted(),
      event.commandCompleted({
        itemId: "tool-before-steer",
        command: "pnpm test",
      }),
    ];

    const steerRequest = event.clientTurnRequested({
      target: { kind: "auto", expectedTurnId: "turn-1" },
      text: "Please account for the restart",
    });

    events.push(
      steerRequest,
      event.inputAccepted({
        clientRequestId: steerRequest.data.requestId,
      }),
      event.commandCompleted({
        itemId: "tool-after-steer",
        command: "sqlite3 ~/.omnyo-dev/app.db '.tables'",
      }),
      event.assistantCompleted({
        itemId: "assistant-1",
        text: "Done.",
      }),
      event.turnCompleted(),
    );

    const timeline = renderCompletedTimeline({
      events,
    });

    expect(rowSignatures(timeline.rows)).toEqual([
      "turn:2-2",
      "conversation:user",
      "turn:5-5",
      "conversation:assistant",
    ]);
    expect(topLevelWorkRows(timeline.rows)).toHaveLength(0);
    expect(turnRows(timeline.rows).map((row) => row.summaryCount)).toEqual([
      1, 1,
    ]);
    expect(
      turnRows(timeline.rows).map((row) => rowSignatures(row.children ?? [])),
    ).toEqual([["work:command"], ["work:command"]]);
  });

  it("keeps a direct answer after an accepted steer across work and an interruption", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });
    const start = event.turnStarted();

    const steer = event.clientTurnRequested({
      target: { kind: "steer", expectedTurnId: "turn-1" },
      text: "Still running?",
    });

    const { rows } = renderCompletedTimeline({
      events: [
        start,
        steer,
        event.inputAccepted({ clientRequestId: steer.data.requestId }),
        event.commandCompleted({ itemId: "check", command: "pnpm test" }),
        event.assistantCompleted({
          itemId: "answer",
          text: "Yes, tests are running.",
        }),
        event.commandCompleted({ itemId: "next", command: "pnpm lint" }),
        event.assistantCompleted({
          itemId: "progress",
          text: "Checking results.",
        }),
        event.turnCompleted({ status: "interrupted" }),
      ],
    });

    expect(rows).toContainEqual(
      expect.objectContaining({
        kind: "conversation",
        role: "assistant",
        text: "Yes, tests are running.",
      }),
    );
  });

  it("keeps the last assistant message visible before an accepted in-turn steer", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const events: TimelineFixtureEvent[] = [
      event.turnStarted(),
      event.commandCompleted({
        itemId: "tool-before-steer",
        command: "pnpm test",
      }),
      event.assistantDelta({
        itemId: "assistant-before-steer",
        delta: "The existing server is still running.",
      }),
    ];

    const steerRequest = event.clientTurnRequested({
      target: { kind: "auto", expectedTurnId: "turn-1" },
      text: "Show me the icon",
    });

    events.push(
      steerRequest,
      event.inputAccepted({
        clientRequestId: steerRequest.data.requestId,
      }),
      event.assistantCompleted({
        itemId: "assistant-before-steer",
        text: "The existing server is still running.",
      }),
      event.commandCompleted({
        itemId: "tool-after-steer",
        command: "open icon-nightly.png",
      }),
      event.assistantCompleted({
        itemId: "assistant-final",
        text: "Here is the nightly icon.",
      }),
      event.turnCompleted(),
    );

    const timeline = renderCompletedTimeline({ events });

    expect(rowSignatures(timeline.rows)).toEqual([
      "turn:2-2",
      "conversation:assistant",
      "conversation:user",
      "turn:7-7",
      "conversation:assistant",
    ]);
    expect(
      timeline.rows
        .filter(
          (row): row is Extract<TimelineRow, { kind: "conversation" }> =>
            row.kind === "conversation",
        )
        .map((row) => row.text),
    ).toEqual([
      "The existing server is still running.",
      "Show me the icon",
      "Here is the nightly icon.",
    ]);
    expect(
      turnRows(timeline.rows).map((row) => rowSignatures(row.children ?? [])),
    ).toEqual([["work:command"], ["work:command"]]);
  });

  it("splits completed turn summaries at external human new-turn boundaries", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const initialRequest = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "start the long turn",
    });

    const events: TimelineFixtureEvent[] = [
      initialRequest,
      event.turnStarted({ turnId: "long-turn" }),
      event.inputAccepted({
        clientRequestId: initialRequest.data.requestId,
        turnId: "long-turn",
      }),
      event.commandCompleted({
        command: "pnpm test",
        itemId: "before-user",
        turnId: "long-turn",
      }),
      event.assistantDelta({
        delta: "The first check passed.",
        itemId: "assistant-before-user",
        turnId: "long-turn",
      }),
    ];

    const followUpRequest = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "new turn while the first turn is still emitting",
    });

    events.push(
      followUpRequest,
      event.assistantCompleted({
        itemId: "assistant-before-user",
        text: "The first check passed.",
        turnId: "long-turn",
      }),
      event.commandCompleted({
        command: "pnpm typecheck",
        itemId: "after-user",
        turnId: "long-turn",
      }),
      event.assistantCompleted({
        itemId: "assistant-1",
        text: "Long turn finished.",
        turnId: "long-turn",
      }),
      event.turnCompleted({ turnId: "long-turn" }),
    );

    const timeline = renderCompletedTimeline({ events });

    expect(rowSignatures(timeline.rows)).toEqual([
      "conversation:user",
      "turn:4-4",
      "conversation:assistant",
      "conversation:user",
      "turn:8-8",
      "conversation:assistant",
    ]);
    expect(
      turnRows(timeline.rows).map((row) => rowSignatures(row.children ?? [])),
    ).toEqual([["work:command"], ["work:command"]]);
  });

  it("does not treat a script request as an external human turn boundary", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const timeline = renderCompletedTimeline({
      events: [
        event.turnStarted(),
        event.commandCompleted({
          itemId: "before-script",
          command: "pnpm test",
        }),
        event.clientTurnRequested({
          text: "The nightly check completed",
          systemMessageKind: "external-message",
          systemMessageSubject: {
            kind: "message-source",
            source: { kind: "script", label: "Nightly check" },
          },
          target: { kind: "new-turn" },
        }),
        event.commandCompleted({
          itemId: "after-script",
          command: "pnpm lint",
        }),
        event.turnCompleted(),
      ],
    });

    expect(
      timeline.projection.entries.flatMap((entry) =>
        entry.kind === "turn"
          ? [entry.turn.externalUserBoundarySeqs ?? []]
          : [],
      ),
    ).toEqual([[]]);
    expect(requireOnlyTurnRow(timeline.rows).children).toMatchObject([
      { kind: "work", callId: "before-script" },
      { kind: "work", callId: "after-script" },
    ]);
  });

  it("keeps provisioning rows before the initial completed turn summary", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "thread-start" },
      text: "start with provisioning",
    });

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.threadProvisioning({
          status: "active",
          entries: [
            {
              type: "step",
              key: "workspace",
              text: "Using workspace",
              status: "started",
            },
          ],
        }),
        event.threadProvisioning({
          status: "completed",
          entries: [],
        }),
        event.turnStarted({ turnId: "turn-1" }),
        event.inputAccepted({
          clientRequestId: request.data.requestId,
          turnId: "turn-1",
        }),
        event.commandCompleted({
          command: "pnpm test",
          itemId: "tool-1",
          turnId: "turn-1",
        }),
        event.assistantCompleted({
          itemId: "assistant-1",
          text: "Done.",
          turnId: "turn-1",
        }),
        event.turnCompleted({ turnId: "turn-1" }),
      ],
    });

    expect(rowSignatures(timeline.rows)).toEqual([
      "conversation:user",
      "system:operation",
      "turn:1-8",
      "conversation:assistant",
    ]);
  });

  it.each([
    {
      label: "agent",
      source: {
        initiator: "agent",
        senderThreadId: "thr_parent",
        text: "Please account for the restart",
      },
    },
    {
      label: "system",
      source: {
        initiator: "system",
        senderThreadId: null,
        text: "[Omnyo system] Continue after reconnect.",
      },
    },
    {
      label: "script",
      source: {
        initiator: "user",
        systemMessageKind: "external-message",
        systemMessageSubject: {
          kind: "message-source",
          source: { kind: "script", label: "Nightly check" },
        },
        text: "The check completed",
      },
    },
    {
      label: "plugin",
      source: {
        initiator: "user",
        systemMessageKind: "external-message",
        systemMessageSubject: {
          kind: "message-source",
          source: { kind: "plugin", pluginId: "workflows" },
        },
        text: "The workflow completed",
      },
    },
    {
      label: "legacy automation",
      source: {
        initiator: "user",
        text: "[bb automation due:auto_nightly] Continue after check",
      },
    },
  ] as const)(
    "does not split completed turn summaries around accepted $label steers",
    ({ source }) => {
      const event = createTimelineEventFactory({ threadId: "thread-1" });

      const events: TimelineFixtureEvent[] = [
        event.turnStarted(),
        event.commandCompleted({
          itemId: "tool-before-steer",
          command: "pnpm test",
        }),
      ];

      const steerRequest = event.clientTurnRequested({
        ...source,
        target: { kind: "auto", expectedTurnId: "turn-1" },
      });

      events.push(
        steerRequest,
        event.inputAccepted({
          clientRequestId: steerRequest.data.requestId,
        }),
        event.commandCompleted({
          itemId: "tool-after-steer",
          command: "sqlite3 ~/.omnyo-dev/app.db '.tables'",
        }),
        event.assistantCompleted({
          itemId: "assistant-1",
          text: "Done.",
        }),
        event.turnCompleted(),
      );

      const timeline = renderCompletedTimeline({ events });

      expect(rowSignatures(timeline.rows)).toEqual([
        "turn:1-7",
        "conversation:assistant",
      ]);
      expect(topLevelWorkRows(timeline.rows)).toHaveLength(0);

      const turnRow = requireOnlyTurnRow(timeline.rows);
      expect(turnRow.summaryCount).toBe(3);
      expect(rowSignatures(turnRow.children ?? [])).toEqual([
        "work:command",
        "conversation:user",
        "work:command",
      ]);
    },
  );

  it("splits completed turn summaries around converted legacy user messages", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const timeline = renderCompletedTimeline({
      events: [
        event.turnStarted(),
        event.commandCompleted({
          itemId: "tool-before-message",
          command: "pnpm test",
        }),
        event.legacyUserMessage({
          text: "Visible legacy update",
        }),
        event.commandCompleted({
          itemId: "tool-after-message",
          command: "git status --short",
        }),
        event.assistantCompleted({
          itemId: "assistant-1",
          text: "Done.",
        }),
        event.turnCompleted(),
      ],
    });

    expect(rowSignatures(timeline.rows)).toEqual([
      "turn:2-2",
      "conversation:assistant",
      "turn:4-4",
      "conversation:assistant",
    ]);
    expect(topLevelWorkRows(timeline.rows)).toHaveLength(0);
    expect(turnRows(timeline.rows).map((row) => row.summaryCount)).toEqual([
      1, 1,
    ]);
    expect(
      turnRows(timeline.rows).map((row) => rowSignatures(row.children ?? [])),
    ).toEqual([["work:command"], ["work:command"]]);
  });

  it("does not synthesize empty summary rows for user-only completed turns", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "No work needed",
    });

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.turnStarted(),
        event.inputAccepted({
          clientRequestId: request.data.requestId,
        }),
        event.assistantCompleted({
          itemId: "assistant-1",
          text: "Done.",
        }),
        event.turnCompleted(),
      ],
    });

    expect(rowSignatures(timeline.rows)).toEqual([
      "conversation:user",
      "conversation:assistant",
    ]);
    expect(turnRows(timeline.rows)).toHaveLength(0);
  });
});

describe("flat completed turn display", () => {
  function narratedTurn() {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Is the daemon command blob pruning durable?",
    });

    const liveEvents = [
      request,
      event.turnStarted(),
      event.inputAccepted({ clientRequestId: request.data.requestId }),
      event.assistantCompleted({
        itemId: "assistant-1",
        text: "Let me check the pruning code.",
      }),
      event.commandCompleted({ itemId: "tool-1", command: "rg prune" }),
      event.assistantCompleted({
        itemId: "assistant-2",
        text: "Yes: pruning runs inside the daemon transaction.",
      }),
    ];

    return {
      liveEvents,
      finishedEvents: [...liveEvents, event.turnCompleted()],
    };
  }

  it("keeps a finished turn's rows exactly as they rendered while it ran", () => {
    const { liveEvents, finishedEvents } = narratedTurn();

    const live = renderTimelineFixture({
      completedTurnDisplay: "flat",
      events: liveEvents,
      includeNestedRows: false,
      projectionOptions: {
        threadStatus: "active",
        turnMessageDetail: "summary",
      },
    });

    const finished = renderTimelineFixture({
      completedTurnDisplay: "flat",
      events: finishedEvents,
      includeNestedRows: false,
      projectionOptions: { threadStatus: "idle", turnMessageDetail: "summary" },
    });

    expect(rowSignatures(finished.rows)).toEqual([
      "conversation:user",
      "conversation:assistant",
      "work:command",
      "conversation:assistant",
    ]);
    expect(finished.rows.map((row) => row.id)).toEqual(
      live.rows.map((row) => row.id),
    );
    expect(turnRows(finished.rows)).toHaveLength(0);
    expect(finished.text).not.toContain("Worked for");
  });

  it("keeps the work of a finished turn that summary detail would drop", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const finished = renderTimelineFixture({
      completedTurnDisplay: "flat",
      events: [
        event.turnStarted(),
        event.commandCompleted({ itemId: "tool-1", command: "pnpm test" }),
        event.assistantCompleted({
          itemId: "assistant-1",
          text: "All tests pass.",
        }),
        event.turnCompleted(),
      ],
      includeNestedRows: false,
      projectionOptions: { threadStatus: "idle", turnMessageDetail: "summary" },
    });

    expect(rowSignatures(finished.rows)).toEqual([
      "work:command",
      "conversation:assistant",
    ]);
  });

  it("answers a turn details request with the flat rows instead of a missing match", () => {
    const { finishedEvents } = narratedTurn();
    const events = fromRows(finishedEvents);

    const detailOptions = {
      includeDiagnosticOperations: false,
      sourceSeqStart: 4,
      threadName: "",
      threadStatus: "idle" as const,
      turnId: "turn-1",
      workspaceRoot: null,
    };

    const flat = buildThreadTimelineTurnDetailsFromEvents({
      events,
      options: { ...detailOptions, completedTurnDisplay: "flat" },
    });

    const collapsed = buildThreadTimelineTurnDetailsFromEvents({
      events,
      options: { ...detailOptions, completedTurnDisplay: "collapse" },
    });

    expect(flat.kind).toBe("ungrouped");
    expect(flat.kind === "ungrouped" ? rowSignatures(flat.rows) : []).toEqual([
      "conversation:user",
      "conversation:assistant",
      "work:command",
      "conversation:assistant",
    ]);
    expect(collapsed.kind).toBe("matched");
    expect(
      collapsed.kind === "matched" ? rowSignatures(collapsed.rows) : [],
    ).toEqual(["conversation:assistant", "work:command"]);
  });
});

describe("completed turn activity counts", () => {
  it("keeps approvals out of the folded row", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Deploy it.",
    });

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.turnStarted(),
        event.inputAccepted({ clientRequestId: request.data.requestId }),
        event.commandCompleted({ itemId: "tool-1", command: "pnpm build" }),
        event.permissionGrantLifecycle({ status: "resolved" }),
        event.commandCompleted({ itemId: "tool-2", command: "pnpm deploy" }),
        event.assistantCompleted({ itemId: "assistant-1", text: "Deployed." }),
        event.turnCompleted(),
      ],
    });

    expect(topLevelWorkRows(timeline.rows).map((row) => row.workKind)).toEqual([
      "approval",
    ]);
  });

  it("folds machinery that follows the answer into the same row", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Collect the state.",
    });

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.turnStarted(),
        event.inputAccepted({ clientRequestId: request.data.requestId }),
        event.commandCompleted({ itemId: "tool-1", command: "pnpm build" }),
        event.assistantCompleted({
          itemId: "assistant-1",
          text: "I am collecting the stored state.",
        }),
        event.commandCompleted({ itemId: "tool-2", command: "pnpm test" }),
        event.turnCompleted(),
      ],
    });

    expect(topLevelWorkRows(timeline.rows)).toHaveLength(0);
    expect(requireOnlyTurnRow(timeline.rows).activity).toEqual({
      commands: 2,
      failures: 0,
      files: 0,
      searches: 0,
      tools: 0,
      warnings: 0,
    });
  });

  it("keeps work that follows a human steer below the steer", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Run the tests.",
    });

    const steer = event.clientTurnRequested({
      target: { kind: "auto", expectedTurnId: "turn-1" },
      text: "Also run lint",
    });

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.turnStarted(),
        event.inputAccepted({ clientRequestId: request.data.requestId }),
        event.commandCompleted({ itemId: "tool-1", command: "pnpm test" }),
        event.assistantCompleted({
          itemId: "assistant-1",
          text: "Tests are next",
        }),
        steer,
        event.inputAccepted({ clientRequestId: steer.data.requestId }),
        event.commandCompleted({ itemId: "tool-2", command: "pnpm lint" }),
        event.turnCompleted(),
      ],
    });

    expect(timeline.rows.map((row) => row.kind)).toEqual([
      "conversation",
      "turn",
      "conversation",
      "conversation",
      "work",
    ]);
    expect(requireOnlyTurnRow(timeline.rows).activity?.commands).toBe(1);
    expect(topLevelWorkRows(timeline.rows)).toMatchObject([
      { callId: "tool-2" },
    ]);
  });

  it("keeps work that follows an approval's answer in its own fold after the approval", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Deploy it.",
    });

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.turnStarted(),
        event.inputAccepted({ clientRequestId: request.data.requestId }),
        event.commandCompleted({ itemId: "tool-1", command: "pnpm build" }),
        event.permissionGrantLifecycle({ status: "resolved" }),
        event.assistantCompleted({ itemId: "assistant-1", text: "Deployed." }),
        event.commandCompleted({ itemId: "tool-2", command: "pnpm verify" }),
        event.turnCompleted(),
      ],
    });

    expect(
      timeline.rows.map((row) =>
        row.kind === "work" ? `work:${row.workKind}` : row.kind,
      ),
    ).toEqual([
      "conversation",
      "turn",
      "work:approval",
      "turn",
      "conversation",
    ]);
    expect(turnRows(timeline.rows).map((row) => row.children)).toMatchObject([
      [{ callId: "tool-1" }],
      [{ callId: "tool-2" }],
    ]);
  });

  it("counts commands, files, searches, warnings and failures on the folded row", () => {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Check the build.",
    });

    const timeline = renderCompletedTimeline({
      events: [
        request,
        event.turnStarted(),
        event.inputAccepted({ clientRequestId: request.data.requestId }),
        event.providerWarning({ summary: "Model metadata not found" }),
        event.commandCompleted({ itemId: "tool-1", command: "pnpm build" }),
        event.commandCompleted({
          itemId: "tool-2",
          command: "pnpm test",
          exitCode: 1,
          status: "failed",
        }),
        event.fileReadCompleted({
          itemId: "read-1",
          path: "/repo/a.ts",
          cmd: "cat /repo/a.ts",
        }),
        event.fileReadCompleted({
          itemId: "read-2",
          path: "/repo/a.ts",
          cmd: "cat /repo/a.ts",
        }),
        event.fileReadCompleted({
          itemId: "read-3",
          path: "/repo/b.ts",
          cmd: "cat /repo/b.ts",
        }),
        event.assistantCompleted({ itemId: "assistant-1", text: "Done." }),
        event.turnCompleted(),
      ],
    });

    expect(requireOnlyTurnRow(timeline.rows).activity).toEqual({
      commands: 2,
      failures: 1,
      files: 2,
      searches: 0,
      tools: 0,
      warnings: 1,
    });
  });

  function finishedActivity(
    work: (event: TimelineEventFactory) => TimelineFixtureEvent[],
    workspaceRoot?: string,
  ) {
    const event = createTimelineEventFactory({ threadId: "thread-1" });

    const request = event.clientTurnRequested({
      target: { kind: "new-turn" },
      text: "Do the work.",
    });

    return requireOnlyTurnRow(
      renderCompletedTimeline({
        events: [
          request,
          event.turnStarted(),
          event.inputAccepted({ clientRequestId: request.data.requestId }),
          ...work(event),
          event.assistantCompleted({ itemId: "assistant-1", text: "Done." }),
          event.turnCompleted(),
        ],
        workspaceRoot,
      }).rows,
    ).activity;
  }

  it("counts a file once when it is read by a relative path and edited by an absolute path", () => {
    const activity = finishedActivity(
      (event) => [
        event.commandCompleted({
          itemId: "read-1",
          command: "sed -n 1,50p src/foo.ts",
        }),
        event.commandCompleted({
          itemId: "read-2",
          command: "sed -n 1,50p ./src/foo.ts",
        }),
        event.fileChangeCompleted({
          itemId: "edit-1",
          changes: [
            {
              path: "/Users/developer/projects/x/src/foo.ts",
              kind: "update",
              diff: "@@ -1 +1 @@\n-old\n+new",
            },
          ],
        }),
      ],
      "/Users/developer/projects/x",
    );

    expect(activity?.files).toBe(1);
  });

  it("does not report directory listings as searches", () => {
    const activity = finishedActivity((event) => [
      event.commandCompleted({ itemId: "list-1", command: "ls src" }),
      event.commandCompleted({
        itemId: "list-2",
        command: "find . -maxdepth 1",
      }),
    ]);

    expect(activity).toMatchObject({ commands: 2, searches: 0 });
  });

  it("excludes benign exit-1 probes and recovered misses from turn failure counts across providers", () => {
    const activity = finishedActivity((event) => [
      event.commandCompleted({
        itemId: "rg-miss-agy",
        command: `rg -n "claudeProfile|withClaudeProfile" apps/ 2>/dev/null`,
        exitCode: 1,
        status: "completed",
      }),
      event.commandCompleted({
        itemId: "rg-miss-codex",
        command: `/bin/zsh -lc "rg -n missing src/"`,
        exitCode: 1,
        status: "failed",
      }),
      event.commandCompleted({
        itemId: "auth-status-claude",
        command: `claude auth status --json 2>&1`,
        exitCode: 1,
        status: "failed",
      }),
      event.commandCompleted({
        itemId: "lint-fail",
        command: "pnpm exec oxlint --fix src/",
        exitCode: 254,
        status: "failed",
      }),
      event.commandCompleted({
        itemId: "lint-pass",
        command: "pnpm exec oxlint --deny-warnings src/",
        exitCode: 0,
        status: "completed",
      }),
    ]);

    expect(activity?.failures).toBe(0);

    const unrecovered = finishedActivity((event) => [
      event.commandCompleted({
        itemId: "test-fail",
        command: "pnpm test",
        exitCode: 1,
        status: "failed",
      }),
      event.commandCompleted({
        itemId: "status-after",
        command: "git status",
        exitCode: 0,
        status: "completed",
      }),
    ]);

    expect(unrecovered?.failures).toBe(1);
  });
});
