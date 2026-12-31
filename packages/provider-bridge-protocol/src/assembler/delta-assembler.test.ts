import { describe, expect, it } from "vitest";
import type { ClientTurnRequestId, ThreadEvent } from "@omnyo/domain";
import { threadScope, turnScope } from "@omnyo/domain";
import type { DeltaItemShape, ThreadDelta } from "../thread-delta.js";
import {
  createDeltaAssembler,
  type DeltaAssembler,
} from "./delta-assembler.js";
import { createBridgeDeltaEventCollector } from "../testing/bridge-delta-assembly.js";

const THREAD_ID = "thr_1";

const CREQ = "creq_abcdefghjk" as ClientTurnRequestId;

const CREQ_2 = "creq_bcdefghjkm" as ClientTurnRequestId;

function createAssembler(
  opts: Partial<Parameters<typeof createDeltaAssembler>[0]> = {},
): DeltaAssembler {
  return createDeltaAssembler({
    providerId: "pi",
    entropyPrefix: "as-test",
    textDeltaFlushMs: 0,
    ...opts,
  });
}

function assemble(
  assembler: DeltaAssembler,
  ...deltas: ThreadDelta[]
): ThreadEvent[] {
  return assembler.assemble({ threadId: THREAD_ID, deltas });
}

function openTurn(
  opts: Partial<Parameters<typeof createDeltaAssembler>[0]> = {},
) {
  const assembler = createAssembler(opts);
  assemble(assembler, { kind: "turn.open" });

  return {
    assembler,
    turnId: assembler.getOpenTurnId(THREAD_ID) ?? "",
    run: (...deltas: ThreadDelta[]) => assemble(assembler, ...deltas),
  };
}

function createClocked(
  opts: Partial<Parameters<typeof createDeltaAssembler>[0]> = {},
) {
  let nowMs = 0;

  const assembler = createAssembler({
    providerId: "claude-code",
    now: () => nowMs,
    ...opts,
  });

  return {
    assembler,
    advance: (ms: number) => {
      nowMs += ms;
    },
    run: (...deltas: ThreadDelta[]) => assemble(assembler, ...deltas),
  };
}

const types = (events: ThreadEvent[]) => events.map((event) => event.type);

const bashOpen = (providerItemId: string): ThreadDelta => ({
  kind: "item.open",
  key: { providerItemId },
  item: { type: "command", command: "npm test", cwd: "/repo" },
});

const textDelta = (
  key: { providerItemId?: string; channel?: string; parentRef?: string },
  channel: "agentMessage" | "reasoningText" | "reasoningSummary" | "plan",
  text: string,
  providerTurnId?: string,
): ThreadDelta => ({
  kind: "item.textDelta",
  key,
  channel,
  text,
  ...(providerTurnId ? { providerTurnId } : {}),
});

function itemOf(event: ThreadEvent | undefined) {
  switch (event?.type) {
    case "item/started":
    case "item/completed":
    case "item/delegation/progress":
    case "item/delegation/completed":
      return event.item;
    default:
      return undefined;
  }
}

function turnIdOf(event: ThreadEvent | undefined): string {
  return event !== undefined && "scope" in event && event.scope.kind === "turn"
    ? event.scope.turnId
    : "";
}

describe("delta assembler", () => {
  it("queues accepted input and drains it right after turn/started", () => {
    const assembler = createAssembler();
    expect(
      assemble(assembler, { kind: "input.accepted", clientRequestId: CREQ }),
    ).toEqual([]);

    const events = assemble(assembler, { kind: "turn.open" });
    expect(types(events)).toEqual(["turn/started", "turn/input/accepted"]);
    expect(events[1]).toMatchObject({
      clientRequestId: CREQ,
      scope: events[0]?.scope,
    });
  });

  it("emits accepted input immediately into an already-open turn", () => {
    const { turnId, run } = openTurn();

    expect(run({ kind: "input.accepted", clientRequestId: CREQ_2 })).toEqual([
      expect.objectContaining({
        type: "turn/input/accepted",
        clientRequestId: CREQ_2,
        scope: turnScope(turnId),
      }),
    ]);
  });

  it("claimIfIdle boundary opens and settles a turn only when input is pending", () => {
    const assembler = createAssembler();
    expect(
      assemble(assembler, {
        kind: "turn.boundary",
        status: "completed",
        claimIfIdle: true,
      }),
    ).toEqual([]);

    assemble(assembler, { kind: "input.accepted", clientRequestId: CREQ });
    expect(
      types(
        assemble(assembler, {
          kind: "turn.boundary",
          status: "completed",
          claimIfIdle: true,
        }),
      ),
    ).toEqual(["turn/started", "turn/input/accepted", "turn/completed"]);
  });

  it("a non-claiming boundary without an open turn settles nothing", () => {
    const assembler = createAssembler();
    assemble(assembler, { kind: "input.accepted", clientRequestId: CREQ });
    expect(
      assemble(assembler, { kind: "turn.boundary", status: "completed" }),
    ).toEqual([]);
  });

  it("boundary carries error and providerCheckpointId onto turn/completed", () => {
    const { assembler, run } = openTurn();

    expect(
      run({
        kind: "turn.boundary",
        status: "failed",
        error: { message: "boom" },
        providerCheckpointId: "ckpt-1",
      }),
    ).toEqual([
      expect.objectContaining({
        type: "turn/completed",
        status: "failed",
        error: { message: "boom" },
        providerCheckpointId: "ckpt-1",
      }),
    ]);
    expect(assembler.getOpenTurnId(THREAD_ID)).toBeUndefined();
  });

  it("records main-run state only on an open turn", () => {
    const assembler = createAssembler();
    expect(
      assemble(assembler, { kind: "turn.mainRun", state: "idle" }),
    ).toEqual([]);
    expect(assembler.getOpenTurnId(THREAD_ID)).toBeUndefined();

    assemble(assembler, { kind: "turn.open" });
    const turnId = assembler.getOpenTurnId(THREAD_ID) ?? "";
    expect(
      assemble(
        assembler,
        { kind: "turn.mainRun", state: "idle" },
        { kind: "turn.mainRun", state: "running" },
      ),
    ).toEqual([
      expect.objectContaining({
        type: "turn/mainRun/updated",
        scope: turnScope(turnId),
        state: "idle",
      }),
      expect.objectContaining({
        type: "turn/mainRun/updated",
        scope: turnScope(turnId),
        state: "running",
      }),
    ]);

    assemble(assembler, { kind: "turn.boundary", status: "completed" });
    expect(
      assemble(assembler, { kind: "turn.mainRun", state: "running" }),
    ).toEqual([]);
  });

  it("mints a fresh turn id for every turn (never reuses across boundaries)", () => {
    const assembler = createAssembler();
    const first = assemble(assembler, { kind: "turn.open" });
    assemble(assembler, { kind: "turn.boundary", status: "completed" });
    const second = assemble(assembler, { kind: "turn.open" });

    expect(turnIdOf(first[0])).toMatch(/^as-test-t\d+$/);
    expect(turnIdOf(second[0])).toMatch(/^as-test-t\d+$/);
    expect(turnIdOf(first[0])).not.toBe(turnIdOf(second[0]));
  });

  it("settles a paired close from its terminal shape under the opened id", () => {
    const { run } = openTurn();
    const started = run(bashOpen("tc-1"));
    expect(started).toEqual([
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "commandExecution",
          command: "npm test",
          cwd: "/repo",
          status: "pending",
        }),
      }),
    ]);

    const closed = run({
      kind: "item.close",
      key: { providerItemId: "tc-1" },
      status: "failed",
      exitCode: 1,
      aggregatedOutput: "tests failed",
      item: { type: "command", command: "npm test", cwd: "/repo" },
    });

    expect(closed).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          command: "npm test",
          cwd: "/repo",
          aggregatedOutput: "tests failed",
          exitCode: 1,
          status: "failed",
        }),
      }),
    ]);
    expect(itemOf(closed[0])?.id).toBe(itemOf(started[0])?.id);
  });

  it("builds the bare completed item on close-without-open", () => {
    const { run } = openTurn();

    expect(
      run({
        kind: "item.close",
        key: { providerItemId: "tc-late" },
        status: "completed",
        exitCode: 0,
        aggregatedOutput: "late output",
        item: { type: "command", command: "", cwd: "" },
      }),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          command: "",
          cwd: "",
          aggregatedOutput: "late output",
          status: "completed",
        }),
      }),
    ]);
  });

  it("settles both shapes when the terminal shape differs from the opened one", () => {
    const { run } = openTurn();

    const started = run({
      kind: "item.open",
      key: { providerItemId: "tc-re" },
      item: { type: "tool", tool: "Read file" },
    });

    const events = run({
      kind: "item.close",
      key: { providerItemId: "tc-re" },
      status: "completed",
      item: {
        type: "fileChange",
        changes: [
          { path: "/tmp/a.ts", kind: "update", oldText: "old", newText: "new" },
        ],
      },
    });

    expect(types(events)).toEqual(["item/completed", "item/completed"]);
    const settled = events.flatMap((e) => (itemOf(e) ? [itemOf(e)!] : []));
    expect(settled.map((item) => item.type)).toEqual([
      "toolCall",
      "fileChange",
    ]);

    const startedId = itemOf(started[0])?.id ?? "";

    for (const item of settled) {
      expect(item.id).toBe(startedId);
      expect("status" in item && item.status).toBe("completed");
    }
  });

  const openPresentation = {
    label: { pending: "Reading file", completed: "Read file" },
    icon: { glyph: "FileText" },
    title: "src/index.ts",
  };

  const closePresentation = { ...openPresentation, detail: "12 lines" };

  const toolOpen = (
    providerItemId: string,
    presentation?: typeof openPresentation,
  ): ThreadDelta => ({
    kind: "item.open",
    key: { providerItemId },
    item: { type: "tool", tool: "Read", args: { path: "src/index.ts" } },
    ...(presentation === undefined ? {} : { presentation }),
  });

  it("persists the open presentation and echoes it onto a close that carries none", () => {
    const { run } = openTurn();
    const started = itemOf(run(toolOpen("tc-1", openPresentation))[0]);
    expect(started).toMatchObject({
      type: "toolCall",
      presentation: openPresentation,
    });

    const closed = itemOf(
      run({
        kind: "item.close",
        key: { providerItemId: "tc-1" },
        status: "completed",
        item: { type: "tool", tool: "Read", result: "…" },
      })[0],
    );

    expect(closed).toMatchObject({
      type: "toolCall",
      status: "completed",
      presentation: openPresentation,
    });
  });

  it("lets the close's presentation win over the opened one", () => {
    const { run } = openTurn();
    run(toolOpen("tc-1", openPresentation));

    const closed = itemOf(
      run({
        kind: "item.close",
        key: { providerItemId: "tc-1" },
        status: "completed",
        item: { type: "tool", tool: "Read" },
        presentation: closePresentation,
      })[0],
    );

    expect(closed).toMatchObject({ presentation: closePresentation });
  });

  it("keeps each settled shape's own presentation on a dual-settle", () => {
    const { run } = openTurn();
    run(toolOpen("tc-re", openPresentation));

    const settled = run({
      kind: "item.close",
      key: { providerItemId: "tc-re" },
      status: "completed",
      item: {
        type: "fileChange",
        changes: [{ path: "/tmp/a.ts", kind: "update", diff: "+x" }],
      },
      presentation: closePresentation,
    }).map(itemOf);

    expect(settled.map((item) => item?.type)).toEqual([
      "toolCall",
      "fileChange",
    ]);
    expect(settled[0]).toMatchObject({ presentation: openPresentation });
    expect(settled[1]).toMatchObject({ presentation: closePresentation });
  });

  it("adds no presentation key to v2 items that never carried one", () => {
    const { run } = openTurn();
    const started = itemOf(run(toolOpen("tc-1"))[0]);

    const closed = itemOf(
      run({
        kind: "item.close",
        key: { providerItemId: "tc-1" },
        status: "completed",
        item: { type: "tool", tool: "Read" },
      })[0],
    );

    expect(started).not.toHaveProperty("presentation");
    expect(closed).not.toHaveProperty("presentation");
  });

  it("clears pairing state at the turn boundary so late closes get bare items", () => {
    const { run } = openTurn();
    run(
      bashOpen("tc-1"),
      { kind: "turn.boundary", status: "completed" },
      { kind: "turn.open" },
    );

    expect(
      run({
        kind: "item.close",
        key: { providerItemId: "tc-1" },
        status: "completed",
        aggregatedOutput: "late output",
        item: { type: "command", command: "", cwd: "" },
      }),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          command: "",
          cwd: "",
          aggregatedOutput: "late output",
        }),
      }),
    ]);
  });

  it("builds file-change items with diffs from the carried changes", () => {
    const { run } = openTurn();

    const editShape: DeltaItemShape = {
      type: "fileChange",
      changes: [
        {
          path: "src/app.ts",
          kind: "update",
          oldText: "const enabled = false;\n",
          newText: "const enabled = true;\n",
        },
      ],
    };

    expect(
      run({
        kind: "item.open",
        key: { providerItemId: "tc-edit" },
        item: editShape,
      })[0],
    ).toMatchObject({
      type: "item/started",
      item: {
        type: "fileChange",
        status: "pending",
        changes: [
          expect.objectContaining({
            path: "src/app.ts",
            kind: "update",
            diff: expect.stringContaining("const enabled = true;"),
          }),
        ],
      },
    });

    expect(
      run({
        kind: "item.close",
        key: { providerItemId: "tc-edit" },
        status: "completed",
        item: editShape,
      })[0],
    ).toMatchObject({
      type: "item/completed",
      item: {
        type: "fileChange",
        status: "completed",
        changes: [expect.objectContaining({ path: "src/app.ts" })],
      },
    });
  });

  it("keeps result text as the error only on failed file changes", () => {
    const { run } = openTurn();

    const editShape: DeltaItemShape = {
      type: "fileChange",
      changes: [{ path: "src/app.ts", kind: "update" }],
    };

    const settle = (
      providerItemId: string,
      status: "completed" | "failed",
      resultText: string,
    ) => {
      run({ kind: "item.open", key: { providerItemId }, item: editShape });

      return itemOf(
        run({
          kind: "item.close",
          key: { providerItemId },
          status,
          resultText,
          item: editShape,
        })[0],
      );
    };

    expect(
      settle("tc-failed", "failed", "Could not find the exact text"),
    ).toMatchObject({
      type: "fileChange",
      status: "failed",
      error: "Could not find the exact text",
    });
    expect(
      settle("tc-ok", "completed", "Successfully replaced text"),
    ).not.toHaveProperty("error");
    expect(settle("tc-blank", "failed", "  \n")).not.toHaveProperty("error");
  });

  it("maps parentRef through the provider→app id map for nested items", () => {
    const { run } = openTurn();

    const parentStarted = run({
      kind: "item.open",
      key: { providerItemId: "agent-parent-1" },
      item: { type: "tool", tool: "task", args: {} },
    });

    const childStarted = run({
      kind: "item.open",
      key: { providerItemId: "tc-child", parentRef: "agent-parent-1" },
      item: { type: "command", command: "ls", cwd: "/repo" },
    });

    expect(childStarted[0]).toMatchObject({
      type: "item/started",
      item: { parentToolCallId: itemOf(parentStarted[0])?.id },
    });
  });

  it("a child-first parentRef mints the parent id instead of leaking the raw provider id", () => {
    const { run } = openTurn();

    const childStarted = run({
      kind: "item.open",
      key: { providerItemId: "tc-child", parentRef: "agent-parent-1" },
      item: { type: "command", command: "ls", cwd: "/repo" },
    });

    const childParentId = itemOf(childStarted[0])?.parentToolCallId;
    expect(childParentId).toBeDefined();
    expect(childParentId).not.toBe("agent-parent-1");

    const parentStarted = run({
      kind: "item.open",
      key: { providerItemId: "agent-parent-1" },
      item: { type: "tool", tool: "task", args: {} },
    });

    expect(parentStarted[0]).toMatchObject({
      type: "item/started",
      item: { id: childParentId },
    });
  });

  it("diffs cumulative snapshots into append deltas and resets", () => {
    const { run } = openTurn();
    run(bashOpen("tc-1"));

    const snap = (text: string): ThreadDelta => ({
      kind: "command.outputSnapshot",
      key: { providerItemId: "tc-1" },
      text,
    });

    const first = run(snap("FIRST\n"));
    expect(first).toEqual([
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "FIRST\n",
      }),
    ]);
    expect(first[0]).not.toHaveProperty("reset");
    expect(run(snap("FIRST\n"))).toEqual([]);
    expect(run(snap(""))).toEqual([]);
    expect(run(snap("FIRST\nSECOND\n"))).toEqual([
      expect.objectContaining({ delta: "SECOND\n" }),
    ]);
    expect(run(snap("RESET\n"))).toEqual([
      expect.objectContaining({ delta: "RESET\n", reset: true }),
    ]);
  });

  it("addresses output deltas by the minted app item id", () => {
    const { assembler, run } = openTurn();
    const started = run(bashOpen("tc-1"));
    const appItemId = itemOf(started[0])?.id ?? "";

    expect(
      run({
        kind: "command.outputSnapshot",
        key: { providerItemId: "tc-1" },
        text: "OUT\n",
      }),
    ).toEqual([expect.objectContaining({ itemId: appItemId, delta: "OUT\n" })]);
    expect(assembler.getAppItemId(THREAD_ID, "tc-1")).toBe(appItemId);
    expect(assembler.getProviderItemId(THREAD_ID, appItemId)).toBe("tc-1");
  });

  it("drops snapshots for items it never saw open", () => {
    const { run } = openTurn();
    expect(
      run({
        kind: "command.outputSnapshot",
        key: { providerItemId: "tc-unknown" },
        text: "OUT\n",
      }),
    ).toEqual([]);
  });

  it("clears snapshot history across turns so a repeat emits in full", () => {
    const { run } = openTurn();
    run(
      bashOpen("tc-1"),
      {
        kind: "command.outputSnapshot",
        key: { providerItemId: "tc-1" },
        text: "FIRST\n",
      },
      { kind: "turn.boundary", status: "completed" },
      { kind: "turn.open" },
      bashOpen("tc-1"),
    );

    expect(
      run({
        kind: "command.outputSnapshot",
        key: { providerItemId: "tc-1" },
        text: "FIRST\nSECOND\n",
      }),
    ).toEqual([expect.objectContaining({ delta: "FIRST\nSECOND\n" })]);
  });

  it("attaches currentOrLast context-window updates to the turn that just closed", () => {
    const { turnId, run } = openTurn();
    run({ kind: "turn.boundary", status: "completed" });

    expect(
      run({
        kind: "contextWindow",
        used: 54_321,
        size: 123_456,
        estimated: true,
        attach: "currentOrLast",
      }),
    ).toEqual([
      expect.objectContaining({
        type: "thread/contextWindowUsage/updated",
        scope: turnScope(turnId),
        contextWindowUsage: {
          usedTokens: 54_321,
          modelContextWindow: 123_456,
          estimated: true,
        },
      }),
    ]);
  });

  it("falls back to thread scope when no turn ever opened for a context-window update", () => {
    const assembler = createAssembler();
    expect(
      assemble(assembler, {
        kind: "contextWindow",
        used: 10,
        estimated: true,
        attach: "currentOrLast",
      }),
    ).toEqual([expect.objectContaining({ scope: threadScope() })]);
  });

  it("scopes context.compacted to the current-or-last turn and drops it with none", () => {
    const assembler = createAssembler();
    expect(assemble(assembler, { kind: "context.compacted" })).toEqual([]);
    assemble(assembler, { kind: "turn.open" });
    const turnId = assembler.getOpenTurnId(THREAD_ID) ?? "";
    assemble(assembler, { kind: "turn.boundary", status: "completed" });
    expect(assemble(assembler, { kind: "context.compacted" })).toEqual([
      expect.objectContaining({
        type: "thread/compacted",
        scope: turnScope(turnId),
      }),
    ]);
  });

  it("a settling error fails the open turn after the error event", () => {
    const { assembler, turnId, run } = openTurn();

    expect(
      run({
        kind: "provider.error",
        message: "Provider error",
        detail: "quota exhausted",
        settlesTurn: true,
      }),
    ).toEqual([
      expect.objectContaining({
        type: "provider/error",
        scope: turnScope(turnId),
        message: "Provider error",
        detail: "quota exhausted",
      }),
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(turnId),
        status: "failed",
        error: { message: "quota exhausted" },
      }),
    ]);
    expect(assembler.getOpenTurnId(THREAD_ID)).toBeUndefined();
  });

  it("a settling error claims a turn through pending accepted input", () => {
    const assembler = createAssembler();
    assemble(assembler, { kind: "input.accepted", clientRequestId: CREQ });
    expect(
      types(
        assemble(assembler, {
          kind: "provider.error",
          message: "Provider error",
          settlesTurn: true,
        }),
      ),
    ).toEqual([
      "turn/started",
      "turn/input/accepted",
      "provider/error",
      "turn/completed",
    ]);
  });

  it("an idle settling error stays a thread-scoped diagnostic and fabricates no turn", () => {
    const assembler = createAssembler();
    expect(
      assemble(assembler, {
        kind: "provider.error",
        message: "Provider error",
        settlesTurn: true,
      }),
    ).toEqual([
      expect.objectContaining({
        type: "provider/error",
        scope: threadScope(),
      }),
    ]);
  });

  it("a retry error keeps the turn open", () => {
    const { assembler, run } = openTurn();
    expect(
      run({
        kind: "provider.error",
        message: "Provider error",
        detail: "temporary failure",
        willRetry: true,
      }),
    ).toEqual([
      expect.objectContaining({ type: "provider/error", willRetry: true }),
    ]);
    expect(assembler.getOpenTurnId(THREAD_ID)).toBeDefined();
  });

  it("scopes unhandled events to the open turn only when vouched", () => {
    const { turnId, run } = openTurn();

    const raw = {
      jsonrpc: "2.0" as const,
      method: "sdk/message",
      params: { future: true },
    };

    expect(
      run({
        kind: "unhandled",
        raw,
        rawType: "sdk/unknown",
        vouchedTurn: true,
      }),
    ).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "pi",
        rawType: "sdk/unknown",
        rawEvent: raw,
        scope: turnScope(turnId),
      }),
    ]);
    expect(
      run({
        kind: "unhandled",
        raw,
        rawType: "sdk/unknown",
        vouchedTurn: false,
      }),
    ).toEqual([expect.objectContaining({ scope: threadScope() })]);
    run({ kind: "turn.boundary", status: "completed" });
    expect(
      run({
        kind: "unhandled",
        raw,
        rawType: "sdk/unknown",
        vouchedTurn: true,
      }),
    ).toEqual([expect.objectContaining({ scope: threadScope() })]);
  });

  it("drops onlyIfNoTurn unhandled events while a turn is open", () => {
    const { run } = openTurn();

    const delta: ThreadDelta = {
      kind: "unhandled",
      raw: {
        jsonrpc: "2.0" as const,
        method: "acp/update",
        params: { update: { sessionUpdate: "tool_call_update" } },
      },
      rawType: "acp/update:tool_call_update",
      vouchedTurn: false,
      onlyIfNoTurn: true,
    };

    expect(run(delta)).toEqual([]);
    run({ kind: "turn.boundary", status: "completed" });
    expect(run(delta)).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        scope: threadScope(),
      }),
    ]);
  });

  it("scopes vouched warnings to the open turn and idle warnings to the thread", () => {
    const assembler = createAssembler();
    expect(
      assemble(assembler, {
        kind: "provider.warning",
        summary: "History not restored",
        vouchedTurn: true,
      }),
    ).toEqual([
      expect.objectContaining({
        type: "provider/warning",
        summary: "History not restored",
        category: "general",
        scope: threadScope(),
      }),
    ]);
    assemble(assembler, { kind: "turn.open" });
    const turnId = assembler.getOpenTurnId(THREAD_ID) ?? "";
    expect(
      assemble(assembler, {
        kind: "provider.warning",
        summary: "Mid-turn warning",
        vouchedTurn: true,
      }),
    ).toEqual([expect.objectContaining({ scope: turnScope(turnId) })]);
  });

  it("never fabricates a turn for turnless item deltas: fallback surfaces, no fallback drops", () => {
    const assembler = createAssembler();

    const raw = {
      jsonrpc: "2.0" as const,
      method: "sdk/message",
      params: { message: { type: "tool_execution_start" } },
    };

    expect(
      assemble(assembler, {
        kind: "item.open",
        key: { providerItemId: "tc-1" },
        item: { type: "command", command: "npm test", cwd: "/repo" },
        noTurnFallback: { raw, rawType: "sdk/tool_execution_start" },
      }),
    ).toEqual([
      expect.objectContaining({
        type: "provider/unhandled",
        providerId: "pi",
        rawType: "sdk/tool_execution_start",
        rawEvent: raw,
        scope: threadScope(),
      }),
    ]);
    expect(
      assemble(
        assembler,
        textDelta({ channel: "assistant" }, "agentMessage", "orphan"),
      ),
    ).toEqual([]);
    expect(assembler.getOpenTurnId(THREAD_ID)).toBeUndefined();
  });

  it("turnless item deltas do not claim pending accepted input", () => {
    const assembler = createAssembler();
    assemble(assembler, { kind: "input.accepted", clientRequestId: CREQ });
    expect(
      assemble(assembler, {
        kind: "item.close",
        key: { providerItemId: "tc-1" },
        status: "completed",
        item: { type: "command", command: "", cwd: "" },
      }),
    ).toEqual([]);

    expect(
      types(
        assemble(assembler, {
          kind: "turn.boundary",
          status: "completed",
          claimIfIdle: true,
        }),
      ),
    ).toEqual(["turn/started", "turn/input/accepted", "turn/completed"]);
  });

  it("session.ended interrupts the open turn and its open items", () => {
    const { assembler, turnId, run } = openTurn();
    run(bashOpen("tc-1"));
    expect(run({ kind: "session.ended" })).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "commandExecution",
          command: "npm test",
          status: "interrupted",
        }),
      }),
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(turnId),
        status: "interrupted",
      }),
    ]);
    expect(assembler.getOpenTurnId(THREAD_ID)).toBeUndefined();
  });

  it("session.ended on an idle thread with no pending input settles nothing", () => {
    expect(assemble(createAssembler(), { kind: "session.ended" })).toEqual([]);
  });

  it("session.ended claims and settles a turn owed to pending accepted input", () => {
    const assembler = createAssembler();
    assemble(assembler, { kind: "input.accepted", clientRequestId: CREQ });
    expect(types(assemble(assembler, { kind: "session.ended" }))).toEqual([
      "turn/started",
      "turn/input/accepted",
      "turn/completed",
    ]);
  });

  it("keeps threads isolated and ids unique across threads", () => {
    const assembler = createAssembler();

    const a = assembler.assemble({
      threadId: "thr_a",
      deltas: [{ kind: "turn.open" }],
    });

    const b = assembler.assemble({
      threadId: "thr_b",
      deltas: [{ kind: "turn.open" }],
    });

    expect(turnIdOf(a[0])).not.toBe(turnIdOf(b[0]));
    expect(assembler.getOpenTurnId("thr_a")).toBe(turnIdOf(a[0]));
    expect(assembler.getOpenTurnId("thr_b")).toBe(turnIdOf(b[0]));
  });
});

describe("delta assembler (keyed provider turns)", () => {
  it("keeps several keyed turns open at once and settles only the named one", () => {
    const assembler = createAssembler();

    const events = assemble(
      assembler,
      { kind: "turn.open", providerTurnId: "parent-turn" },
      { kind: "turn.open", providerTurnId: "child-turn" },
      {
        kind: "turn.boundary",
        providerTurnId: "child-turn",
        status: "completed",
      },
      {
        kind: "item.close",
        key: { providerItemId: "msg-1" },
        status: "completed",
        item: { type: "agentMessage", text: "still going" },
        providerTurnId: "parent-turn",
      },
    );

    const parentTurnId = assembler.getAppTurnId(THREAD_ID, "parent-turn") ?? "";
    const childTurnId = assembler.getAppTurnId(THREAD_ID, "child-turn") ?? "";
    expect(parentTurnId).not.toBe(childTurnId);
    expect(types(events)).toEqual([
      "turn/started",
      "turn/started",
      "turn/completed",
      "item/completed",
    ]);
    expect(events[3]).toMatchObject({ scope: turnScope(parentTurnId) });
    expect(assembler.getProviderTurnId(THREAD_ID, parentTurnId)).toBe(
      "parent-turn",
    );
  });

  it("scopes a delta for a never-opened vouched turn without fabricating turn/started", () => {
    const assembler = createAssembler();

    const events = assemble(assembler, {
      kind: "context.compacted",
      providerTurnId: "turn-x",
    });

    expect(types(events)).toEqual(["thread/compacted"]);
    const turnId = assembler.getAppTurnId(THREAD_ID, "turn-x") ?? "";
    expect(events[0]).toMatchObject({ scope: turnScope(turnId) });
  });

  it("emits turn/started once before the first vouched item, text, output, or input event", () => {
    const assembler = createAssembler();

    const events = assemble(
      assembler,
      textDelta({ providerItemId: "msg-1" }, "agentMessage", "hi", "turn-v1"),
      {
        kind: "item.textClose",
        key: { providerItemId: "msg-1" },
        channel: "agentMessage",
        text: "hi",
        providerTurnId: "turn-v1",
      },
      {
        kind: "input.accepted",
        clientRequestId: CREQ,
        providerTurnId: "turn-v2",
      },
      {
        kind: "item.outputDelta",
        key: { providerItemId: "cmd-1" },
        channel: "command",
        text: "out\n",
        providerTurnId: "turn-v2",
      },
    );

    const turnV1 = assembler.getAppTurnId(THREAD_ID, "turn-v1") ?? "";
    const turnV2 = assembler.getAppTurnId(THREAD_ID, "turn-v2") ?? "";

    expect(types(events)).toEqual([
      "turn/started",
      "item/started",
      "item/agentMessage/delta",
      "item/completed",
      "turn/started",
      "turn/input/accepted",
      "item/commandExecution/outputDelta",
    ]);
    expect(events[0]).toMatchObject({
      type: "turn/started",
      scope: turnScope(turnV1),
    });
    expect(events[4]).toMatchObject({
      type: "turn/started",
      scope: turnScope(turnV2),
    });
  });

  it("acknowledges vouched accepted input against the named turn, not a queue", () => {
    const assembler = createAssembler();

    const events = assemble(
      assembler,
      { kind: "turn.open", providerTurnId: "turn-1" },
      {
        kind: "input.accepted",
        clientRequestId: CREQ,
        providerTurnId: "turn-1",
      },
    );

    expect(types(events)).toEqual(["turn/started", "turn/input/accepted"]);
    expect(events[1]).toMatchObject({
      clientRequestId: CREQ,
      scope: events[0]?.scope,
    });
  });

  it("synthesizes item/started for a delta-first textDelta and reuses the id on close", () => {
    const assembler = createAssembler();

    const events = assemble(
      assembler,
      { kind: "turn.open", providerTurnId: "turn-1" },
      textDelta({ providerItemId: "msg-1" }, "agentMessage", "hel", "turn-1"),
      textDelta({ providerItemId: "msg-1" }, "agentMessage", "lo", "turn-1"),
      {
        kind: "item.close",
        key: { providerItemId: "msg-1" },
        status: "completed",
        item: { type: "agentMessage", text: "hello", phase: "commentary" },
        providerTurnId: "turn-1",
      },
    );

    expect(types(events)).toEqual([
      "turn/started",
      "item/started",
      "item/agentMessage/delta",
      "item/agentMessage/delta",
      "item/completed",
    ]);

    const startedId = itemOf(events[1])?.id ?? "";
    expect(startedId).not.toBe("");
    expect(events[4]).toMatchObject({
      item: {
        type: "agentMessage",
        id: startedId,
        text: "hello",
        phase: "commentary",
      },
    });
  });

  it("never synthesizes an open for output deltas", () => {
    const assembler = createAssembler();

    const events = assemble(
      assembler,
      { kind: "turn.open", providerTurnId: "turn-1" },
      {
        kind: "item.outputDelta",
        key: { providerItemId: "cmd-1" },
        channel: "command",
        text: "line\n",
        providerTurnId: "turn-1",
      },
    );

    expect(types(events)).toEqual([
      "turn/started",
      "item/commandExecution/outputDelta",
    ]);
    const itemId = assembler.getAppItemId(THREAD_ID, "cmd-1") ?? "";
    expect(events[1]).toMatchObject({ itemId, delta: "line\n" });
  });

  it("drops a repeated provider-identified close and reopens on explicit open", () => {
    const assembler = createAssembler();

    const close: ThreadDelta = {
      kind: "item.close",
      key: { providerItemId: "cmd-1" },
      status: "completed",
      item: { type: "command", command: "git status", cwd: "/repo" },
      providerTurnId: "turn-1",
    };

    const open: ThreadDelta = {
      kind: "item.open",
      key: { providerItemId: "cmd-1" },
      item: { type: "command", command: "git status", cwd: "/repo" },
      providerTurnId: "turn-1",
    };

    const events = assemble(
      assembler,
      { kind: "turn.open", providerTurnId: "turn-1" },
      open,
      close,
      close,
      open,
      close,
    );

    expect(events.filter((e) => e.type === "item/completed")).toHaveLength(2);
    const itemId = assembler.getAppItemId(THREAD_ID, "cmd-1") ?? "";
    expect(
      events
        .filter((e) => e.type === "item/started")
        .map((e) => itemOf(e)?.id ?? ""),
    ).toEqual([itemId, itemId]);
  });

  it("does not dedup channel-keyed closes (bridge-local item families)", () => {
    const { run } = openTurn();

    const write: ThreadDelta = {
      kind: "item.close",
      key: { channel: "fs-write" },
      status: "completed",
      item: {
        type: "fileChange",
        changes: [{ path: "a.txt", kind: "add", newText: "hi\n" }],
      },
    };

    expect(
      run(write, write).filter((e) => e.type === "item/completed"),
    ).toHaveLength(2);
  });

  it("session.reset starts a fresh provider id space for the thread", () => {
    const assembler = createAssembler();
    assemble(
      assembler,
      { kind: "turn.open", providerTurnId: "turn-1" },
      bashOpen("cmd-1"),
    );
    const firstItemId = assembler.getAppItemId(THREAD_ID, "cmd-1") ?? "";
    assemble(assembler, { kind: "session.reset" });
    expect(assembler.getAppTurnId(THREAD_ID, "turn-1")).toBeUndefined();

    const events = assemble(
      assembler,
      { kind: "turn.open", providerTurnId: "turn-1" },
      {
        kind: "item.open",
        key: { providerItemId: "cmd-1" },
        item: { type: "command", command: "npm test", cwd: "/repo" },
        providerTurnId: "turn-1",
      },
    );

    const reopenedId = itemOf(events[1])?.id ?? "";
    expect(reopenedId).not.toBe("");
    expect(reopenedId).not.toBe(firstItemId);
  });

  it("threadScoped errors never adopt the open turn; vouched errors scope to it", () => {
    const assembler = createAssembler();
    assemble(assembler, { kind: "turn.open", providerTurnId: "turn-1" });
    const turnId = assembler.getAppTurnId(THREAD_ID, "turn-1") ?? "";

    const [threadScoped] = assemble(assembler, {
      kind: "provider.error",
      message: "Provider error",
      detail: "boom",
      threadScoped: true,
    });

    expect(threadScoped).toMatchObject({ scope: threadScope() });

    const [vouched] = assemble(assembler, {
      kind: "provider.error",
      message: "Provider error",
      detail: "boom",
      providerTurnId: "turn-1",
      errorInfo: {
        category: "stream-disconnected",
        providerCode: "responseStreamDisconnected",
        httpStatusCode: 502,
      },
    });

    expect(vouched).toMatchObject({
      scope: turnScope(turnId),
      errorInfo: { category: "stream-disconnected", httpStatusCode: 502 },
    });
  });
});

describe("delta assembler unified streaming dialect", () => {
  const assistantKey = { channel: "assistant" };

  it("synthesizes item/started for an anonymous stream and settles it from the accumulated text", () => {
    const { run } = openTurn();

    const first = run(textDelta(assistantKey, "agentMessage", "Hel"));
    expect(types(first)).toEqual(["item/started", "item/agentMessage/delta"]);
    const itemId = itemOf(first[0])?.id ?? "";
    run(textDelta(assistantKey, "agentMessage", "lo"));

    expect(
      run({
        kind: "item.textClose",
        key: assistantKey,
        channel: "agentMessage",
      }),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        item: { type: "agentMessage", id: itemId, text: "Hello" },
      }),
    ]);

    const next = run(textDelta(assistantKey, "agentMessage", "again"));
    expect(next[0]?.type).toBe("item/started");
    expect(itemOf(next[0])?.id).not.toBe(itemId);
  });

  it("prefers provider-final text on close, and a bare close with text completes a fresh item", () => {
    const { run } = openTurn();
    const first = run(textDelta(assistantKey, "agentMessage", "partial"));
    const itemId = itemOf(first[0])?.id ?? "";

    const closed = run({
      kind: "item.textClose",
      key: assistantKey,
      channel: "agentMessage",
      text: "final text",
    });

    expect(itemOf(closed[0])).toEqual({
      type: "agentMessage",
      id: itemId,
      text: "final text",
    });

    const bare = run({
      kind: "item.textClose",
      key: { channel: "thinking-0" },
      channel: "reasoningText",
      text: "thought it through",
    });

    expect(types(bare)).toEqual(["item/completed"]);
    expect(itemOf(bare[0])).toMatchObject({
      type: "reasoning",
      summary: [],
      content: ["thought it through"],
    });
  });

  it("completes nothing for a whitespace-only or empty accumulated close but still releases the key", () => {
    const { run } = openTurn();
    run(textDelta(assistantKey, "agentMessage", "  \n"));
    expect(
      run({
        kind: "item.textClose",
        key: assistantKey,
        channel: "agentMessage",
      }),
    ).toEqual([]);
    expect(
      run({
        kind: "item.textClose",
        key: { channel: "thought" },
        channel: "reasoningText",
      }),
    ).toEqual([]);
    expect(run(textDelta(assistantKey, "agentMessage", "real"))[0]?.type).toBe(
      "item/started",
    );
  });

  it("keeps reasoning summary and content on their own channels", () => {
    const { run } = openTurn();
    const key = { providerItemId: "rs-1" };

    expect(types(run(textDelta(key, "reasoningSummary", "Sum")))).toEqual([
      "item/started",
      "item/reasoning/summaryTextDelta",
    ]);
    run(textDelta(key, "reasoningText", "Body"));

    const closed = run({
      kind: "item.textClose",
      key,
      channel: "reasoningText",
    });

    expect(itemOf(closed[0])).toMatchObject({
      type: "reasoning",
      summary: ["Sum"],
      content: ["Body"],
    });
    expect(
      run({
        kind: "item.textClose",
        key,
        channel: "reasoningText",
        text: "again",
      }),
    ).toEqual([]);
  });

  it("a tool item.open releases anonymous assistant streams in its scope but not provider-named items", () => {
    const { run } = openTurn();

    const anonKey = { channel: "assistant", parentRef: "agent-1" };
    const anonymous = run(textDelta(anonKey, "agentMessage", "a"));

    const named = run(
      textDelta({ providerItemId: "msg-1" }, "agentMessage", "b"),
    );

    const anonymousId = itemOf(anonymous[0])?.id;
    const namedId = itemOf(named[0])?.id;

    run({
      kind: "item.open",
      key: { providerItemId: "tc-root" },
      item: { type: "tool", tool: "Read" },
    });
    expect(
      itemOf(run(textDelta(anonKey, "agentMessage", "a2"))[0]),
    ).toBeUndefined();

    run({
      kind: "item.open",
      key: { providerItemId: "tc-child", parentRef: "agent-1" },
      item: { type: "tool", tool: "Read" },
    });

    const afterAnonymous = run(textDelta(anonKey, "agentMessage", "a3"));
    expect(afterAnonymous[0]?.type).toBe("item/started");
    expect(itemOf(afterAnonymous[0])?.id).not.toBe(anonymousId);
    expect(
      run(textDelta({ providerItemId: "msg-1" }, "agentMessage", "b2")),
    ).toEqual([
      expect.objectContaining({
        type: "item/agentMessage/delta",
        itemId: namedId,
      }),
    ]);
  });

  it("session.ended settles a streamed item with its text and an unstreamed one with its opened shape", () => {
    const { run } = openTurn();
    run(
      {
        kind: "item.open",
        key: { providerItemId: "msg-1" },
        item: { type: "agentMessage", text: "" },
      },
      textDelta({ providerItemId: "msg-1" }, "agentMessage", "partial"),
      {
        kind: "item.open",
        key: { providerItemId: "msg-2" },
        item: { type: "agentMessage", text: "opened whole" },
      },
    );
    expect(
      run({ kind: "session.ended" }).map((e) => itemOf(e) ?? e.type),
    ).toEqual([
      expect.objectContaining({ type: "agentMessage", text: "partial" }),
      expect.objectContaining({ type: "agentMessage", text: "opened whole" }),
      "turn/completed",
    ]);
  });
});

describe("delta assembler unified usage dialect", () => {
  const usage = {
    totalTokens: 50,
    inputTokens: 30,
    cachedInputTokens: 5,
    cacheReadInputTokens: 3,
    cacheWriteInputTokens: 2,
    outputTokens: 15,
    reasoningOutputTokens: 0,
  };

  it("forwards usage verbatim to the open-or-last turn and never accumulates", () => {
    const { turnId, run } = openTurn();
    run({ kind: "turn.boundary", status: "completed" });

    const delta: ThreadDelta = {
      kind: "usage",
      total: { ...usage, totalTokens: 100 },
      last: usage,
      modelContextWindow: 128_000,
    };

    expect(run(delta)).toEqual([
      expect.objectContaining({
        type: "thread/tokenUsage/updated",
        scope: turnScope(turnId),
        tokenUsage: {
          total: { ...usage, totalTokens: 100 },
          last: usage,
          modelContextWindow: 128_000,
        },
      }),
    ]);
    expect(run(delta)[0]).toMatchObject({
      tokenUsage: { total: { totalTokens: 100 } },
    });
  });

  it("scopes usage and a contextWindow reading to a vouched provider turn", () => {
    const assembler = createAssembler();

    const events = assemble(
      assembler,
      { kind: "turn.open", providerTurnId: "turn-1" },
      {
        kind: "usage",
        total: usage,
        last: usage,
        modelContextWindow: 128_000,
        providerTurnId: "turn-1",
      },
      {
        kind: "contextWindow",
        used: usage.totalTokens,
        size: 128_000,
        estimated: false,
        attach: "currentOrLast",
        providerTurnId: "turn-1",
      },
    );

    const turnId = assembler.getAppTurnId(THREAD_ID, "turn-1") ?? "";
    expect(types(events)).toEqual([
      "turn/started",
      "thread/tokenUsage/updated",
      "thread/contextWindowUsage/updated",
    ]);
    expect(events[1]).toMatchObject({ scope: turnScope(turnId) });
    expect(events[2]).toMatchObject({
      scope: turnScope(turnId),
      contextWindowUsage: {
        usedTokens: 50,
        modelContextWindow: 128_000,
        estimated: false,
      },
    });
  });

  it("drops usage with no turn to attach to", () => {
    expect(
      assemble(createAssembler(), {
        kind: "usage",
        total: usage,
        last: usage,
        modelContextWindow: null,
      }),
    ).toEqual([]);
  });
});

describe("delta assembler grammar v3 core kinds", () => {
  it.each([
    {
      shape: {
        type: "fileRead",
        path: "src/index.ts",
        cmd: "cat src/index.ts",
      },
      started: {
        type: "fileRead",
        path: "src/index.ts",
        cmd: "cat src/index.ts",
        status: "pending",
      },
    },
    {
      shape: {
        type: "search",
        mode: "content",
        query: "TODO",
        path: "src",
        cmd: "rg TODO src",
      },
      started: {
        type: "search",
        mode: "content",
        query: "TODO",
        path: "src",
        status: "pending",
      },
    },
    {
      shape: {
        type: "planSteps",
        steps: [{ step: "Read the spec", status: "completed" }],
        explanation: "first pass",
      },
      started: {
        type: "planSteps",
        steps: [{ step: "Read the spec", status: "completed" }],
        explanation: "first pass",
        status: "pending",
      },
    },
  ] satisfies { shape: DeltaItemShape; started: object }[])(
    "opens $shape.type pending and settles it from the terminal shape under one id",
    ({ shape, started }) => {
      const { turnId, run } = openTurn();

      const [open] = run({
        kind: "item.open",
        key: { providerItemId: "v3-1", parentRef: "agent-1" },
        item: shape,
      });

      expect(open).toMatchObject({
        type: "item/started",
        scope: turnScope(turnId),
      });
      const startedItem = itemOf(open);
      expect(startedItem).toMatchObject(started);
      const parentId = startedItem?.parentToolCallId ?? "";
      expect(parentId).not.toBe("");
      expect(parentId).not.toBe("agent-1");

      const [closed] = run({
        kind: "item.close",
        key: { providerItemId: "v3-1", parentRef: "agent-1" },
        status: "failed",
        item: shape,
      });

      expect(closed?.type).toBe("item/completed");
      expect(itemOf(closed)).toMatchObject({
        ...started,
        id: startedItem?.id,
        status: "failed",
        parentToolCallId: parentId,
      });
    },
  );

  it("omits optional fileRead/search fields the shape never carried", () => {
    const { run } = openTurn();

    expect(
      itemOf(
        run({
          kind: "item.open",
          key: { providerItemId: "r-1" },
          item: { type: "fileRead", path: "README.md" },
        })[0],
      ),
    ).not.toHaveProperty("cmd");

    const search = itemOf(
      run({
        kind: "item.open",
        key: { providerItemId: "s-1" },
        item: { type: "search", mode: "list", query: "" },
      })[0],
    );

    expect(search).not.toHaveProperty("path");
    expect(search).not.toHaveProperty("cmd");
  });

  it("settles a v3 item opened as a generic tool and re-shaped at close (dual-settle)", () => {
    const { run } = openTurn();
    run({
      kind: "item.open",
      key: { providerItemId: "tc-1" },
      item: { type: "tool", tool: "Read", args: { path: "a.ts" } },
    });

    const events = run({
      kind: "item.close",
      key: { providerItemId: "tc-1" },
      status: "completed",
      item: { type: "fileRead", path: "a.ts" },
    });

    expect(events.map((e) => itemOf(e)?.type)).toEqual([
      "toolCall",
      "fileRead",
    ]);
    expect(new Set(events.map((e) => itemOf(e)?.id)).size).toBe(1);
  });

  it("interrupts open v3 items on session.ended with their started fields", () => {
    const { run } = openTurn();
    run(
      {
        kind: "item.open",
        key: { providerItemId: "r-1" },
        item: { type: "fileRead", path: "a.ts" },
      },
      {
        kind: "item.open",
        key: { providerItemId: "d-1" },
        item: {
          type: "delegation",
          childRef: "child-1",
          label: "Explore",
          background: false,
        },
      },
    );
    const events = run({ kind: "session.ended" });
    expect(types(events)).toEqual([
      "item/completed",
      "item/completed",
      "turn/completed",
    ]);
    expect(itemOf(events[0])).toMatchObject({
      type: "fileRead",
      path: "a.ts",
      status: "interrupted",
    });
    expect(itemOf(events[1])).toMatchObject({
      type: "delegation",
      childRef: "child-1",
      status: "interrupted",
    });
  });

  it("settles a foreground delegation through the turn-scoped item/completed", () => {
    const { turnId, run } = openTurn();

    const base = {
      type: "delegation" as const,
      childRef: "child-1",
      label: "Explore the repo",
      background: false,
    };

    run({ kind: "item.open", key: { providerItemId: "d-1" }, item: base });

    expect(
      run({
        kind: "item.close",
        key: { providerItemId: "d-1" },
        status: "completed",
        item: { ...base, summary: "Found three call sites." },
      })[0],
    ).toMatchObject({
      type: "item/completed",
      scope: turnScope(turnId),
      item: {
        type: "delegation",
        status: "completed",
        summary: "Found three call sites.",
      },
    });
  });

  it("routes a background delegation through thread-scoped progress and completion across turns", () => {
    const { turnId: spawningTurnId, run } = openTurn({
      providerId: "claude-code",
      progressThrottleMs: 0,
    });

    const presentation = {
      label: { pending: "Delegating", completed: "Delegated" },
      icon: { glyph: "Bot" },
    };

    const shape: DeltaItemShape = {
      type: "delegation",
      childRef: "agent-7",
      label: "Audit the tests",
      background: true,
    };

    const [started] = run({
      kind: "item.open",
      key: { providerItemId: "d-bg" },
      item: shape,
      presentation,
    });

    expect(started).toMatchObject({
      type: "item/started",
      scope: turnScope(spawningTurnId),
      item: { type: "delegation", status: "pending", presentation },
    });
    const delegationId = itemOf(started)?.id;

    expect(types(run({ kind: "turn.boundary", status: "completed" }))).toEqual([
      "turn/completed",
    ]);

    expect(
      run({
        kind: "item.progress",
        key: { providerItemId: "d-bg" },
        snapshot: { ...shape, summary: "Halfway through." },
      })[0],
    ).toMatchObject({
      type: "item/delegation/progress",
      scope: threadScope(),
      item: {
        id: delegationId,
        status: "pending",
        summary: "Halfway through.",
        presentation,
      },
    });

    const [completed] = run({
      kind: "item.close",
      key: { providerItemId: "d-bg" },
      status: "completed",
      item: shape,
    });

    expect(completed).toMatchObject({
      type: "item/delegation/completed",
      scope: threadScope(),
      item: {
        id: delegationId,
        status: "completed",
        background: true,
        presentation,
      },
    });
    expect(itemOf(completed)).not.toHaveProperty("summary");
  });

  it("a background delegation close without an open builds the bare terminal item", () => {
    expect(
      assemble(createAssembler(), {
        kind: "item.close",
        key: { providerItemId: "d-late" },
        status: "failed",
        item: {
          type: "delegation",
          childRef: "agent-9",
          label: "Late child",
          background: true,
          summary: "Crashed.",
        },
      }),
    ).toEqual([
      expect.objectContaining({
        type: "item/delegation/completed",
        scope: threadScope(),
        item: expect.objectContaining({
          type: "delegation",
          status: "failed",
          summary: "Crashed.",
        }),
      }),
    ]);
  });

  it("session.ended leaves background delegations open like background tasks", () => {
    const { run } = openTurn();
    run({
      kind: "item.open",
      key: { providerItemId: "d-bg" },
      item: {
        type: "delegation",
        childRef: "agent-7",
        label: "Long audit",
        background: true,
      },
    });
    expect(types(run({ kind: "session.ended" }))).toEqual(["turn/completed"]);
  });
});

describe("delta assembler extension kinds", () => {
  const presentation = {
    label: { pending: "Updating goal", completed: "Goal updated" },
    icon: { glyph: "Target" },
    title: "Ship WS1a",
  };

  it("opens and settles an extension item with its opaque payload and the delta's presentation", () => {
    const { run } = openTurn();

    const [started] = run({
      kind: "item.open",
      key: { providerItemId: "x-1", parentRef: "agent-1" },
      item: {
        type: "extension",
        kind: "provider-codex/goal",
        payload: { objective: "Ship WS1a", tokensUsed: 12 },
      },
      presentation,
    });

    const startedItem = itemOf(started);
    expect(startedItem).toMatchObject({
      type: "extension",
      kind: "provider-codex/goal",
      payload: { objective: "Ship WS1a", tokensUsed: 12 },
      status: "pending",
      presentation,
    });
    expect(startedItem?.parentToolCallId).toBeDefined();

    const [closed] = run({
      kind: "item.close",
      key: { providerItemId: "x-1", parentRef: "agent-1" },
      status: "completed",
      item: {
        type: "extension",
        kind: "provider-codex/goal",
        payload: { objective: "Ship WS1a", tokensUsed: 40 },
      },
    });

    expect(itemOf(closed)).toEqual({
      ...startedItem,
      payload: { objective: "Ship WS1a", tokensUsed: 40 },
      status: "completed",
    });
  });

  it("treats two extension kinds as two classifications on close (dual-settle)", () => {
    const { run } = openTurn();
    run({
      kind: "item.open",
      key: { providerItemId: "x-1" },
      item: { type: "extension", kind: "plugin-a/one", payload: 1 },
      presentation,
    });

    const events = run({
      kind: "item.close",
      key: { providerItemId: "x-1" },
      status: "completed",
      item: { type: "extension", kind: "plugin-a/two", payload: 2 },
      presentation,
    });

    expect(
      events.map((event) => {
        const item = itemOf(event);

        return item?.type === "extension" ? item.kind : item?.type;
      }),
    ).toEqual(["plugin-a/one", "plugin-a/two"]);
  });

  it("interrupts an open extension item on session.ended with its presentation intact", () => {
    const { run } = openTurn();
    run({
      kind: "item.open",
      key: { providerItemId: "x-1" },
      item: { type: "extension", kind: "plugin-a/one", payload: null },
      presentation,
    });
    const [interrupted] = run({ kind: "session.ended" });
    expect(itemOf(interrupted)).toMatchObject({
      type: "extension",
      kind: "plugin-a/one",
      status: "interrupted",
      presentation,
    });
  });

  it("emits plugin thread state as a thread-scoped extensionState event", () => {
    expect(
      assemble(createAssembler(), {
        kind: "extension.state",
        extensionKind: "provider-codex/goal",
        payload: { objective: "Ship WS1a", status: "active" },
      }),
    ).toEqual([
      {
        type: "thread/extensionState/updated",
        threadId: "",
        providerThreadId: "",
        scope: threadScope(),
        kind: "provider-codex/goal",
        payload: { objective: "Ship WS1a", status: "active" },
      },
    ]);
  });
});

describe("delta assembler background tasks and progress policy", () => {
  function taskShape(
    overrides: Partial<
      Extract<DeltaItemShape, { type: "backgroundTask" }>
    > = {},
  ): Extract<DeltaItemShape, { type: "backgroundTask" }> {
    return {
      type: "backgroundTask",
      familyId: "wf-1",
      taskType: "local_workflow",
      description: "run the workflow",
      status: "pending",
      taskStatus: "running",
      skipTranscript: false,
      ...overrides,
    };
  }

  const TASK_KEY = { providerItemId: "task:wf-1" };

  it("materializes started(turn) → progress(thread, throttled) → completed(thread)", () => {
    const { assembler, advance, run } = createClocked();
    run({ kind: "turn.open" });
    const turnId = assembler.getOpenTurnId(THREAD_ID) ?? "";

    expect(
      run({ kind: "item.open", key: TASK_KEY, item: taskShape() }),
    ).toEqual([
      expect.objectContaining({
        type: "item/started",
        scope: turnScope(turnId),
        item: expect.objectContaining({
          type: "backgroundTask",
          familyId: "wf-1",
          taskType: "local_workflow",
          status: "pending",
        }),
      }),
    ]);
    const itemId = assembler.getAppItemId(THREAD_ID, "task:wf-1") ?? "";
    expect(itemId).not.toBe("");

    advance(100);
    expect(
      run({ kind: "item.progress", key: TASK_KEY, snapshot: taskShape() }),
    ).toEqual([]);

    advance(500);
    expect(
      run({
        kind: "item.progress",
        key: TASK_KEY,
        snapshot: taskShape({ summary: "still going" }),
      }),
    ).toEqual([
      expect.objectContaining({
        type: "item/backgroundTask/progress",
        scope: threadScope(),
        item: expect.objectContaining({
          id: itemId,
          familyId: "wf-1",
          summary: "still going",
        }),
      }),
    ]);

    run({ kind: "turn.boundary", status: "completed" });
    expect(
      run({
        kind: "item.close",
        key: TASK_KEY,
        status: "completed",
        item: taskShape({ status: "completed", taskStatus: "completed" }),
      }),
    ).toEqual([
      expect.objectContaining({
        type: "item/backgroundTask/completed",
        scope: threadScope(),
        item: expect.objectContaining({
          id: itemId,
          familyId: "wf-1",
          status: "completed",
          taskStatus: "completed",
        }),
      }),
    ]);
  });

  it("flush bypasses the throttle and resets the window", () => {
    const { advance, run } = createClocked();
    run(
      { kind: "turn.open" },
      { kind: "item.open", key: TASK_KEY, item: taskShape() },
    );

    advance(100);
    expect(
      run({
        kind: "item.progress",
        key: TASK_KEY,
        snapshot: taskShape({ taskStatus: "paused" }),
        flush: true,
      }),
    ).toHaveLength(1);

    advance(100);
    expect(
      run({ kind: "item.progress", key: TASK_KEY, snapshot: taskShape() }),
    ).toEqual([]);
  });

  it("flushes the newest suppressed snapshot trailing-edge on later traffic", () => {
    const { advance, run } = createClocked();
    run(
      { kind: "turn.open" },
      { kind: "item.open", key: TASK_KEY, item: taskShape() },
    );
    advance(100);
    expect(
      run({
        kind: "item.progress",
        key: TASK_KEY,
        snapshot: taskShape({ summary: "suppressed" }),
      }),
    ).toEqual([]);

    advance(600);
    const events = run({ kind: "turn.boundary", status: "completed" });
    expect(events[0]).toMatchObject({
      type: "item/backgroundTask/progress",
      item: expect.objectContaining({ summary: "suppressed" }),
    });
    expect(events[1]).toMatchObject({ type: "turn/completed" });
  });

  it("session.reset drops suppressed progress instead of flushing it", () => {
    const { advance, run } = createClocked();
    run(
      { kind: "turn.open" },
      { kind: "item.open", key: TASK_KEY, item: taskShape() },
    );
    advance(100);
    expect(
      run({
        kind: "item.progress",
        key: TASK_KEY,
        snapshot: taskShape({ summary: "suppressed" }),
      }),
    ).toEqual([]);

    advance(600);
    expect(run({ kind: "session.reset" })).toEqual([]);
    expect(types(run({ kind: "turn.open" }))).toEqual(["turn/started"]);
  });

  it("a close supersedes suppressed progress", () => {
    const { advance, run } = createClocked();
    run(
      { kind: "turn.open" },
      { kind: "item.open", key: TASK_KEY, item: taskShape() },
    );
    advance(100);
    run({
      kind: "item.progress",
      key: TASK_KEY,
      snapshot: taskShape({ summary: "suppressed" }),
    });
    advance(600);

    expect(
      types(
        run({
          kind: "item.close",
          key: TASK_KEY,
          status: "completed",
          item: taskShape({ status: "completed", taskStatus: "completed" }),
        }),
      ),
    ).toEqual([
      "item/backgroundTask/progress",
      "item/backgroundTask/completed",
    ]);
  });

  it("drops turn-scoped pending progress with its turn, keeps thread pending", () => {
    const { advance, run } = createClocked();
    run(
      { kind: "turn.open" },
      {
        kind: "item.open",
        key: { providerItemId: "tool-1" },
        item: { type: "tool", tool: "read" },
      },
    );
    advance(100);
    expect(
      run({
        kind: "item.progress",
        key: { providerItemId: "tool-1" },
        message: "halfway",
      }),
    ).toEqual([]);
    run({ kind: "turn.boundary", status: "completed" });

    advance(600);
    expect(types(run({ kind: "turn.open" }))).toEqual(["turn/started"]);
  });

  it("message progress seeds its window at open and throttles per item", () => {
    const { advance, run } = createClocked();
    run(
      { kind: "turn.open" },
      {
        kind: "item.open",
        key: { providerItemId: "tool-1" },
        item: { type: "tool", tool: "read" },
      },
    );
    advance(100);
    expect(
      run({
        kind: "item.progress",
        key: { providerItemId: "tool-1" },
        message: "early",
      }),
    ).toEqual([]);
    advance(500);

    expect(
      run({
        kind: "item.progress",
        key: { providerItemId: "tool-1" },
        message: "later",
      }),
    ).toEqual([
      expect.objectContaining({
        type: "item/toolCall/progress",
        message: "later",
      }),
    ]);
  });

  it("keeps background-task ids across LRU pressure (open items pin the thread)", () => {
    const { assembler, run } = createClocked();
    run(
      { kind: "turn.open" },
      { kind: "item.open", key: TASK_KEY, item: taskShape() },
      { kind: "turn.boundary", status: "completed" },
    );
    const itemId = assembler.getAppItemId(THREAD_ID, "task:wf-1") ?? "";

    for (let index = 0; index < 300; index += 1) {
      assembler.assemble({
        threadId: `filler-${index}`,
        deltas: [
          { kind: "turn.open" },
          { kind: "turn.boundary", status: "completed" },
        ],
      });
    }

    expect(assembler.getAppItemId(THREAD_ID, "task:wf-1")).toBe(itemId);
  });

  it("keeps queued accepted input across LRU pressure (pending input pins the thread)", () => {
    const { assembler, run } = createClocked();
    run({ kind: "input.accepted", clientRequestId: CREQ });

    for (let index = 0; index < 300; index += 1) {
      assembler.assemble({
        threadId: `filler-${index}`,
        deltas: [
          { kind: "turn.open" },
          { kind: "turn.boundary", status: "completed" },
        ],
      });
    }

    expect(types(run({ kind: "turn.open" }))).toEqual([
      "turn/started",
      "turn/input/accepted",
    ]);
  });

  it("scopes provider.modelFallback to the current-or-last turn, thread when idle", () => {
    const assembler = createAssembler();

    const fallback = {
      kind: "provider.modelFallback",
      originalModel: "claude-fable-5",
      fallbackModel: "claude-opus-4-8",
      reason: "provider",
      message: "Switched from claude-fable-5 to claude-opus-4-8.",
    } as const;

    expect(assemble(assembler, fallback)[0]).toMatchObject({
      type: "provider/modelFallback",
      scope: threadScope(),
      reason: "provider",
    });

    assemble(assembler, { kind: "turn.open" });
    const turnId = assembler.getOpenTurnId(THREAD_ID) ?? "";
    expect(assemble(assembler, fallback)[0]).toMatchObject({
      scope: turnScope(turnId),
    });

    assemble(assembler, { kind: "turn.boundary", status: "completed" });
    expect(assemble(assembler, fallback)[0]).toMatchObject({
      scope: turnScope(turnId),
    });
  });

  it("carries close resultText onto webSearch/webFetch terminal items", () => {
    const { run } = openTurn();
    run(
      {
        kind: "item.open",
        key: { providerItemId: "web-1" },
        item: { type: "webSearch", queries: ["react suspense"] },
      },
      {
        kind: "item.open",
        key: { providerItemId: "fetch-1" },
        item: {
          type: "webFetch",
          url: "https://example.com",
          prompt: "page title",
          pattern: null,
        },
      },
    );

    const events = run(
      {
        kind: "item.close",
        key: { providerItemId: "web-1" },
        status: "completed",
        resultText: "Found the Suspense docs",
        item: { type: "webSearch", queries: ["react suspense"] },
      },
      {
        kind: "item.close",
        key: { providerItemId: "fetch-1" },
        status: "completed",
        resultText: "Example Domain",
        item: {
          type: "webFetch",
          url: "https://example.com",
          prompt: "page title",
          pattern: null,
        },
      },
    );

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "webSearch",
          resultText: "Found the Suspense docs",
        }),
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "webFetch",
          prompt: "page title",
          resultText: "Example Domain",
        }),
      }),
    );
  });
});

describe("bridge delta assembly helper", () => {
  it("throws on an invalid thread/delta notification instead of returning []", () => {
    const collector = createBridgeDeltaEventCollector("pi");
    expect(() =>
      collector.assembleMessage({
        method: "thread/delta",
        params: { threadId: THREAD_ID, deltas: [{ kind: "nope" }] },
      }),
    ).toThrowError(/Invalid thread\/delta notification/);
    expect(
      collector.assembleMessage({ method: "thread/identity", params: {} }),
    ).toEqual([]);
  });
});

describe("delta assembler text-delta batching", () => {
  const assistantDelta = (text: string, parentRef?: string) =>
    textDelta(
      {
        channel: "assistant",
        ...(parentRef === undefined ? {} : { parentRef }),
      },
      "agentMessage",
      text,
    );

  const reasoningDelta = (text: string) =>
    textDelta({ channel: "reasoning" }, "reasoningText", text);

  const batching = (textDeltaFlushMs = 100) =>
    createClocked({ providerId: "pi", textDeltaFlushMs });

  it("emits the first delta of a fresh stream immediately, then coalesces", () => {
    const { advance, run } = batching();
    run({ kind: "turn.open" });

    const first = run(assistantDelta("Hel"));
    expect(types(first)).toEqual(["item/started", "item/agentMessage/delta"]);
    expect(first[1]).toMatchObject({ delta: "Hel" });

    advance(20);
    expect(run(assistantDelta("lo "))).toEqual([]);
    advance(20);
    expect(run(assistantDelta("wor"))).toEqual([]);

    advance(100);
    expect(run(assistantDelta("ld"))).toEqual([
      expect.objectContaining({
        type: "item/agentMessage/delta",
        delta: "lo wor",
      }),
    ]);
    advance(200);
    expect(
      run({ kind: "turn.boundary", status: "completed" }).map((e) =>
        "delta" in e ? e.delta : e.type,
      ),
    ).toEqual(["ld", "turn/completed"]);
  });

  it("a delta arriving after the window with no buffer emits alone at once", () => {
    const { advance, run } = batching();
    run({ kind: "turn.open" }, assistantDelta("a"));
    advance(150);
    expect(run(assistantDelta("b"))).toEqual([
      expect.objectContaining({ type: "item/agentMessage/delta", delta: "b" }),
    ]);
  });

  it("flushes an elapsed buffer trailing-edge on the thread's next traffic", () => {
    const { advance, run } = batching();
    run({ kind: "turn.open" }, assistantDelta("a"));
    advance(20);
    expect(run(assistantDelta("b"))).toEqual([]);

    advance(200);

    const events = run({
      kind: "contextWindow",
      used: 10,
      size: 100,
      estimated: true,
      attach: "open",
    });

    expect(types(events)).toEqual([
      "item/agentMessage/delta",
      "thread/contextWindowUsage/updated",
    ]);
    expect(events[0]).toMatchObject({ delta: "b" });
  });

  it("never reorders text across a non-batchable event (ordering barrier)", () => {
    const { advance, run } = batching();
    run({ kind: "turn.open" }, assistantDelta("first"));
    advance(10);

    const events = run(assistantDelta(" second"), bashOpen("cmd-1"));
    expect(types(events)).toEqual(["item/agentMessage/delta", "item/started"]);
    expect(events[0]).toMatchObject({ delta: " second" });
  });

  it("item.textClose flushes the buffer and completes with the full text", () => {
    const { advance, run } = batching();
    run({ kind: "turn.open" }, assistantDelta("Hello"));
    advance(10);
    expect(run(assistantDelta(" world"))).toEqual([]);

    const events = run({
      kind: "item.textClose",
      key: { channel: "assistant" },
      channel: "agentMessage",
    });

    expect(types(events)).toEqual([
      "item/agentMessage/delta",
      "item/completed",
    ]);
    expect(events[0]).toMatchObject({ delta: " world" });
    expect(events[1]).toMatchObject({
      item: expect.objectContaining({ text: "Hello world" }),
    });
  });

  it("window 0 disables batching entirely (one event per delta)", () => {
    const { advance, run } = batching(0);
    run({ kind: "turn.open" }, assistantDelta("a"));
    advance(1);

    const events = run(assistantDelta("b"), assistantDelta("c"));
    expect(types(events)).toEqual([
      "item/agentMessage/delta",
      "item/agentMessage/delta",
    ]);
    expect(events.map((e) => ("delta" in e ? e.delta : ""))).toEqual([
      "b",
      "c",
    ]);
  });

  it("keeps concurrent streams independent (no cross-stream merging)", () => {
    const { advance, run } = batching();
    run(
      { kind: "turn.open" },
      assistantDelta("A1", "tool-a"),
      assistantDelta("B1", "tool-b"),
    );
    advance(10);
    expect(run(assistantDelta("A2", "tool-a"))).toEqual([]);
    expect(run(assistantDelta("B2", "tool-b"))).toEqual([]);

    advance(200);

    const deltas = run({ kind: "turn.boundary", status: "completed" }).filter(
      (e) => e.type === "item/agentMessage/delta",
    );

    expect(deltas.map((e) => e.delta)).toEqual(["A2", "B2"]);
    expect(new Set(deltas.map((e) => e.itemId)).size).toBe(2);
  });

  it("keeps assistant and reasoning channels independent", () => {
    const { advance, run } = batching();
    run(
      { kind: "turn.open" },
      assistantDelta("think? no."),
      reasoningDelta("hm"),
    );
    advance(10);
    expect(run(assistantDelta(" more text"))).toEqual([]);
    expect(run(reasoningDelta("mm"))).toEqual([]);

    advance(200);
    expect(types(run({ kind: "turn.boundary", status: "completed" }))).toEqual([
      "item/agentMessage/delta",
      "item/reasoning/textDelta",
      "turn/completed",
    ]);
  });

  it("coalesces command output deltas and flushes before the close", () => {
    const { advance, run } = batching();
    run({ kind: "turn.open" }, bashOpen("cmd-1"));

    expect(
      run({
        kind: "item.outputDelta",
        key: { providerItemId: "cmd-1" },
        channel: "command",
        text: "line 1\n",
      }),
    ).toEqual([
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "line 1\n",
      }),
    ]);
    advance(10);
    expect(
      run({
        kind: "item.outputDelta",
        key: { providerItemId: "cmd-1" },
        channel: "command",
        text: "line 2\n",
      }),
    ).toEqual([]);

    const events = run({
      kind: "item.close",
      key: { providerItemId: "cmd-1" },
      status: "completed",
      exitCode: 0,
      aggregatedOutput: "line 1\nline 2\n",
      item: { type: "command", command: "npm test", cwd: "/repo" },
    });

    expect(types(events)).toEqual([
      "item/commandExecution/outputDelta",
      "item/completed",
    ]);
    expect(events[0]).toMatchObject({ delta: "line 2\n" });
    expect(events[1]).toMatchObject({
      item: expect.objectContaining({ aggregatedOutput: "line 1\nline 2\n" }),
    });
  });

  it("coalesces snapshot-diffed output and never absorbs a reset", () => {
    const { advance, run } = batching();
    run({ kind: "turn.open" }, bashOpen("cmd-1"));

    const snapshot = (text: string): ThreadDelta => ({
      kind: "command.outputSnapshot",
      key: { providerItemId: "cmd-1" },
      text,
    });

    expect(run(snapshot("a"))).toEqual([
      expect.objectContaining({ delta: "a" }),
    ]);
    advance(10);
    expect(run(snapshot("ab"))).toEqual([]);
    advance(10);
    expect(run(snapshot("abc"))).toEqual([]);

    advance(10);
    expect(run(snapshot("x"))).toEqual([
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "bc",
      }),
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        delta: "x",
        reset: true,
      }),
    ]);
  });

  it("session.reset flushes buffered text instead of dropping it", () => {
    const { advance, run } = batching();
    run({ kind: "turn.open" }, assistantDelta("kept"));
    advance(10);
    expect(run(assistantDelta(" tail"))).toEqual([]);
    expect(run({ kind: "session.reset" })).toEqual([
      expect.objectContaining({
        type: "item/agentMessage/delta",
        delta: " tail",
      }),
    ]);
  });

  it("session.ended flushes buffered text before settlement", () => {
    const { advance, run } = batching();
    run({ kind: "turn.open" }, assistantDelta("partial"));
    advance(10);
    expect(run(assistantDelta(" answer"))).toEqual([]);

    const events = run({ kind: "session.ended" });
    expect(types(events)).toEqual([
      "item/agentMessage/delta",
      "item/completed",
      "turn/completed",
    ]);
    expect(events[0]).toMatchObject({ delta: " answer" });
    expect(events[1]).toMatchObject({
      item: { type: "agentMessage", text: "partial answer" },
    });
  });
});
