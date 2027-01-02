import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { RuntimePermissionPolicy } from "@omnyo/plugin-sdk/provider-bridge";
import {
  experimental_createDeltaTranslationTestHarness as createDeltaTranslationTestHarness,
  type ThreadEvent,
} from "@omnyo/plugin-sdk/provider-bridge/testing";
import type { ServerNotification as CodexServerNotification } from "./generated/codex-app-server/schema/ServerNotification.js";
import type { Turn } from "./generated/codex-app-server/schema/v2/Turn.js";
import { createCodexEventTranslator } from "./translator.js";
import { turnScope } from "./event-scope.test-support.js";

const THREAD_ID = "t-codex-translator";

const codexEvent = <M extends CodexServerNotification["method"]>(
  method: M,
  params: Extract<CodexServerNotification, { method: M }>["params"],
) => ({ jsonrpc: "2.0" as const, method, params });

const codexTurn = (
  id: string,
  status: Turn["status"],
  error: Turn["error"] = null,
): Turn => ({
  id,
  items: [],
  itemsView: "full",
  status,
  error,
  startedAt: 0,
  completedAt: null,
  durationMs: null,
});

const turnStarted = (id: string, threadId = "root-provider-thread") =>
  codexEvent("turn/started", { threadId, turn: codexTurn(id, "inProgress") });

const turnCompleted = (
  id: string,
  threadId = "root-provider-thread",
  status: Turn["status"] = "completed",
) => codexEvent("turn/completed", { threadId, turn: codexTurn(id, status) });

function createTranslator() {
  return createCodexEventTranslator({ additionalWorkspaceWriteRoots: [] });
}

function createHarness(translator = createTranslator()) {
  const base = createDeltaTranslationTestHarness<
    Parameters<typeof translator.translateEvent>[0]
  >({
    providerId: "codex",
    threadId: THREAD_ID,
    translate: (event) => translator.translateEvent(event),
  });

  const assembler = base.createAssembler();

  return {
    assembler,
    translator,
    translate: (
      event: Parameters<typeof translator.translateEvent>[0],
    ): ThreadEvent[] =>
      assembler.assemble({
        threadId: THREAD_ID,
        deltas: translator.translateEvent(event),
      }),
    turnId: (codexTurnId: string) =>
      assembler.getAppTurnId(THREAD_ID, codexTurnId) ?? "",
    itemId: (codexItemId: string) =>
      assembler.getAppItemId(THREAD_ID, codexItemId) ?? "",
  };
}

const WORKSPACE_ASK_OPTIONS = {
  permissionMode: "accept-edits",
  permissionScope: "workspace",
  approvalReviewer: "user",
  permissionEscalation: "ask",
} satisfies RuntimePermissionPolicy;

interface LinkedWorktreeFixture {
  cleanup(): void;
  expectedWritableRoots: string[];
  gitDir: string;
  rootPath: string;
  workspacePath: string;
}

function createLinkedWorktreeFixture(): LinkedWorktreeFixture {
  const rootPath = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "omnyo-codex-worktree-")),
  );

  const workspacePath = path.join(rootPath, "worktree");
  const commonDir = path.join(rootPath, "repo.git");
  const gitDir = path.join(commonDir, "worktrees", "bb1");
  const headRef = "refs/heads/omnyo/probe";
  const headRefParent = path.join(commonDir, "refs", "heads", "omnyo");
  const headLogParent = path.join(commonDir, "logs", "refs", "heads", "omnyo");

  mkdirSync(workspacePath, { recursive: true });
  mkdirSync(gitDir, { recursive: true });
  mkdirSync(path.join(commonDir, "objects"), { recursive: true });
  mkdirSync(headRefParent, { recursive: true });
  mkdirSync(headLogParent, { recursive: true });
  writeFileSync(path.join(workspacePath, ".git"), `gitdir: ${gitDir}\n`);
  writeFileSync(
    path.join(gitDir, "gitdir"),
    `${path.join(workspacePath, ".git")}\n`,
  );
  writeFileSync(path.join(gitDir, "commondir"), "../..\n");
  writeFileSync(path.join(gitDir, "HEAD"), `ref: ${headRef}\n`);

  return {
    cleanup: () => rmSync(rootPath, { recursive: true, force: true }),
    expectedWritableRoots: [
      gitDir,
      path.join(commonDir, "objects"),
      headRefParent,
      headLogParent,
    ],
    gitDir,
    rootPath,
    workspacePath,
  };
}

const unlinkWorkspaceGitDir = (fixture: LinkedWorktreeFixture) =>
  writeFileSync(path.join(fixture.workspacePath, ".git"), "gitdir: /\n");

const dedupeRoots = (roots: readonly string[]) => [...new Set(roots)];

const SANDBOX_CONTROL = {
  kind: "sandbox",
  workspaceNetworkAccess: true,
} as const;

it("routes and translates a single snapshot of each Codex notification", () => {
  const translator = createTranslator();
  let reads = 0;

  const event = {
    jsonrpc: "2.0",
    method: "item/agentMessage/delta",
    params: {
      threadId: "thread",
      turnId: "turn",
      itemId: "item",
      get delta() {
        return ++reads === 1 ? "first" : "second";
      },
    },
  };

  expect(translator.translateEvent(event)).toEqual([
    {
      kind: "item.textDelta",
      key: { providerItemId: "item" },
      channel: "agentMessage",
      text: "first",
      providerTurnId: "turn",
    },
  ]);
  expect(reads).toBe(1);
  expect(translator.translateEvent({ ...event, params: [] })).toEqual([]);
});

describe("codex workspace-write git-root staging", () => {
  it("preserves the selected Codex permission profile without overriding its filesystem", () => {
    const fixture = createLinkedWorktreeFixture();
    const translator = createTranslator();

    try {
      const prepared = translator.prepareWorkspaceWriteGitRoots({
        supportsAgentsEnabled: true,
        sandboxControl: {
          kind: "profile",
          workspaceProfile: "sandboxed",
          workspaceAllowed: true,
          fullAccessAllowed: false,
        },
        command: {
          threadId: "omnyo-thread-1",
          cwd: fixture.workspacePath,
          options: WORKSPACE_ASK_OPTIONS,
        },
      });

      expect(prepared.permissionSettings).toMatchObject({
        permissions: "sandboxed",
      });
      expect(prepared.permissionSettings).not.toHaveProperty("sandbox");
      expect(prepared.config).not.toHaveProperty(
        "permissions.sandboxed.filesystem",
      );
      expect(prepared.config).not.toHaveProperty(
        "sandbox_workspace_write.writable_roots",
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("hands staged roots to the thread only once the construction is accepted", () => {
    const fixture = createLinkedWorktreeFixture();
    const translator = createTranslator();

    try {
      const prepared = translator.prepareWorkspaceWriteGitRoots({
        supportsAgentsEnabled: true,
        sandboxControl: SANDBOX_CONTROL,
        command: {
          threadId: "omnyo-thread-1",
          cwd: fixture.workspacePath,
          options: WORKSPACE_ASK_OPTIONS,
        },
      });

      expect(prepared.config).toMatchObject({
        "sandbox_workspace_write.writable_roots": fixture.expectedWritableRoots,
      });
      expect(translator.getThreadGitWritableRoots("omnyo-thread-1")).toEqual(
        [],
      );
      translator.activateThreadGitWritableRoots({
        providerThreadId: "codex-thread-1",
        threadId: "omnyo-thread-1",
      });
      unlinkWorkspaceGitDir(fixture);
      expect(translator.getThreadGitWritableRoots("omnyo-thread-1")).toEqual(
        fixture.expectedWritableRoots,
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("merges the host's additional workspace roots into the construction config", () => {
    const fixture = createLinkedWorktreeFixture();

    const additionalWorkspaceWriteRoots = [
      path.join(fixture.rootPath, "host-extra-root"),
      fixture.gitDir,
    ];

    const translator = createCodexEventTranslator({
      additionalWorkspaceWriteRoots,
    });

    try {
      const prepared = translator.prepareWorkspaceWriteGitRoots({
        supportsAgentsEnabled: true,
        sandboxControl: SANDBOX_CONTROL,
        command: {
          threadId: "omnyo-thread-1",
          cwd: fixture.workspacePath,
          options: WORKSPACE_ASK_OPTIONS,
        },
      });

      expect(prepared.config).toMatchObject({
        "sandbox_workspace_write.writable_roots": dedupeRoots([
          ...additionalWorkspaceWriteRoots,
          ...fixture.expectedWritableRoots,
        ]),
      });
      translator.activateThreadGitWritableRoots({
        providerThreadId: "codex-thread-1",
        threadId: "omnyo-thread-1",
      });
      expect(translator.getThreadGitWritableRoots("omnyo-thread-1")).toEqual(
        fixture.expectedWritableRoots,
      );
    } finally {
      fixture.cleanup();
    }
  });

  it("binds each construction's roots to its own accepted provider thread id", () => {
    const firstFixture = createLinkedWorktreeFixture();
    const secondFixture = createLinkedWorktreeFixture();
    const translator = createTranslator();

    try {
      for (const [threadId, fixture] of [
        ["omnyo-thread-1", firstFixture],
        ["omnyo-thread-2", secondFixture],
      ] as const) {
        translator.prepareWorkspaceWriteGitRoots({
          supportsAgentsEnabled: true,
          sandboxControl: SANDBOX_CONTROL,
          command: {
            threadId,
            cwd: fixture.workspacePath,
            options: WORKSPACE_ASK_OPTIONS,
          },
        });
      }

      translator.activateThreadGitWritableRoots({
        providerThreadId: "codex-thread-2",
        threadId: "omnyo-thread-2",
      });
      translator.activateThreadGitWritableRoots({
        providerThreadId: "codex-thread-1",
        threadId: "omnyo-thread-1",
      });
      translator.translateEvent(
        codexEvent("thread/closed", { threadId: "codex-thread-1" }),
      );
      expect(translator.getThreadGitWritableRoots("omnyo-thread-1")).toEqual(
        [],
      );
      expect(translator.getThreadGitWritableRoots("omnyo-thread-2")).toEqual(
        secondFixture.expectedWritableRoots,
      );
    } finally {
      firstFixture.cleanup();
      secondFixture.cleanup();
    }
  });
});

const rawShellCall = (args: {
  callId: string;
  providerThreadId: string;
  toolName?: string;
  turnId: string;
}) =>
  codexEvent("rawResponseItem/completed", {
    threadId: args.providerThreadId,
    turnId: args.turnId,
    item: {
      type: "function_call",
      name: args.toolName ?? "exec_command",
      arguments: '{"cmd":"echo hi"}',
      call_id: args.callId,
    },
  });

const rawShellOutput = (args: {
  callId: string;
  output: string;
  providerThreadId: string;
  turnId: string;
}) =>
  codexEvent("rawResponseItem/completed", {
    threadId: args.providerThreadId,
    turnId: args.turnId,
    item: {
      type: "function_call_output",
      call_id: args.callId,
      output: args.output,
    },
  });

const completedCommand = (args: {
  aggregatedOutput: string;
  callId: string;
  providerThreadId: string;
  turnId: string;
}) =>
  codexEvent("item/completed", {
    threadId: args.providerThreadId,
    turnId: args.turnId,
    completedAtMs: 0,
    item: {
      type: "commandExecution",
      id: args.callId,
      command: "echo hi",
      cwd: "/tmp",
      processId: null,
      pluginId: null,
      scriptPath: null,
      source: "agent",
      status: "completed",
      commandActions: [],
      aggregatedOutput: args.aggregatedOutput,
      exitCode: 0,
      durationMs: 150,
    },
  });

function publishedCommandOutput(args: {
  providerAggregatedOutput: string;
  rawOutput: string;
  toolName?: string;
}): string | undefined {
  const h = createHarness();

  const call = {
    callId: "cmd-1",
    providerThreadId: "t1",
    turnId: "turn-1",
    toolName: args.toolName,
  };

  h.translate(rawShellCall(call));
  h.translate(rawShellOutput({ ...call, output: args.rawOutput }));

  const completed = h
    .translate(
      completedCommand({
        ...call,
        aggregatedOutput: args.providerAggregatedOutput,
      }),
    )
    .find(
      (e) =>
        e.type === "item/completed" &&
        e.item.type === "commandExecution" &&
        e.item.id === h.itemId("cmd-1"),
    );

  if (
    completed?.type !== "item/completed" ||
    completed.item.type !== "commandExecution"
  ) {
    throw new Error("Expected a completed commandExecution item");
  }

  return completed.item.aggregatedOutput;
}

const METADATA_WRAPPER_LINES = [
  "Chunk ID: abc123",
  "Wall time: 3.6 seconds",
  "Process exited with code 0",
  "Original token count: 8",
];

describe("codex raw shell command-output recovery", () => {
  it("repairs a completed command from a raw result that arrived first", () => {
    expect(
      publishedCommandOutput({
        providerAggregatedOutput: "OUT-2\nOUT-3\n",
        rawOutput: [
          ...METADATA_WRAPPER_LINES,
          "Output:",
          "OUT-1",
          "OUT-2",
          "OUT-3",
          "",
        ].join("\n"),
      }),
    ).toBe("OUT-1\nOUT-2\nOUT-3\n");
  });

  it("preserves a literal Output: line inside the recovered body", () => {
    expect(
      publishedCommandOutput({
        providerAggregatedOutput: "Output:\nsuffix\n",
        rawOutput: [
          ...METADATA_WRAPPER_LINES,
          "Output:",
          "prefix",
          "Output:",
          "suffix",
          "",
        ].join("\n"),
      }),
    ).toBe("prefix\nOutput:\nsuffix\n");
  });

  it("preserves a body whose first line looks like wrapper metadata", () => {
    expect(
      publishedCommandOutput({
        providerAggregatedOutput: "actual stdout\n",
        rawOutput: ["Chunk ID: abc", "actual stdout", ""].join("\n"),
      }),
    ).toBe("Chunk ID: abc\nactual stdout\n");
  });

  it("ignores a metadata wrapper with no Output marker", () => {
    expect(
      publishedCommandOutput({
        providerAggregatedOutput: "provider output\n",
        rawOutput: METADATA_WRAPPER_LINES.join("\n"),
      }),
    ).toBe("provider output\n");
  });

  it.each(["Bash", "bash"])(
    "repairs raw shell output for the %s alias",
    (toolName) => {
      expect(
        publishedCommandOutput({
          providerAggregatedOutput: "",
          rawOutput: "Output:\nOUT-1\n",
          toolName,
        }),
      ).toBe("OUT-1\n");
    },
  );

  it("repairs concurrent command executions independently", () => {
    const h = createHarness();

    const commands = [
      { callId: "cmd-a", output: "A-1\nA-2\nA-3\n", truncated: "A-2\nA-3\n" },
      { callId: "cmd-b", output: "B-1\nB-2\nB-3\n", truncated: "B-2\nB-3\n" },
    ];

    for (const c of commands) {
      h.translate(
        rawShellCall({
          callId: c.callId,
          providerThreadId: "t1",
          turnId: "turn-1",
        }),
      );
    }

    for (const c of commands) {
      h.translate(
        rawShellOutput({
          callId: c.callId,
          output: `Output:\n${c.output}`,
          providerThreadId: "t1",
          turnId: "turn-1",
        }),
      );
    }

    for (const c of commands) {
      expect(
        h.translate(
          completedCommand({
            aggregatedOutput: c.truncated,
            callId: c.callId,
            providerThreadId: "t1",
            turnId: "turn-1",
          }),
        ),
      ).toContainEqual(
        expect.objectContaining({
          type: "item/completed",
          scope: turnScope(h.turnId("turn-1")),
          item: expect.objectContaining({
            type: "commandExecution",
            id: h.itemId(c.callId),
            aggregatedOutput: c.output,
          }),
        }),
      );
    }
  });

  it("keeps a thread's captured output when a different thread completes a turn", () => {
    const h = createHarness();

    for (const suffix of ["a", "b"]) {
      h.translate(
        rawShellCall({
          callId: `cmd-${suffix}`,
          providerThreadId: `thread-${suffix}`,
          turnId: `turn-${suffix}`,
        }),
      );
      h.translate(
        rawShellOutput({
          callId: `cmd-${suffix}`,
          output: `Output:\n${suffix.toUpperCase()}-1\n${suffix.toUpperCase()}-2\n`,
          providerThreadId: `thread-${suffix}`,
          turnId: `turn-${suffix}`,
        }),
      );
    }

    h.translate(turnCompleted("turn-a", "thread-a"));
    expect(
      h.translate(
        completedCommand({
          aggregatedOutput: "B-2\n",
          callId: "cmd-b",
          providerThreadId: "thread-b",
          turnId: "turn-b",
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(h.turnId("turn-b")),
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("cmd-b"),
          aggregatedOutput: "B-1\nB-2\n",
        }),
      }),
    );
  });

  it("drops recovered output state when the thread closes", () => {
    const h = createHarness();
    h.translate(
      rawShellCall({
        callId: "cmd-a",
        providerThreadId: "thread-a",
        turnId: "turn-a",
      }),
    );
    h.translate(codexEvent("thread/closed", { threadId: "thread-a" }));
    h.translate(
      rawShellOutput({
        callId: "cmd-a",
        output: "Output:\nSTALE\n",
        providerThreadId: "thread-a",
        turnId: "turn-a",
      }),
    );
    expect(
      h.translate(
        completedCommand({
          aggregatedOutput: "provider output\n",
          callId: "cmd-a",
          providerThreadId: "thread-a",
          turnId: "turn-a",
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(h.turnId("turn-a")),
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("cmd-a"),
          aggregatedOutput: "provider output\n",
        }),
      }),
    );
  });
});

describe("codex command output capture across reordering", () => {
  const shellCall = {
    callId: "cmd-1",
    providerThreadId: "t1",
    turnId: "turn-1",
  };

  it("defers a completed command until the later raw shell result arrives", () => {
    const h = createHarness();
    h.translate(rawShellCall(shellCall));
    expect(
      h.translate(
        completedCommand({ ...shellCall, aggregatedOutput: "OUT-2\nOUT-3\n" }),
      ),
    ).toEqual([]);
    expect(
      h.translate(
        rawShellOutput({
          ...shellCall,
          output: "Output:\nOUT-1\nOUT-2\nOUT-3\n",
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(h.turnId("turn-1")),
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("cmd-1"),
          aggregatedOutput: "OUT-1\nOUT-2\nOUT-3\n",
        }),
      }),
    );
  });

  it("releases a deferred command before turn completion when no raw result arrives", () => {
    const h = createHarness();
    h.translate(turnStarted(shellCall.turnId, shellCall.providerThreadId));
    h.translate(rawShellCall(shellCall));
    expect(
      h.translate(
        completedCommand({
          ...shellCall,
          aggregatedOutput: "provider output\n",
        }),
      ),
    ).toEqual([]);

    const completedEvents = h.translate(turnCompleted("turn-1", "t1"));
    expect(completedEvents.map((e) => e.type)).toEqual([
      "item/completed",
      "turn/completed",
    ]);
    expect(completedEvents[0]).toMatchObject({
      item: { id: h.itemId("cmd-1"), aggregatedOutput: "provider output\n" },
    });
  });
});

describe("codex subagent activity correlation", () => {
  const rootProviderThreadId = "root-provider-thread";

  const rawCollaborationCall = (args: {
    callId: string;
    name: "followup_task" | "send_message";
    turnId?: string;
  }) =>
    codexEvent("rawResponseItem/completed", {
      threadId: rootProviderThreadId,
      turnId: args.turnId ?? "parent-turn",
      item: {
        type: "function_call",
        name: args.name,
        arguments: '{"target":"/root/lifecycle_child"}',
        call_id: args.callId,
      },
    });

  const subAgentActivity = (args: {
    agentThreadId?: string;
    id: string;
    kind: "started" | "interacted" | "interrupted" | "completed";
    threadId?: string;
    turnId?: string;
  }) => ({
    jsonrpc: "2.0" as const,
    method: "item/completed",
    params: {
      threadId: args.threadId ?? rootProviderThreadId,
      turnId: args.turnId ?? "parent-turn",
      item: {
        type: "subAgentActivity",
        id: args.id,
        kind: args.kind,
        agentThreadId: args.agentThreadId ?? "agent-thread-1",
        agentPath: "/root/lifecycle_child",
      },
    },
  });

  const childThread = "agent-thread-1";

  const childCall = {
    callId: "child-shell",
    turnId: "early",
    providerThreadId: childThread,
  };

  const childOutput = [
    turnStarted("early", childThread),
    rawShellCall(childCall),
    completedCommand({ ...childCall, aggregatedOutput: "partial" }),
    rawShellOutput({ ...childCall, output: "Output:\nrecovered\n" }),
    codexEvent("item/agentMessage/delta", {
      threadId: childThread,
      turnId: "early",
      itemId: "answer",
      delta: "Done.",
    }),
    codexEvent("item/completed", {
      threadId: childThread,
      turnId: "early",
      completedAtMs: 0,
      item: {
        type: "agentMessage",
        id: "answer",
        text: "Done.",
        phase: null,
        memoryCitation: null,
        delivery: null,
        questions: null,
      },
    }),
    turnCompleted("early", childThread),
  ];

  it.each(Array.from({ length: childOutput.length + 1 }, (_, i) => i))(
    "publishes the whole child in order with delegation after %i notifications",
    (split) => {
      const h = createHarness();
      h.translate(turnStarted("parent-turn"));
      h.translator.observeChildThread(childThread);
      const activity = subAgentActivity({ id: "spawn-1", kind: "started" });

      const events = [
        ...childOutput.slice(0, split),
        activity,
        ...childOutput.slice(split),
      ].flatMap(h.translate);

      const parentToolCallId = h.itemId("spawn-1");
      const childScope = turnScope(h.turnId("early"));

      const child = events.filter(
        (event) =>
          "turnId" in event.scope && event.scope.turnId === h.turnId("early"),
      );

      expect(events[0]).toMatchObject({
        type: "item/started",
        item: { type: "delegation", id: parentToolCallId },
      });
      expect(child[0]).toMatchObject({
        type: "turn/started",
        scope: childScope,
        parentToolCallId,
      });
      expect(child.at(-1)).toMatchObject({
        type: "turn/completed",
        status: "completed",
      });
      expect(
        child.filter((event) => event.type === "item/completed"),
      ).toMatchObject([
        {
          item: {
            type: "commandExecution",
            aggregatedOutput: "recovered\n",
            parentToolCallId,
          },
        },
        { item: { type: "agentMessage", text: "Done.", parentToolCallId } },
      ]);
      expect(events.at(-1)).toMatchObject({
        type: "item/completed",
        item: { id: parentToolCallId, status: "completed" },
      });
      expect([activity, ...childOutput].flatMap(h.translate)).toEqual([]);
    },
  );

  it("keeps the final answer when the parent finishes without a delegation notification", () => {
    const h = createHarness();
    h.translate(turnStarted("parent-turn"));
    h.translator.observeChildThread(childThread);
    expect(h.translate(childOutput[0]!)).toEqual([]);
    h.translator.observeChildThread(childThread, rootProviderThreadId);

    const events = [
      ...childOutput.slice(1),
      turnCompleted("parent-turn"),
    ].flatMap(h.translate);

    const start = events.find((event) => event.type === "item/started");
    const parentToolCallId = start?.item.id;
    expect(parentToolCallId).toBeTruthy();
    expect(events[1]).toMatchObject({ type: "turn/started", parentToolCallId });
    expect(events.slice(-4)).toMatchObject([
      {
        type: "item/completed",
        item: { type: "agentMessage", parentToolCallId, text: "Done." },
      },
      { type: "turn/completed", scope: turnScope(h.turnId("early")) },
      {
        type: "item/completed",
        item: { id: parentToolCallId, status: "completed" },
      },
      { type: "turn/completed", scope: turnScope(h.turnId("parent-turn")) },
    ]);
    expect(
      h.translate(subAgentActivity({ id: "late", kind: "started" })),
    ).toEqual([]);
    expect(h.translator.isSubAgentOpen(childThread)).toBe(false);
  });

  it.each(["child", "parent"])(
    "settles a buffered turn once if the %s exits before delegation",
    (exiting) => {
      const h = createHarness();
      h.translate(turnStarted("parent-turn"));
      h.translator.observeChildThread(childThread, rootProviderThreadId);
      expect(childOutput.slice(0, -1).flatMap(h.translate)).toEqual([]);

      const close = codexEvent("thread/closed", {
        threadId: exiting === "child" ? childThread : rootProviderThreadId,
      });

      const events = h.translate(close);
      expect(events.slice(-3)).toMatchObject([
        {
          type: "item/completed",
          item: { type: "agentMessage", text: "Done." },
        },
        {
          type: "turn/completed",
          scope: turnScope(h.turnId("early")),
          status: "failed",
        },
        {
          type: "item/completed",
          item: { type: "delegation", status: "failed" },
        },
      ]);
      expect(
        [close, turnCompleted("early", childThread)].flatMap(h.translate),
      ).toEqual([]);
      expect(h.translator.isSubAgentOpen(childThread)).toBe(false);
    },
  );

  it("binds a reopened child's early items to the new follow-up once", () => {
    const h = createHarness();
    h.translate(turnStarted("parent-turn"));
    h.translate(subAgentActivity({ id: "spawn", kind: "started" }));
    h.translate(turnStarted("first", childThread));
    h.translate(turnCompleted("first", childThread));
    h.translator.observeChildThread(childThread, rootProviderThreadId);
    const activity = subAgentActivity({ id: "followup", kind: "interacted" });

    const events = [
      ...childOutput.slice(1, -1),
      activity,
      turnStarted("early", childThread),
      turnCompleted("early", childThread),
      activity,
      turnCompleted("early", childThread),
    ].flatMap(h.translate);

    const parentToolCallId = h.itemId("followup");
    expect(events[0]).toMatchObject({
      type: "item/started",
      item: { id: parentToolCallId },
    });
    expect(
      events.filter((event) => event.type === "turn/started"),
    ).toMatchObject([{ parentToolCallId }]);
    expect(
      events.filter((event) => event.type === "turn/completed"),
    ).toHaveLength(1);
    expect(
      events.filter((event) => event.type === "item/completed"),
    ).toMatchObject([
      { item: { type: "commandExecution", parentToolCallId } },
      { item: { type: "agentMessage", parentToolCallId, text: "Done." } },
      {
        item: { type: "delegation", id: parentToolCallId, status: "completed" },
      },
    ]);
  });

  it("links a child that already finished before the delegation arrived", () => {
    const h = createHarness();
    h.translate(turnStarted("parent-turn"));
    h.translator.observeChildThread("agent-thread-1");
    expect(h.translate(turnStarted("early", "agent-thread-1"))).toEqual([]);
    expect(h.translate(turnCompleted("early", "agent-thread-1"))).toEqual([]);

    const events = h.translate(
      subAgentActivity({ id: "spawn-1", kind: "started" }),
    );

    expect(events.map((event) => event.type)).toEqual([
      "item/started",
      "turn/started",
      "turn/completed",
      "item/completed",
    ]);
    expect(events[1]).toMatchObject({ parentToolCallId: h.itemId("spawn-1") });
    expect(h.translator.isSubAgentOpen("agent-thread-1")).toBe(false);
  });

  it("consumes completion activity notifications without duplicating the finished agent", () => {
    const h = createHarness();
    h.translate(subAgentActivity({ id: "spawn-1", kind: "started" }));
    h.translate(turnStarted("child-turn-1"));
    expect(h.translate(turnCompleted("child-turn-1"))).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "delegation",
          status: "completed",
        }),
      }),
    );

    const completion = subAgentActivity({
      id: "subagent-completed-1",
      kind: "completed",
    });

    expect(h.translate({ ...completion, method: "item/started" })).toEqual([]);
    expect(h.translate(completion)).toEqual([]);
    expect(h.translate(completion)).toEqual([]);
  });

  it("materializes subagent activity as a nested delegation lifecycle", () => {
    const h = createHarness();
    h.translate(turnStarted("parent-turn"));
    expect(
      h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" })),
    ).toEqual([
      expect.objectContaining({
        type: "item/started",
        scope: turnScope(h.turnId("parent-turn")),
        item: {
          type: "delegation",
          id: h.itemId("subagent-call-1"),
          childRef: "agent-thread-1",
          label: "/root/lifecycle_child",
          status: "pending",
          background: false,
          presentation: {
            label: { pending: "Running agent", completed: "Agent finished" },
            icon: { glyph: "UserRound" },
            title: "/root/lifecycle_child",
          },
        },
      }),
    ]);

    expect(h.translate(turnStarted("child-turn-1"))).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("child-turn-1")),
        parentToolCallId: h.itemId("subagent-call-1"),
      }),
    );
    expect(
      h.translate(
        subAgentActivity({ id: "interaction-1", kind: "interacted" }),
      ),
    ).toEqual([]);
    expect(
      h.translate(
        codexEvent("item/completed", {
          threadId: rootProviderThreadId,
          turnId: "child-turn-1",
          completedAtMs: 0,
          item: {
            type: "agentMessage",
            id: "child-message-1",
            text: "Audit complete.",
            phase: null,
            memoryCitation: null,
            delivery: null,
            questions: null,
          },
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          id: h.itemId("child-message-1"),
          parentToolCallId: h.itemId("subagent-call-1"),
        }),
      }),
    );
    expect(h.translate(turnCompleted("child-turn-1"))).toEqual([
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(h.turnId("child-turn-1")),
      }),
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(h.turnId("parent-turn")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("subagent-call-1"),
          childRef: "agent-thread-1",
          status: "completed",
        }),
      }),
    ]);
  });

  it("opens a new delegation in the follow-up's turn when a completed subagent is interacted with again", () => {
    const h = createHarness();
    h.translate(turnStarted("parent-turn"));
    h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
    expect(h.translate(turnStarted("child-turn-1"))).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("child-turn-1")),
        parentToolCallId: h.itemId("subagent-call-1"),
      }),
    );
    h.translate(turnCompleted("child-turn-1"));
    h.translate(turnCompleted("parent-turn"));
    h.translate(turnStarted("parent-turn-2"));

    expect(
      h.translate(
        subAgentActivity({
          id: "interaction-1",
          kind: "interacted",
          turnId: "parent-turn-2",
        }),
      ),
    ).toEqual([]);
    expect(h.translate(turnStarted("child-turn-2"))).toEqual([
      expect.objectContaining({
        type: "item/started",
        scope: turnScope(h.turnId("parent-turn-2")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("interaction-1"),
          status: "pending",
        }),
      }),
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("child-turn-2")),
        parentToolCallId: h.itemId("interaction-1"),
      }),
    ]);
    expect(h.translate(turnCompleted("child-turn-2"))).toEqual([
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(h.turnId("child-turn-2")),
      }),
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(h.turnId("parent-turn-2")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("interaction-1"),
          status: "completed",
        }),
      }),
    ]);
  });

  it.each(["before", "after"] as const)(
    "keeps a resumed child nested when follow-up activity arrives %s its turn start",
    (activityOrder) => {
      const h = createHarness();
      const childThreadId = "agent-thread-1";
      h.translate(turnStarted("parent-turn"));
      h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
      h.translate(turnStarted("child-turn-1", childThreadId));
      h.translate(turnCompleted("child-turn-1", childThreadId));
      h.translate(
        rawCollaborationCall({ callId: "resume-call", name: "followup_task" }),
      );

      const activity = subAgentActivity({
        id: "resume-call",
        kind: "interacted",
      });

      if (activityOrder === "before") {
        h.translate(activity);
      }

      const started = h.translate(turnStarted("child-turn-2", childThreadId));

      const activityEvents =
        activityOrder === "after" ? h.translate(activity) : [];

      const completed = h.translate(
        turnCompleted("child-turn-2", childThreadId),
      );

      expect(started).toContainEqual(
        expect.objectContaining({
          type: "turn/started",
          scope: turnScope(h.turnId("child-turn-2")),
          parentToolCallId: expect.any(String),
        }),
      );
      expect(completed).toEqual([
        expect.objectContaining({
          type: "turn/completed",
          scope: turnScope(h.turnId("child-turn-2")),
        }),
        expect.objectContaining({
          type: "item/completed",
          item: expect.objectContaining({
            type: "delegation",
            id: h.itemId("resume-call"),
            status: "completed",
          }),
        }),
      ]);
      expect(
        [...started, ...activityEvents, ...completed].filter(
          (e) => e.type === "turn/started" && !e.parentToolCallId,
        ),
      ).toEqual([]);
    },
  );

  it("links an unknown resumed subagent from the raw followup intent after translator restart", () => {
    const h = createHarness();
    expect(
      h.translate(
        rawCollaborationCall({ callId: "message-call", name: "send_message" }),
      ),
    ).toEqual([]);
    expect(
      h.translate(subAgentActivity({ id: "message-call", kind: "interacted" })),
    ).toEqual([]);
    expect(
      h.translate(
        rawCollaborationCall({
          callId: "followup-call",
          name: "followup_task",
        }),
      ),
    ).toEqual([]);
    expect(
      h.translate(
        subAgentActivity({ id: "followup-call", kind: "interacted" }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("parent-turn")),
      }),
      expect.objectContaining({
        type: "item/started",
        scope: turnScope(h.turnId("parent-turn")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("followup-call"),
          childRef: "agent-thread-1",
          status: "pending",
        }),
      }),
    ]);
    expect(h.translate(turnStarted("resumed-child-turn"))).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("resumed-child-turn")),
        parentToolCallId: h.itemId("followup-call"),
      }),
    );
  });

  it("does not reopen a known terminal subagent for send_message", () => {
    const h = createHarness();
    h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
    h.translate(turnStarted("child-turn-1"));
    h.translate(turnCompleted("child-turn-1"));
    h.translate(
      rawCollaborationCall({ callId: "message-call", name: "send_message" }),
    );
    expect(
      h.translate(subAgentActivity({ id: "message-call", kind: "interacted" })),
    ).toEqual([]);
    expect(
      h.translator.prepareTurnStart({
        clientRequestId: "creq_after_message",
        providerThreadId: rootProviderThreadId,
      }),
    ).not.toBeNull();

    const nextRootTurn = h
      .translate(turnStarted("next-root-turn"))
      .find((e) => e.type === "turn/started");

    expect(nextRootTurn).not.toHaveProperty("parentToolCallId");
  });

  it("links a rawless resumed subagent when its child turn starts", () => {
    const h = createHarness();
    h.translate(turnStarted("parent-turn"));
    expect(
      h.translate(
        subAgentActivity({ id: "rawless-followup", kind: "interacted" }),
      ),
    ).toEqual([]);

    const resumedEvents = h.translate(turnStarted("rawless-child-turn"));
    expect(resumedEvents).toEqual([
      expect.objectContaining({
        type: "item/started",
        scope: turnScope(h.turnId("parent-turn")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("rawless-followup"),
          childRef: "agent-thread-1",
        }),
      }),
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("rawless-child-turn")),
        parentToolCallId: h.itemId("rawless-followup"),
      }),
    ]);
    expect(resumedEvents[0]).not.toHaveProperty("parentToolCallId");
    expect(resumedEvents[0]).not.toHaveProperty("item.parentToolCallId");
  });

  it("keeps root input correlation independent from a rawless resumed child thread", () => {
    const h = createHarness();
    h.translate(turnStarted("parent-turn"));
    expect(
      h.translate(
        subAgentActivity({ id: "rawless-followup", kind: "interacted" }),
      ),
    ).toEqual([]);
    expect(
      h.translate(turnStarted("rawless-child-turn", "agent-thread-1")),
    ).toEqual([
      expect.objectContaining({
        type: "item/started",
        scope: turnScope(h.turnId("parent-turn")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("rawless-followup"),
          childRef: "agent-thread-1",
        }),
      }),
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("rawless-child-turn")),
        parentToolCallId: h.itemId("rawless-followup"),
      }),
    ]);

    h.translate(turnCompleted("parent-turn"));
    expect(
      h.translator.prepareTurnStart({
        clientRequestId: "creq_while_child_running",
        providerThreadId: rootProviderThreadId,
      }),
    ).not.toBeNull();

    const rootEvents = h.translate(turnStarted("next-root-turn"));
    expect(rootEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("next-root-turn")),
      }),
    );
    expect(rootEvents).toContainEqual(
      expect.objectContaining({
        type: "turn/input/accepted",
        scope: turnScope(h.turnId("next-root-turn")),
        clientRequestId: "creq_while_child_running",
      }),
    );
    expect(
      rootEvents.find((e) => e.type === "turn/started"),
    ).not.toHaveProperty("parentToolCallId");
    expect(
      h
        .translate(turnCompleted("rawless-child-turn", "agent-thread-1"))
        .map((e) => e.type),
    ).toEqual(["turn/completed", "item/completed"]);
  });

  it("discards a rawless message interaction at its parent boundary", () => {
    const h = createHarness();
    expect(
      h.translate(
        subAgentActivity({ id: "rawless-message", kind: "interacted" }),
      ),
    ).toEqual([]);
    h.translate(turnCompleted("parent-turn"));
    h.translator.prepareTurnStart({
      clientRequestId: "creq_after_rawless_message",
      providerThreadId: rootProviderThreadId,
    });
    expect(
      h
        .translate(turnStarted("next-root-after-message"))
        .find((e) => e.type === "turn/started"),
    ).not.toHaveProperty("parentToolCallId");
  });

  it("does not attach a rawless message to an unrelated multiplexed child", () => {
    const h = createHarness();
    expect(
      h.translate(
        subAgentActivity({
          agentThreadId: "message-target-thread",
          id: "rawless-message",
          kind: "interacted",
        }),
      ),
    ).toEqual([]);

    h.translate(
      subAgentActivity({
        agentThreadId: "unrelated-agent-thread",
        id: "unrelated-subagent-call",
        kind: "started",
      }),
    );

    const unrelatedChild = h
      .translate(turnStarted("unrelated-child-turn"))
      .find((e) => e.type === "turn/started");

    expect(unrelatedChild).toEqual(
      expect.objectContaining({
        type: "turn/started",
        parentToolCallId: h.itemId("unrelated-subagent-call"),
      }),
    );
    expect(unrelatedChild).not.toHaveProperty(
      "parentToolCallId",
      h.itemId("rawless-message"),
    );

    h.translate(turnCompleted("unrelated-child-turn"));
    h.translate(turnCompleted("parent-turn"));
    expect(
      h.translator.prepareTurnStart({
        clientRequestId: "creq_after_unrelated_child",
        providerThreadId: rootProviderThreadId,
      }),
    ).not.toBeNull();
    expect(
      h
        .translate(turnStarted("next-root-after-unrelated-child"))
        .find((e) => e.type === "turn/started"),
    ).not.toHaveProperty("parentToolCallId");
  });

  it("preserves the parent link across queued follow-up resumes", () => {
    const h = createHarness();
    h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
    h.translate(turnStarted("child-turn-1"));
    h.translate(turnCompleted("child-turn-1"));
    expect(
      h.translate(
        subAgentActivity({ id: "interaction-1", kind: "interacted" }),
      ),
    ).toEqual([]);
    expect(
      h.translate(
        subAgentActivity({ id: "interaction-2", kind: "interacted" }),
      ),
    ).toEqual([]);

    const roundIds: string[] = [];

    for (const index of [2, 3]) {
      const started = h.translate(turnStarted(`child-turn-${index}`));

      const roundId =
        started[0]?.type === "item/started" ? started[0].item.id : "";

      expect(started).toEqual([
        expect.objectContaining({
          type: "item/started",
          item: expect.objectContaining({ type: "delegation", id: roundId }),
        }),
        expect.objectContaining({
          type: "turn/started",
          scope: turnScope(h.turnId(`child-turn-${index}`)),
          parentToolCallId: roundId,
        }),
      ]);
      roundIds.push(roundId);
      expect(
        h.translate(turnCompleted(`child-turn-${index}`)).map((e) => e.type),
      ).toEqual(["turn/completed", "item/completed"]);
    }

    expect(roundIds.sort()).toEqual(
      [h.itemId("interaction-1"), h.itemId("interaction-2")].sort(),
    );
  });

  it("does not attach a resumed subagent parent to a later human turn", () => {
    const h = createHarness();
    h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
    h.translate(turnStarted("child-turn-1"));
    h.translate(turnCompleted("child-turn-1"));
    h.translate(subAgentActivity({ id: "interaction-1", kind: "interacted" }));
    expect(
      h.translator.prepareTurnStart({
        clientRequestId: "creq_followup",
        providerThreadId: rootProviderThreadId,
      }),
    ).not.toBeNull();

    const humanTurnStarted = h
      .translate(turnStarted("human-turn"))
      .find((e) => e.type === "turn/started");

    expect(humanTurnStarted).toEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("human-turn")),
      }),
    );
    expect(humanTurnStarted).not.toHaveProperty("parentToolCallId");
    expect(h.translate(turnStarted("child-turn-2"))).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("child-turn-2")),
        parentToolCallId: h.itemId("interaction-1"),
      }),
    );
  });

  it("settles open delegations as failed when the child exits", () => {
    const h = createHarness();
    h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
    h.translate(turnStarted("child-turn-1"));

    const closes = h.translator.clearExitedChildThreadState({
      providerThreadId: rootProviderThreadId,
    });

    expect(
      h.assembler.assemble({ threadId: THREAD_ID, deltas: closes }),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(h.turnId("parent-turn")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("subagent-call-1"),
          status: "failed",
        }),
      }),
    ]);
    expect(
      h.translator.clearExitedChildThreadState({
        providerThreadId: rootProviderThreadId,
      }),
    ).toEqual([]);
  });

  it("settles an open delegation as failed when its subagent thread closes", () => {
    const h = createHarness();
    const childThreadId = "agent-thread-1";
    h.translate(turnStarted("parent-turn"));
    h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
    h.translate(turnStarted("child-turn-1", childThreadId));
    expect(
      h.translate(codexEvent("thread/closed", { threadId: childThreadId })),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(h.turnId("parent-turn")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("subagent-call-1"),
          status: "failed",
        }),
      }),
    ]);
  });

  it("keeps a finished subagent resumable after its thread closes", () => {
    const h = createHarness();
    const childThreadId = "agent-thread-1";
    h.translate(turnStarted("parent-turn"));
    h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
    h.translate(turnStarted("child-turn-1", childThreadId));
    h.translate(turnCompleted("child-turn-1", childThreadId));
    expect(
      h.translate(codexEvent("thread/closed", { threadId: childThreadId })),
    ).toEqual([]);

    h.translate(turnCompleted("parent-turn"));
    h.translate(turnStarted("parent-turn-2"));
    h.translate(
      rawCollaborationCall({
        callId: "resume-call",
        name: "followup_task",
        turnId: "parent-turn-2",
      }),
    );

    const started = h.translate(turnStarted("child-turn-2", childThreadId));

    const activityEvents = h.translate(
      subAgentActivity({
        id: "resume-call",
        kind: "interacted",
        turnId: "parent-turn-2",
      }),
    );

    const completed = h.translate(turnCompleted("child-turn-2", childThreadId));
    expect(started).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("child-turn-2")),
        parentToolCallId: expect.any(String),
      }),
    );
    expect(completed).toEqual([
      expect.objectContaining({
        type: "turn/completed",
        scope: turnScope(h.turnId("child-turn-2")),
      }),
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(h.turnId("parent-turn-2")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("resume-call"),
          status: "completed",
        }),
      }),
    ]);
    expect(
      [...started, ...activityEvents, ...completed].filter(
        (e) => e.type === "turn/started" && !e.parentToolCallId,
      ),
    ).toEqual([]);
  });

  it("ignores a duplicated interacted item", () => {
    const h = createHarness();
    h.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
    h.translate(turnStarted("child-turn-1"));
    h.translate(turnCompleted("child-turn-1"));
    h.translate(subAgentActivity({ id: "interaction-1", kind: "interacted" }));
    h.translate(subAgentActivity({ id: "interaction-1", kind: "interacted" }));
    expect(h.translate(turnStarted("child-turn-2"))).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("child-turn-2")),
        parentToolCallId: h.itemId("interaction-1"),
      }),
    );
    h.translate(turnCompleted("child-turn-2"));
    expect(
      h.translator.prepareTurnStart({
        clientRequestId: "creq_after_duplicate",
        providerThreadId: rootProviderThreadId,
      }),
    ).not.toBeNull();
    expect(
      h
        .translate(turnStarted("human-turn"))
        .find((e) => e.type === "turn/started"),
    ).not.toHaveProperty("parentToolCallId");
  });

  it("does not FIFO-cross-link concurrently resumed subagents", () => {
    const h = createHarness();

    for (const index of [1, 2]) {
      h.translate(
        subAgentActivity({
          agentThreadId: `agent-thread-${index}`,
          id: `subagent-call-${index}`,
          kind: "started",
        }),
      );
      h.translate(turnStarted(`child-turn-${index}`));
      h.translate(turnCompleted(`child-turn-${index}`));
    }

    for (const index of [1, 2]) {
      h.translate(
        subAgentActivity({
          agentThreadId: `agent-thread-${index}`,
          id: `interaction-${index}`,
          kind: "interacted",
        }),
      );
    }

    expect(
      h.translate(turnStarted("resumed-turn-2", "agent-thread-2")),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("resumed-turn-2")),
        parentToolCallId: h.itemId("interaction-2"),
      }),
    );
    expect(h.translate(turnStarted("resumed-turn-1"))).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("resumed-turn-1")),
        parentToolCallId: h.itemId("interaction-1"),
      }),
    );
  });

  it("parents a nested follow-up under its parent's current delegation", () => {
    const h = createHarness();
    h.translate(
      subAgentActivity({
        agentThreadId: "agent-a",
        id: "a-spawn",
        kind: "started",
      }),
    );
    h.translate(turnStarted("a-turn-1", "agent-a"));
    h.translate(
      subAgentActivity({
        agentThreadId: "agent-b",
        id: "b-spawn",
        kind: "started",
        threadId: "agent-a",
        turnId: "a-turn-1",
      }),
    );
    h.translate(turnStarted("b-turn-1", "agent-b"));
    h.translate(turnCompleted("b-turn-1", "agent-b"));
    h.translate(turnCompleted("a-turn-1", "agent-a"));
    h.translate(
      subAgentActivity({
        agentThreadId: "agent-a",
        id: "a-followup",
        kind: "interacted",
        turnId: "parent-turn-2",
      }),
    );
    h.translate(turnStarted("a-turn-2", "agent-a"));
    h.translate(
      subAgentActivity({
        agentThreadId: "agent-b",
        id: "b-followup",
        kind: "interacted",
        threadId: "agent-a",
        turnId: "a-turn-2",
      }),
    );
    expect(h.translate(turnStarted("b-turn-2", "agent-b"))).toEqual([
      expect.objectContaining({
        type: "item/started",
        scope: turnScope(h.turnId("a-turn-2")),
        item: expect.objectContaining({
          type: "delegation",
          id: h.itemId("b-followup"),
          parentToolCallId: h.itemId("a-followup"),
        }),
      }),
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("b-turn-2")),
        parentToolCallId: h.itemId("b-followup"),
      }),
    ]);
  });

  it("links concurrent subagents to child turns in activity order and terminates on interrupt", () => {
    const h = createHarness();

    for (const index of [1, 2]) {
      h.translate(
        subAgentActivity({
          agentThreadId: `agent-thread-${index}`,
          id: `subagent-call-${index}`,
          kind: "started",
        }),
      );
    }

    for (const index of [1, 2]) {
      expect(h.translate(turnStarted(`child-turn-${index}`))).toContainEqual(
        expect.objectContaining({
          type: "turn/started",
          scope: turnScope(h.turnId(`child-turn-${index}`)),
          parentToolCallId: h.itemId(`subagent-call-${index}`),
        }),
      );
    }

    const h2 = createHarness();
    h2.translate(subAgentActivity({ id: "subagent-call-1", kind: "started" }));
    expect(
      h2.translate(
        subAgentActivity({ id: "interrupt-activity-1", kind: "interrupted" }),
      ),
    ).toEqual([
      expect.objectContaining({
        type: "item/completed",
        scope: turnScope(h2.turnId("parent-turn")),
        item: expect.objectContaining({
          id: h2.itemId("subagent-call-1"),
          status: "interrupted",
        }),
      }),
    ]);
    expect(
      h2.translate(
        subAgentActivity({ id: "subagent-call-1", kind: "started" }),
      ),
    ).toHaveLength(0);
  });
});

const STREAM_DISCONNECT_MESSAGE =
  "stream disconnected before completion: error sending request for url (https://chatgpt.com/backend-api/codex/responses)";

const STREAM_DISCONNECTED_ERROR_INFO = {
  category: "stream-disconnected",
  providerCode: "responseStreamDisconnected",
  httpStatusCode: 502,
};

const UNKNOWN_ERROR_INFO = {
  category: "unknown",
  providerCode: "other",
  httpStatusCode: null,
};

const codexReconnectError = (turnId: string) =>
  codexEvent("error", {
    threadId: "t1",
    turnId,
    error: {
      message: "Reconnecting... 5/5",
      codexErrorInfo: { responseStreamDisconnected: { httpStatusCode: 502 } },
      additionalDetails: STREAM_DISCONNECT_MESSAGE,
      misalignment: null,
    },
    willRetry: true,
  });

const codexTerminalOtherError = (turnId: string, message: string) =>
  codexEvent("error", {
    threadId: "t1",
    turnId,
    error: {
      message,
      codexErrorInfo: "other",
      additionalDetails: null,
      misalignment: null,
    },
    willRetry: false,
  });

describe("codex terminal retry-error classification", () => {
  it("carries the retry classification into the degraded terminal error", () => {
    const h = createHarness();
    h.translate(codexReconnectError("turn-1"));
    expect(
      h.translate(codexTerminalOtherError("turn-1", STREAM_DISCONNECT_MESSAGE)),
    ).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        scope: turnScope(h.turnId("turn-1")),
        willRetry: false,
        detail: STREAM_DISCONNECT_MESSAGE,
        errorInfo: STREAM_DISCONNECTED_ERROR_INFO,
      }),
    );
    expect(
      h.translate(codexTerminalOtherError("turn-1", STREAM_DISCONNECT_MESSAGE)),
    ).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        errorInfo: UNKNOWN_ERROR_INFO,
      }),
    );
  });

  it("matches the terminal error to an earlier reconnect with the same text", () => {
    const h = createHarness();
    h.translate(
      codexEvent("error", {
        threadId: "t1",
        turnId: "turn-1",
        error: {
          message: "Reconnecting... 1/5",
          codexErrorInfo: {
            responseStreamDisconnected: { httpStatusCode: null },
          },
          additionalDetails: STREAM_DISCONNECT_MESSAGE,
          misalignment: null,
        },
        willRetry: true,
      }),
    );

    for (const attempt of [2, 3, 4, 5]) {
      h.translate(
        codexEvent("error", {
          threadId: "t1",
          turnId: "turn-1",
          error: {
            message: `Reconnecting... ${attempt}/5`,
            codexErrorInfo: {
              responseStreamDisconnected: { httpStatusCode: 502 },
            },
            additionalDetails:
              "unexpected status 502 Bad Gateway: Bad Gateway, url: https://omnyo.example.test/v1/responses",
            misalignment: null,
          },
          willRetry: true,
        }),
      );
    }

    expect(
      h.translate(codexTerminalOtherError("turn-1", STREAM_DISCONNECT_MESSAGE)),
    ).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        willRetry: false,
        errorInfo: {
          category: "stream-disconnected",
          providerCode: "responseStreamDisconnected",
          httpStatusCode: null,
        },
      }),
    );
  });

  it("does not relabel an unrelated error, scopes to turn, and drops on turn/completed or thread/closed", () => {
    const h = createHarness();
    h.translate(codexReconnectError("turn-1"));
    expect(
      h.translate(codexTerminalOtherError("turn-1", "request failed")),
    ).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        errorInfo: UNKNOWN_ERROR_INFO,
      }),
    );
    expect(
      h.translate(codexTerminalOtherError("turn-2", STREAM_DISCONNECT_MESSAGE)),
    ).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        errorInfo: UNKNOWN_ERROR_INFO,
      }),
    );

    h.translate(turnCompleted("turn-1", "t1"));
    expect(
      h.translate(codexTerminalOtherError("turn-1", STREAM_DISCONNECT_MESSAGE)),
    ).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        errorInfo: UNKNOWN_ERROR_INFO,
      }),
    );

    h.translate(codexReconnectError("turn-1"));
    h.translate(codexEvent("thread/closed", { threadId: "t1" }));
    expect(
      h.translate(codexTerminalOtherError("turn-1", STREAM_DISCONNECT_MESSAGE)),
    ).toContainEqual(
      expect.objectContaining({
        type: "provider/error",
        errorInfo: UNKNOWN_ERROR_INFO,
      }),
    );
  });
});

describe("codex accepted-input correlation", () => {
  it("acks a queued turn on turn/started and suppresses the later echo", () => {
    const h = createHarness();
    expect(
      h.translator.prepareTurnStart({
        clientRequestId: "creq_23456789ag",
        providerThreadId: "provider-thread-1",
      }),
    ).not.toBeNull();
    expect(h.translate(turnStarted("turn-1", "provider-thread-1"))).toEqual([
      {
        type: "turn/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(h.turnId("turn-1")),
      },
      {
        type: "turn/input/accepted",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(h.turnId("turn-1")),
        clientRequestId: "creq_23456789ag",
      },
    ]);
    expect(
      h.translate(
        codexEvent("item/completed", {
          threadId: "provider-thread-1",
          turnId: "turn-1",
          completedAtMs: 0,
          item: {
            type: "userMessage",
            id: "provider-user-1",
            clientId: null,
            content: [{ type: "text", text: "normal turn", text_elements: [] }],
          },
        }),
      ),
    ).toMatchObject([]);
  });

  it("drops the queued ack when the dispatch is rolled back", () => {
    const h = createHarness();

    const prepared = h.translator.prepareTurnStart({
      clientRequestId: "creq_23456789ag",
      providerThreadId: "provider-thread-1",
    });

    if (!prepared) {
      throw new Error("Expected prepared turn/start state");
    }

    prepared.rollback();
    expect(h.translate(turnStarted("turn-1", "provider-thread-1"))).toEqual([
      {
        type: "turn/started",
        threadId: "",
        providerThreadId: "",
        scope: turnScope(h.turnId("turn-1")),
      },
    ]);
  });
});

describe("codex delegation-turn nesting", () => {
  it("does not inherit a delegation link onto a later human turn", () => {
    const h = createHarness();
    const providerThreadId = "root-provider-thread";
    const parentCallId = "call_MV1jTrxEd9bsYdEXQo1PhVOs";

    h.translate(turnStarted("parent-turn", providerThreadId));
    h.translate(
      codexEvent("item/started", {
        threadId: providerThreadId,
        turnId: "parent-turn",
        startedAtMs: 0,
        item: {
          type: "collabAgentToolCall",
          id: parentCallId,
          tool: "spawnAgent",
          status: "inProgress",
          senderThreadId: providerThreadId,
          receiverThreadIds: [],
          prompt: "Run the child command",
          model: null,
          reasoningEffort: null,
          agentsStates: {},
        },
      }),
    );
    h.translate(
      codexEvent("item/completed", {
        threadId: providerThreadId,
        turnId: "parent-turn",
        completedAtMs: 0,
        item: {
          type: "collabAgentToolCall",
          id: parentCallId,
          tool: "spawnAgent",
          status: "completed",
          senderThreadId: providerThreadId,
          receiverThreadIds: ["child-provider-thread"],
          prompt: "Run the child command",
          model: "gpt-5.5",
          reasoningEffort: "medium",
          agentsStates: {
            "child-provider-thread": { status: "pendingInit", message: null },
          },
        },
      }),
    );
    h.translate(turnCompleted("parent-turn", providerThreadId));

    const parentToolCallId = h.itemId(parentCallId);
    expect(
      h.translate(turnStarted("child-turn", providerThreadId)),
    ).toContainEqual(
      expect.objectContaining({
        type: "turn/started",
        parentToolCallId,
        scope: turnScope(h.turnId("child-turn")),
      }),
    );
    expect(
      h.translate(
        codexEvent("item/started", {
          threadId: providerThreadId,
          turnId: "child-turn",
          startedAtMs: 0,
          item: {
            type: "commandExecution",
            id: "child-command",
            command: "/bin/zsh -lc 'sleep 20; echo CHILD_REAL_PROVIDER_DONE'",
            cwd: "/tmp",
            processId: null,
            pluginId: null,
            scriptPath: null,
            source: "agent",
            status: "inProgress",
            commandActions: [],
            aggregatedOutput: null,
            exitCode: null,
            durationMs: null,
          },
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/started",
        item: expect.objectContaining({
          type: "commandExecution",
          id: h.itemId("child-command"),
          parentToolCallId,
        }),
      }),
    );

    h.translator.prepareTurnStart({
      clientRequestId: "creq_followup",
      providerThreadId,
    });

    const followUpTurnStarted = h
      .translate(turnStarted("follow-up-turn", providerThreadId))
      .find((e) => e.type === "turn/started");

    expect(followUpTurnStarted).toEqual(
      expect.objectContaining({
        type: "turn/started",
        scope: turnScope(h.turnId("follow-up-turn")),
      }),
    );
    expect(followUpTurnStarted).not.toHaveProperty("parentToolCallId");

    const followUpAssistant = h
      .translate(
        codexEvent("item/completed", {
          threadId: providerThreadId,
          turnId: "follow-up-turn",
          completedAtMs: 0,
          item: {
            type: "agentMessage",
            id: "follow-up-assistant",
            text: "follow-up done",
            phase: null,
            memoryCitation: null,
            delivery: null,
            questions: null,
          },
        }),
      )
      .find(
        (e) => e.type === "item/completed" && e.item.type === "agentMessage",
      );

    expect(followUpAssistant).toEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({
          type: "agentMessage",
          id: h.itemId("follow-up-assistant"),
        }),
      }),
    );
    expect(followUpAssistant).not.toHaveProperty("item.parentToolCallId");
    expect(
      h.translate(
        codexEvent("item/commandExecution/outputDelta", {
          threadId: providerThreadId,
          turnId: "child-turn",
          itemId: "child-command",
          delta: "CHILD_REAL_PROVIDER_DONE\n",
        }),
      ),
    ).toContainEqual(
      expect.objectContaining({
        type: "item/commandExecution/outputDelta",
        parentToolCallId,
        scope: turnScope(h.turnId("child-turn")),
      }),
    );
  });

  it.each(["spawnAgent", "resumeAgent"] as const)(
    "stamps pending same-provider child turn events for %s",
    (tool) => {
      const h = createHarness();
      const providerThreadId = "root-provider-thread";
      h.translate(turnStarted("parent-turn", providerThreadId));
      h.translate(
        codexEvent("item/started", {
          threadId: providerThreadId,
          turnId: "parent-turn",
          startedAtMs: 0,
          item: {
            type: "collabAgentToolCall",
            id: "delegation-1",
            tool,
            status: "inProgress",
            senderThreadId: providerThreadId,
            receiverThreadIds: [],
            prompt: "Inspect the repo",
            model: null,
            reasoningEffort: null,
            agentsStates: {},
          },
        }),
      );
      expect(
        h.translate(turnStarted("child-turn", providerThreadId)),
      ).toContainEqual(
        expect.objectContaining({
          type: "turn/started",
          parentToolCallId: h.itemId("delegation-1"),
          scope: turnScope(h.turnId("child-turn")),
        }),
      );
      expect(
        h.translate(
          codexEvent("item/completed", {
            threadId: providerThreadId,
            turnId: "child-turn",
            completedAtMs: 0,
            item: {
              type: "agentMessage",
              id: "child-assistant-1",
              text: "Child done.",
              phase: null,
              memoryCitation: null,
              delivery: null,
              questions: null,
            },
          }),
        ),
      ).toContainEqual(
        expect.objectContaining({
          type: "item/completed",
          item: expect.objectContaining({
            type: "agentMessage",
            id: h.itemId("child-assistant-1"),
            parentToolCallId: h.itemId("delegation-1"),
          }),
        }),
      );
    },
  );

  it.each(["spawnAgent", "resumeAgent"] as const)(
    "stamps explicit receiver-thread child events under the %s call",
    (tool) => {
      const h = createHarness();
      h.translate(
        codexEvent("item/completed", {
          threadId: "root-provider-thread",
          turnId: "parent-turn",
          completedAtMs: 0,
          item: {
            type: "collabAgentToolCall",
            id: "delegation-1",
            tool,
            status: "completed",
            senderThreadId: "root-provider-thread",
            receiverThreadIds: ["child-provider-thread"],
            prompt: "Inspect the docs",
            model: null,
            reasoningEffort: null,
            agentsStates: {
              "child-provider-thread": { status: "completed", message: "done" },
            },
          },
        }),
      );
      expect(
        h.translate(turnStarted("child-turn", "child-provider-thread")),
      ).toContainEqual(
        expect.objectContaining({
          type: "turn/started",
          parentToolCallId: h.itemId("delegation-1"),
          scope: turnScope(h.turnId("child-turn")),
        }),
      );
      expect(
        h.translate(
          codexEvent("item/completed", {
            threadId: "child-provider-thread",
            turnId: "child-turn",
            completedAtMs: 0,
            item: {
              type: "agentMessage",
              id: "child-assistant-1",
              text: "Child done.",
              phase: null,
              memoryCitation: null,
              delivery: null,
              questions: null,
            },
          }),
        ),
      ).toContainEqual(
        expect.objectContaining({
          type: "item/completed",
          item: expect.objectContaining({
            type: "agentMessage",
            id: h.itemId("child-assistant-1"),
            parentToolCallId: h.itemId("delegation-1"),
          }),
        }),
      );
    },
  );
});
