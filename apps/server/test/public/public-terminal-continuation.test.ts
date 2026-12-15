import { workAssignmentCore } from "../../src/services/threads/work-assignments.js";
import { join } from "node:path";
import { writeFile } from "node:fs/promises";
import { turnScope, type ThreadEvent } from "@omnyo/domain";
import { internalAuthHeaders } from "../helpers/commands.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";
import { assertSharedCommandAdmission } from "../../src/services/threads/thread-host-admission.js";
import { beginProjectDeletion } from "../../src/services/projects/project-deletion.js";
import { callHostOnlineRpcForWork } from "../../src/services/hosts/online-rpc.js";
import { resolveBridgeLaunchForProviderId } from "../../src/services/system/provider-bridge-launch.js";
import { it, expect, vi } from "vitest";
import { eq } from "drizzle-orm";
import {
  workHandoffs,
  workAttemptThreads,
  getProject,
  protectedNativeSessions,
  queuedThreadMessages,
  activeNativeWriters,
  compareNativeWriter,
  hostDaemonSessions,
  listEvents,
  nativeWriter,
  nativeWriterHeld,
  threads,
} from "@omnyo/db";
import {
  groupHostDaemonEvents,
  hostDaemonOnlineRpcResponseMessageSchema,
  hostDaemonServerWsMessageSchema,
  type HostDaemonDaemonWsMessage,
  type HostDaemonRpcCommand,
} from "@omnyo/host-daemon-contract";
import type {
  TerminalContinuationRequest,
  TerminalContinuationResponse,
} from "@omnyo/server-contract";
import {
  seedSession,
  seedThreadRuntimeState,
  seedThread,
} from "../helpers/seed.js";
import {
  createFakeDaemonSocket,
  acknowledgeTerminalOpen,
  createTerminalRouteFixture,
  readDaemonOperationMessages,
} from "../helpers/terminal-harness.js";
import {
  acceptChatWriter,
  completeChatWriter,
  observeTerminalExit,
} from "../../src/services/terminals/native-writer.js";

const source = "74fc589c-4043-4f82-ac53-dd879e984da7";

const version = "0.0.1";

async function restoreCoordinator(harness: TestAppHarness) {
  const databaseSource = join(
    harness.deps.config.dataDir,
    "coordinator-restart.sqlite",
  );

  await writeFile(databaseSource, harness.db.$client.serialize());

  return createTestAppHarness({ databaseSource });
}

async function providerEvent(
  harness: TestAppHarness,
  sessionId: string,
  events: ThreadEvent[],
) {
  const result = await harness.app.request("/internal/session/events", {
    method: "POST",
    headers: internalAuthHeaders(harness),
    body: JSON.stringify({
      sessionId,
      eventGroups: groupHostDaemonEvents(
        events.map((event) => ({ threadId: event.threadId, event })),
      ),
    }),
  });

  expect(result.status, await result.clone().text()).toBe(200);
}

async function fixture(provider: "codex" | "claude-code" = "codex") {
  const f = await createTerminalRouteFixture({
    terminalCloseTimeoutMs: 25,
    terminalOpenTimeoutMs: 500,
  });

  const { db, deps, app } = f.harness;

  if (provider !== "codex")
    db.update(threads)
      .set({ providerId: provider })
      .where(eq(threads.id, f.thread.id))
      .run();

  const key = {
    hostId: f.host.id,
    providerId: provider,
    sourceProviderThreadId: source,
  };

  const identity = {
    environmentId: f.environment.id,
    threadId: f.thread.id,
    providerThreadId: source,
  };

  seedThreadRuntimeState(deps, identity);
  const original = deps.providerRegistry.get.bind(deps.providerRegistry);
  const reg = original(provider)!;
  const capabilities = { version, actions: ["resume", "fork"] };
  vi.spyOn(deps.providerRegistry, "get").mockImplementation((id) =>
    id === provider
      ? {
          ...reg,
          bridgeOptions: {
            ...reg.bridgeOptions,
            terminalContinuations: [capabilities],
          },
        }
      : original(id),
  );
  let accountDigest = "a".repeat(64);
  const send = f.socket.send.bind(f.socket);
  f.socket.send = (data) => {
    const m = hostDaemonServerWsMessageSchema.parse(JSON.parse(data));

    if (m.type === "terminal.attach") {
      queueMicrotask(() =>
        deps.terminalSessions.handleDaemonTerminalMessage({
          hostId: f.host.id,
          sessionId: f.session.id,
          message: {
            type: "terminal.replay",
            requestId: m.requestId,
            terminalId: m.terminalId,
            replayStartSeq: 0,
            nextSeq: 0,
            chunks: [],
          },
        }),
      );

      return;
    }

    if (
      m.type !== "host-rpc.request" ||
      m.command.type !== "host.native_transcript_v1"
    ) {
      send(data);

      return;
    }

    const result = {
      status: "verified",
      accountDigest,
      version,
      boundary: (m.command.from ? "224:" : "100:") + "a".repeat(64),
      turns: m.command.from?.startsWith("100:")
        ? [
            {
              id: "b".repeat(64),
              startedAt: 1,
              completedAt: 2,
              userText: "marker",
              assistantText: "Only once",
            },
          ]
        : [],
    };

    queueMicrotask(() =>
      f.harness.hub.recordHostOnlineRpcResponse({
        sessionId: f.session.id,
        message: hostDaemonOnlineRpcResponseMessageSchema.parse({
          type: "host-rpc.response",
          requestId: m.requestId,
          commandType: "host.native_transcript_v1",
          ok: true,
          result,
        }),
      }),
    );
  };

  const post = (body: TerminalContinuationRequest) =>
    app.request("/api/v1/threads/" + f.thread.id + "/terminal-continuation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  async function ok(body: TerminalContinuationRequest) {
    const response = await post(body);
    const data = (await response.json()) as TerminalContinuationResponse;
    expect(response.status, JSON.stringify(data)).toBe(200);

    if (data.phase === "unavailable") throw new Error(data.reason);

    return data;
  }

  const opens = () =>
    readDaemonOperationMessages(f.socket).filter(
      (m) => m.type === "terminal.open",
    );

  async function launch(action: "resume" | "fork" = "resume") {
    const preview = await ok({ action: "preview" });
    const count = opens().length;
    const pending = ok({ action, revision: preview.revision });
    await vi.waitFor(() => expect(opens()).toHaveLength(count + 1));
    const opened = opens()[count]!;
    acknowledgeTerminalOpen(f, opened);
    const live = await pending;
    expect(live.phase).toBe("live");
    expect(opened.writer).toBeDefined();
    expect(JSON.stringify(live)).not.toContain(source);

    return { opened, live };
  }

  const chatCommand = (threadId: string, nativeId = source) => {
    const bridgeLaunch = resolveBridgeLaunchForProviderId(deps, provider)!;

    return {
      type: "turn.submit",
      requestId: "creq_23456789ab",
      environmentId: f.environment.id,
      threadId,
      bridgeLaunch,
      target: { mode: "start" },
      input: [{ type: "text", text: "hello", mentions: [] }],
      options: {
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium",
        providerOptions: {},
        permissionMode: "full",
        permissionScope: "full",
        approvalReviewer: null,
        permissionEscalation: null,
      },
      resumeContext: {
        bridgeLaunch,
        projectId: f.thread.projectId,
        workspaceContext: { workspacePath: f.environment.path! },
        providerId: provider,
        providerThreadId: nativeId,
        instructions: "Review the change.",
        instructionMode: "append",
        dynamicTools: [],
        contributedEnv: [],
        injectedSkillSources: [],
      },
    } satisfies Extract<HostDaemonRpcCommand, { type: "turn.submit" }>;
  };

  const chat = (threadId: string, nativeId = source) =>
    callHostOnlineRpcForWork(deps, {
      hostId: f.host.id,
      timeoutMs: 1000,
      command: chatCommand(threadId, nativeId),
    });

  const daemon = (message: HostDaemonDaemonWsMessage) =>
    deps.terminalSessions.handleDaemonTerminalMessage({
      message,
      hostId: f.host.id,
      sessionId: f.session.id,
    });

  return {
    f,
    db,
    deps,
    key,
    identity,
    post,
    ok,
    opens,
    launch,
    daemon,
    chat,
    chatCommand,
    capabilities,
    changeAccount() {
      accountDigest = "c".repeat(64);
    },
  };
}

it("holds an uncertain writer through synthetic exit, rejects stale receipts and appends exactly one segment", async () => {
  const { f, db, deps, key, identity, post, ok, opens, launch, daemon, chat } =
    await fixture();

  try {
    const { opened, live } = await launch();
    expect(opened.start).toEqual({
      mode: "argv",
      argv: ["codex", "resume", source],
    });

    daemon({
      type: "terminal.error",
      requestId: opened.requestId,
      terminalId: opened.terminalId,
      code: "terminal_open_failed",
      message: "Late rejection",
      launchRejected: opened.writer,
    });
    expect(nativeWriter(db, key)?.phase).toBe("terminal");

    const alias = seedThread(deps, {
      projectId: f.thread.projectId,
      environmentId: f.environment.id,
    });

    seedThreadRuntimeState(deps, {
      ...identity,
      threadId: alias.id,
      providerThreadId: source.toUpperCase(),
    });
    expect(nativeWriterHeld(db, [alias.id])).toBe(true);
    await expect(chat(alias.id, source.toUpperCase())).rejects.toMatchObject({
      status: 409,
    });
    expect(
      readDaemonOperationMessages(f.socket).filter(
        (m) =>
          m.type === "host-rpc.request" && m.command.type === "turn.submit",
      ),
    ).toHaveLength(0);
    expect(
      (await post({ action: "resume", revision: live.revision })).status,
    ).toBe(409);
    expect(
      (
        await f.harness.app.request("/api/v1/threads/" + f.thread.id, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ childThreadsConfirmed: true }),
        })
      ).status,
    ).toBe(409);

    db.update(threads)
      .set({ archivedAt: 1 })
      .where(eq(threads.id, f.thread.id))
      .run();

    const expiry = await f.harness.app.request(
      "/api/v1/threads/" + f.thread.id,
      {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          childThreadsConfirmed: true,
          archivedBefore: Date.now(),
        }),
      },
    );

    expect(expiry.status).toBe(409);
    expect(await expiry.text()).toContain("retention_changed");
    db.update(threads)
      .set({ archivedAt: null })
      .where(eq(threads.id, f.thread.id))
      .run();

    const exited = {
      type: "terminal.exited" as const,
      terminalId: opened.terminalId,
      exitCode: null,
      closeReason: "daemon-disconnect" as const,
    };

    daemon(exited);
    const stale = { ...opened.writer!, generation: 8 };
    daemon({ ...exited, exitCode: 0, observedExit: stale });
    expect(nativeWriter(db, key)?.phase).toBe("terminal");
    expect((await ok({ action: "preview" })).phase).toBe("uncertain");
    expect(() =>
      beginProjectDeletion(deps, { projectId: f.thread.projectId }),
    ).toThrow(/still owns/u);
    expect(getProject(db, f.thread.projectId)?.deletedAt).toBeNull();
    daemon({ ...exited, exitCode: 0, observedExit: opened.writer });
    const sync = await ok({ action: "preview" });
    expect(sync.phase).toBe("synchronizing");
    expect(
      (await post({ action: "return", revision: sync.revision })).status,
    ).toBe(409);
    const review = await ok({ action: "synchronize", revision: sync.revision });
    expect(review.phase).toBe("review");
    expect(
      (await post({ action: "synchronize", revision: sync.revision })).status,
    ).toBe(409);
    expect(
      listEvents(db, { threadId: f.thread.id }).filter(
        (e) => e.type === "item/completed",
      ),
    ).toHaveLength(1);
    expect(
      (await post({ action: "return", revision: review.revision })).status,
    ).toBe(200);
    const second = await launch();
    expect(second.opened.writer!.generation).toBeGreaterThan(
      opened.writer!.generation,
    );
    expect(
      observeTerminalExit(
        db,
        f.host.id,
        second.opened.terminalId,
        opened.writer!,
      ),
    ).toBe(false);
    expect(nativeWriter(db, key)?.phase).toBe("terminal");
    expect(opens()).toHaveLength(2);
  } finally {
    await f.harness.cleanup();
  }
});

it.each(["resume", "fork"] as const)(
  "holds Work binding and transfer while a %s terminal owns the session",
  async (action) => {
    const provider = action === "fork" ? "claude-code" : "codex";

    const { f, db, deps, identity, chat, launch, opens } =
      await fixture(provider);

    try {
      await launch(action);
      const before = activeNativeWriters(db);
      expect(before).toMatchObject([{ phase: "terminal", action }]);
      const core = workAssignmentCore(db, () => {});
      const taskId = "work-with-terminal";
      const initial = { taskId, generation: 0, transferId: "initial" };
      core.register((b) => b.generation === 1);
      core.fenceGeneration(initial);
      core.activateGeneration(initial);

      const binding = {
        taskId,
        generation: 1,
        threadId: f.thread.id,
        attemptId: "first",
      };

      const alias = seedThread(deps, {
        providerId: provider,
        projectId: f.thread.projectId,
        environmentId: f.environment.id,
      });

      seedThreadRuntimeState(deps, {
        ...identity,
        threadId: alias.id,
        providerThreadId: source.toUpperCase(),
      });
      expect(() => core.bindAttempt(binding)).toThrow(/terminal/i);
      expect(() =>
        core.bindAttempt({ ...binding, threadId: alias.id }),
      ).toThrow(/terminal/i);
      expect(db.select().from(workAttemptThreads).all()).toHaveLength(0);

      db.insert(workAttemptThreads).values(binding).run();
      const transfer = { taskId, generation: 1, transferId: "replacement" };
      const save = vi.fn();
      expect(core.inspect(taskId, 1).uncertain).toBe(true);
      expect(() => core.reserve(transfer, save)).toThrow();
      expect(save).not.toHaveBeenCalled();
      expect(() => core.fenceGeneration(transfer)).toThrow();

      if (action === "resume")
        await expect(chat(f.thread.id)).rejects.toThrow(/still owns/);
      expect(activeNativeWriters(db)).toEqual(before);
      expect(opens()).toHaveLength(1);
      expect(db.select().from(workHandoffs).all()).toHaveLength(0);
      expect(
        readDaemonOperationMessages(f.socket).filter(
          (m) =>
            m.type === "host-rpc.request" && m.command.type === "turn.submit",
        ),
      ).toHaveLength(0);
    } finally {
      await f.harness.cleanup();
    }
  },
);

it("leaves no native writer after a Work transfer wins final admission", async () => {
  const { f, db, key, chat, ok, post, opens } = await fixture("claude-code");

  try {
    const preview = await ok({ action: "preview" });
    const core = workAssignmentCore(db, () => {});
    const taskId = "work-with-terminal";
    const initial = { taskId, generation: 0, transferId: "initial" };
    let suspended = false;
    core.register(
      (b) => !suspended && b.generation === 1 && b.threadId === f.thread.id,
    );
    core.fenceGeneration(initial);
    core.activateGeneration(initial);
    core.bindAttempt({
      taskId,
      generation: 1,
      threadId: f.thread.id,
      attemptId: "first",
    });
    expect((await post({ action: "preview" })).status).toBe(404);
    const before = nativeWriter(db, key);
    core.reserve({ taskId, generation: 1, transferId: "replacement" }, () => {
      suspended = true;
    });

    for (const action of ["resume", "fork"] as const) {
      expect((await post({ action, revision: preview.revision })).status).toBe(
        404,
      );
    }

    expect(opens()).toHaveLength(0);
    await expect(chat(f.thread.id)).rejects.toThrow(/assignment/i);
    expect(db.select().from(workHandoffs).all()).toHaveLength(0);
    expect(
      readDaemonOperationMessages(f.socket).filter(
        (m) =>
          m.type === "host-rpc.request" && m.command.type === "turn.submit",
      ),
    ).toHaveLength(0);
    expect(nativeWriter(db, key)).toEqual(before);
  } finally {
    await f.harness.cleanup();
  }
});

it("rejects a Work alias bound between preview and the terminal writer transaction", async () => {
  const { f, deps, db, identity, ok, post, opens } = await fixture();

  try {
    const preview = await ok({ action: "preview" });
    const core = workAssignmentCore(db, () => {});
    const taskId = "work-at-commit";
    const transfer = { taskId, generation: 0, transferId: "initial" };
    core.register(() => true);
    core.fenceGeneration(transfer);
    core.activateGeneration(transfer);

    const create = deps.terminalSessions.createTerminal.bind(
      deps.terminalSessions,
    );

    const intercepted = vi
      .spyOn(deps.terminalSessions, "createTerminal")
      .mockImplementationOnce((args) => {
        const alias = seedThread(deps, {
          projectId: f.thread.projectId,
          environmentId: f.environment.id,
        });

        seedThreadRuntimeState(deps, {
          ...identity,
          threadId: alias.id,
          providerThreadId: source.toUpperCase(),
        });
        core.bindAttempt({
          taskId,
          generation: 1,
          attemptId: "alias",
          threadId: alias.id,
        });

        return create(args);
      });

    expect(
      (await post({ action: "resume", revision: preview.revision })).status,
    ).toBe(404);
    expect(intercepted).toHaveBeenCalledOnce();
    expect(opens()).toHaveLength(0);
    expect(activeNativeWriters(db)).toHaveLength(0);
    expect(core.inspect(taskId, 1).uncertain).toBe(false);
  } finally {
    await f.harness.cleanup();
  }
});

it("compares the writer generation across aliases and waits for a correlated turn", async () => {
  const { f, db, key, ok, post, opens, chat: submit } = await fixture();

  try {
    const p = await ok({ action: "preview" });
    const submission = submit(f.thread.id);

    const request = await vi.waitFor(() => {
      const sent = readDaemonOperationMessages(f.socket).find(
        (m) =>
          m.type === "host-rpc.request" && m.command.type === "turn.submit",
      );

      if (!sent || sent.type !== "host-rpc.request")
        throw Error("Waiting for host dispatch");

      return sent;
    });

    const chat = nativeWriter(db, key)!;
    expect(chat.phase).toBe("chat");

    if (chat.phase !== "chat") throw Error("No chat writer");
    expect(
      (await post({ action: "resume", revision: p.revision })).status,
    ).toBe(409);
    f.harness.hub.recordHostOnlineRpcResponse({
      sessionId: f.session.id,
      message: hostDaemonOnlineRpcResponseMessageSchema.parse({
        type: "host-rpc.response",
        requestId: request.requestId,
        commandType: "turn.submit",
        ok: true,
        result: { trace: { spans: [] } },
      }),
    });
    await submission;
    expect(nativeWriter(db, key)?.phase).toBe("chat");
    expect(
      compareNativeWriter(db, null, {
        ...chat,
        sourceProviderThreadId: source.toUpperCase(),
      }),
    ).toBe(false);
    expect(
      (await post({ action: "resume", revision: p.revision })).status,
    ).toBe(409);
    acceptChatWriter(db, chat.threadId, "old", "turn");
    completeChatWriter(db, chat.threadId, "turn");
    expect(nativeWriter(db, key)?.phase).toBe("chat");

    const common = {
      threadId: chat.threadId,
      providerThreadId: source,
      scope: turnScope("turn"),
    };

    await providerEvent(f.harness, f.session.id, [
      { ...common, type: "turn/started" },
      {
        ...common,
        type: "turn/input/accepted",
        clientRequestId: "creq_23456789ab",
      },
    ]);
    expect(nativeWriter(db, key)).toMatchObject({
      phase: "chat",
      turnId: "turn",
    });
    const recovered = await restoreCoordinator(f.harness);

    try {
      const session = seedSession(recovered.deps, f.host.id);
      expect(nativeWriter(recovered.db, key)).toMatchObject({
        phase: "chat",
        turnId: "turn",
      });
      expect(nativeWriterHeld(recovered.db, [chat.threadId])).toBe(true);
      await providerEvent(recovered, session.id, [
        { ...common, type: "turn/completed", status: "completed" },
      ]);
      expect(nativeWriter(recovered.db, key)?.phase).toBe("available");
    } finally {
      await recovered.cleanup();
    }

    await providerEvent(f.harness, f.session.id, [
      { ...common, type: "turn/completed", status: "completed" },
    ]);
    expect(nativeWriter(db, key)?.phase).toBe("available");
    expect(
      (await post({ action: "resume", revision: p.revision })).status,
    ).toBe(409);
    expect(opens()).toHaveLength(0);
  } finally {
    await f.harness.cleanup();
  }
});

it("fails closed on account drift, unsupported CLI, legacy hosts and protected identities", async () => {
  const { f, db, post, ok, opens, capabilities, changeAccount } =
    await fixture();

  try {
    const preview = await ok({ action: "preview" });
    changeAccount();
    expect(
      (await post({ action: "resume", revision: preview.revision })).status,
    ).toBe(409);
    capabilities.version = "0.0.2";
    expect((await ok({ action: "preview" })).canResume).toBe(false);
    db.update(hostDaemonSessions)
      .set({ protocolVersion: 272 })
      .where(eq(hostDaemonSessions.id, f.session.id))
      .run();
    expect(await (await post({ action: "preview" })).json()).toMatchObject({
      phase: "unavailable",
    });
    db.update(threads)
      .set({ visibility: "hidden" })
      .where(eq(threads.id, f.thread.id))
      .run();
    const response = await post({ action: "preview" });
    expect(response.status).toBe(404);
    expect(await response.text()).not.toContain(source);
    expect(opens()).toHaveLength(0);
  } finally {
    await f.harness.cleanup();
  }
});

it("holds an already prepared turn and first fork if the source became private with terminal handoff disabled", async () => {
  const { f, db, key, chatCommand } = await fixture();

  try {
    const command = chatCommand(f.thread.id);

    const bridgeLaunch = {
      ...command.bridgeLaunch,
      providerOptions: {
        ...command.bridgeLaunch.providerOptions,
        terminalContinuations: [],
      },
    };

    const legacy = {
      ...command,
      bridgeLaunch,
      resumeContext: { ...command.resumeContext, bridgeLaunch },
    };

    const { providerThreadId, ...runtime } = legacy.resumeContext;

    const fork = {
      ...runtime,
      type: "thread.start" as const,
      threadId: command.threadId,
      requestId: command.requestId,
      input: [],
      options: command.options,
      environmentId: command.environmentId,
      fork: { sourceProviderThreadId: providerThreadId },
    };

    assertSharedCommandAdmission(db, f.harness.hub, key.hostId, legacy);
    assertSharedCommandAdmission(db, f.harness.hub, key.hostId, fork);
    db.insert(protectedNativeSessions)
      .values({ providerId: key.providerId, sessionId: source.toUpperCase() })
      .run();

    for (const pending of [legacy, fork])
      expect(() =>
        assertSharedCommandAdmission(db, f.harness.hub, key.hostId, pending),
      ).toThrow("Protected execution");
    expect(nativeWriter(db, key)).toBeNull();
  } finally {
    await f.harness.cleanup();
  }
});

it.each(["resume", "fork"] as const)(
  "rejects %s if a hidden UUID alias arrives between preview and writer reservation",
  async (action) => {
    const { f, db, deps, key, ok, post, opens, chat } =
      await fixture("claude-code");

    try {
      const preview = await ok({ action: "preview" });

      const create = deps.terminalSessions.createTerminal.bind(
        deps.terminalSessions,
      );

      const started = vi
        .spyOn(deps.terminalSessions, "createTerminal")
        .mockImplementationOnce((args) => {
          db.insert(protectedNativeSessions)
            .values({
              providerId: "claude-code",
              sessionId: source.toUpperCase(),
            })
            .run();

          return create(args);
        });

      const result = await post({ action, revision: preview.revision });
      expect(started).toHaveBeenCalledOnce();
      expect(result.status).toBe(404);
      expect(await result.text()).not.toContain(source);
      expect(opens()).toHaveLength(0);
      expect(nativeWriter(db, key)).toBeNull();
      await expect(chat(f.thread.id)).rejects.toThrow("Protected execution");
      expect(
        readDaemonOperationMessages(f.socket).filter(
          (m) =>
            m.type === "host-rpc.request" && m.command.type === "turn.submit",
        ),
      ).toEqual([]);
    } finally {
      await f.harness.cleanup();
    }
  },
);

it("uses a separate native identity for a verified fork", async () => {
  const { f, db, launch, key, ok, post, daemon } = await fixture("claude-code");

  try {
    const before = await ok({ action: "preview" });
    const { opened } = await launch("fork");
    const [reserved] = activeNativeWriters(db);
    expect(reserved?.sourceProviderThreadId).not.toBe(source);
    expect(opened.start).toEqual({
      mode: "argv",
      argv: [
        "claude",
        "--resume",
        source,
        "--fork-session",
        "--session-id",
        reserved?.sourceProviderThreadId,
      ],
    });
    expect(nativeWriter(db, key)?.phase).toBe("available");
    daemon({
      type: "terminal.exited",
      terminalId: opened.terminalId,
      exitCode: 0,
      closeReason: "process-exit",
      observedExit: opened.writer,
    });
    const preview = await ok({ action: "preview" });

    const sync = await ok({
      action: "synchronize",
      revision: preview.revision,
    });

    expect(
      (await post({ action: "return", revision: sync.revision })).status,
    ).toBe(200);
    expect(
      listEvents(db, { threadId: f.thread.id }).filter(
        (e) => e.type === "item/completed",
      ),
    ).toHaveLength(0);
    expect(activeNativeWriters(db)).toHaveLength(0);
    expect(
      (await post({ action: "fork", revision: before.revision })).status,
    ).toBe(409);
    expect(nativeWriter(db, key)?.phase).toBe("available");
  } finally {
    await f.harness.cleanup();
  }
});

it("waits for explicit review after synchronization and invalidates review on queue changes", async () => {
  const { f, db, key, post, ok, launch, daemon } = await fixture();

  try {
    const { opened } = await launch();
    db.insert(queuedThreadMessages)
      .values({
        id: "queued",
        threadId: f.thread.id,
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "full",
        serviceTier: "default",
        content: "Draft one",
        sortKey: "1",
        createdAt: 1,
        updatedAt: 1,
      })
      .run();
    daemon({
      type: "terminal.exited",
      terminalId: opened.terminalId,
      exitCode: 0,
      closeReason: "process-exit",
      observedExit: opened.writer,
    });
    const preview = await ok({ action: "preview" });

    const review = await ok({
      action: "synchronize",
      revision: preview.revision,
    });

    expect(review).toMatchObject({ phase: "review", queued: 1 });
    expect(
      (await post({ action: "return", revision: review.revision })).status,
    ).toBe(409);
    db.update(queuedThreadMessages)
      .set({ content: "Revised" })
      .where(eq(queuedThreadMessages.id, "queued"))
      .run();
    expect(
      (
        await post({
          action: "return",
          revision: review.revision,
          reviewed: true,
        })
      ).status,
    ).toBe(409);
    expect(db.select().from(queuedThreadMessages).get()?.content).toBe(
      "Revised",
    );
    expect(nativeWriter(db, key)?.phase).toBe("review");
  } finally {
    await f.harness.cleanup();
  }
});

it("does not free a writer on a missing acknowledgement, but accepts a matching pre-launch refusal", async () => {
  const { f, db, key, opens, post, ok, daemon } = await fixture();

  try {
    const preview = await ok({ action: "preview" });
    const pending = post({ action: "resume", revision: preview.revision });
    await vi.waitFor(() => expect(opens()).toHaveLength(1));
    const open = opens()[0]!;
    expect((await pending).ok).toBe(false);
    expect(nativeWriter(db, key)?.phase).toBe("terminal");

    const reject = {
      type: "terminal.error" as const,
      requestId: open.requestId,
      code: "terminal_open_failed",
      message: "Pre-launch failure",
      terminalId: open.terminalId,
    };

    daemon({ ...reject, launchRejected: { ...open.writer!, generation: 9 } });
    expect(nativeWriter(db, key)?.phase).toBe("terminal");
    daemon({ ...reject, launchRejected: open.writer });
    expect(nativeWriter(db, key)?.phase).toBe("available");
    expect(opens()).toHaveLength(1);
  } finally {
    await f.harness.cleanup();
  }
});

it("reattaches exactly the authenticated PTY after restoring the coordinator database", async () => {
  const { f, key, launch } = await fixture();

  try {
    const { opened } = await launch();
    const recovered = await restoreCoordinator(f.harness);

    try {
      const session = seedSession(recovered.deps, f.host.id);
      const socket = createFakeDaemonSocket();
      recovered.hub.registerDaemon(session.id, f.host.id, socket);
      let stale = true;
      const send = socket.send.bind(socket);
      socket.send = (data) => {
        send(data);
        const m = hostDaemonServerWsMessageSchema.parse(JSON.parse(data));

        if (m.type === "terminal.attach")
          queueMicrotask(() =>
            recovered.deps.terminalSessions.handleDaemonTerminalMessage({
              hostId: f.host.id,
              sessionId: session.id,
              message: {
                type: "terminal.replay",
                requestId: m.requestId,
                terminalId: m.terminalId,
                liveWriter: stale
                  ? { ...opened.writer!, generation: 42 }
                  : opened.writer,
                replayStartSeq: 0,
                nextSeq: 0,
                chunks: [],
              },
            }),
          );
      };

      const preview = async () => {
        const res = await recovered.app.request(
          "/api/v1/threads/" + f.thread.id + "/terminal-continuation",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ action: "preview" }),
          },
        );

        return res.json();
      };

      expect(await preview()).toMatchObject({ phase: "uncertain" });
      stale = false;
      expect(await preview()).toMatchObject({
        phase: "live",
        terminal: { id: opened.terminalId },
      });
      expect(nativeWriter(recovered.db, key)).toMatchObject({
        ...opened.writer,
        daemonSessionId: session.id,
      });
      expect(
        readDaemonOperationMessages(socket).filter(
          (m) => m.type === "terminal.open",
        ),
      ).toHaveLength(0);
    } finally {
      await recovered.cleanup();
    }
  } finally {
    await f.harness.cleanup();
  }
});
