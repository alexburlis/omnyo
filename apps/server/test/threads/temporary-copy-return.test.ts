import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  getQueuedThreadMessage,
  getThread,
  getThreadPluginMetadata,
  hostDaemonSessions,
  listEvents,
  listQueuedThreadMessages,
  LOCAL_OWNER_USER_ID,
  patchThreadPluginMetadata,
  threadIdleMoves,
  threads,
} from "@omnyo/db";
import {
  LEGACY_CODEX_GOAL_EXTENSION_KIND,
  threadScope,
  turnScope,
  type JsonValue,
  type MachineMetrics,
} from "@omnyo/domain";
import type { HostDaemonRpcResultForCommand } from "@omnyo/host-daemon-contract";
import { validatePluginEnvironmentProviderDeclaration } from "@omnyo/plugin-sdk/internal/host-policy";
import { isPathWithinDirectory } from "@omnyo/process-utils";
import { eq } from "drizzle-orm";
import { expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import {
  invokePluginInline,
  setPluginEnvironmentProviderBridge,
  type PluginEnvironmentProviderRecord,
} from "../../src/services/plugins/plugin-extension-bridge.js";
import {
  executePendingTemporaryCopyReturnIfPresent,
  isOriginHealthyForAutoReturn,
  maybeAutoReturnOverflowCopy,
  requestTemporaryCopyReturn,
  runAutoReturnOverflowCopiesSweep,
} from "../../src/services/threads/temporary-copy-return.js";
import { acquireThreadContinuationAdmission } from "../../src/services/threads/thread-continuation-admission.js";
import { clearThreadPluginInstructionSnapshots } from "../../src/services/threads/thread-runtime-config.js";
import { clearAllThreadProvisionSchedules } from "../../src/services/threads/thread-startup-store.js";
import {
  registerTestHostRpcCapture,
  reportQueuedCommandError,
  reportQueuedCommandSuccess,
  type QueuedCommand,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { providerOperations } from "../helpers/provider-decisions.js";
import {
  seedEnvironment,
  seedEvent,
  seedHostSession,
  seedProjectWithSource,
  seedThread,
  seedThreadIdentity,
  seedQueuedMessage,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";
import { endTurn, postDaemonEvents } from "../inbox/inbox-driver.js";
import { seedSuspension } from "../inbox/explicit-driver.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import { listIdleMachines } from "../../src/services/threads/idle-move.js";
import { pendingIdleHistory } from "../../src/services/threads/idle-move-state.js";
import {
  cancelExplicitWaitForStop,
  getExplicitClaim,
  getOpenExplicitWait,
} from "../../src/services/inbox/explicit-dispatch.js";
import {
  seedTimelineTurns,
  TIMELINE_PROVIDER_THREAD_ID,
} from "../helpers/timeline-scenario.js";

const ready = { agentReady: async () => true, modelOffered: async () => true };

const ORIGIN = "host-origin";

const WORKER = "host-worker";

function metrics(overrides: Partial<MachineMetrics> = {}): MachineMetrics {
  return {
    cpuPercent: 12,
    gpuPercent: null,
    vramUsedBytes: null,
    vramTotalBytes: null,
    memoryUsedBytes: 2_000_000_000,
    memoryTotalBytes: 16_000_000_000,
    memoryPressurePercent: 15,
    memoryPressureLevel: "normal",
    swapUsedBytes: 0,
    swapTotalBytes: 0,
    diskBusyPercent: 5,
    diskLatencyMs: 2,
    diskFreeBytes: 100_000_000_000,
    diskTotalBytes: 500_000_000_000,
    ...overrides,
  };
}

function setupTemporaryCopy(
  h: TestAppHarness,
  options: {
    status?: "idle" | "active";
    includeLocalEdits?: boolean;
    machinePinned?: boolean;
    originMetrics?: Partial<MachineMetrics>;
    originName?: string;
    assistantMessage?: string;
  } = {},
) {
  const origin = seedHostSession(h.deps, {
    id: ORIGIN,
    name: options.originName ?? "Origin",
  });

  const { session } = seedHostSession(h.deps, { id: WORKER, name: "Worker" });
  h.hub.machineHealth.ping(ORIGIN, metrics(options.originMetrics));

  const { project, source } = seedProjectWithSource(h.deps, { hostId: ORIGIN });

  const originEnvironment = seedEnvironment(h.deps, {
    hostId: ORIGIN,
    projectId: project.id,
    path: source.path,
    isGitRepo: true,
    environmentProviderId: "project-checkout",
    environmentProviderPluginId: "environment-project-checkout",
  });

  const inputs: Record<string, JsonValue> = {
    sourceHostId: ORIGIN,
    sourcePath: source.path,
    ...(options.includeLocalEdits === undefined
      ? {}
      : { includeLocalEdits: options.includeLocalEdits }),
  };

  const copyEnvironment = seedEnvironment(h.deps, {
    hostId: WORKER,
    projectId: project.id,
    path: "/tmp/git-copy",
    isGitRepo: true,
    providerOwnsPath: true,
    environmentProviderId: "temporary-copy",
    environmentProviderPluginId: "environment-temporary-copy",
    environmentProviderSelection: {
      machine: { type: "existing", hostId: WORKER },
      inputs,
    },
  });

  const thread = seedThread(h.deps, {
    projectId: project.id,
    environmentId: copyEnvironment.id,
    status: options.status ?? "idle",
  });

  seedTimelineTurns(h.db, thread, {
    itemsPerTurn: [0],
    completeLastTurn: options.assistantMessage === undefined,
  });

  if (options.assistantMessage !== undefined) {
    const turn = {
      threadId: thread.id,
      environmentId: copyEnvironment.id,
      scope: turnScope("turn-1"),
      providerThreadId: TIMELINE_PROVIDER_THREAD_ID,
    };

    seedEvent(h.deps, {
      ...turn,
      sequence: 4,
      type: "item/completed",
      data: {
        item: {
          type: "agentMessage",
          id: "answer",
          text: options.assistantMessage,
        },
      },
    });
    seedEvent(h.deps, {
      ...turn,
      sequence: 5,
      type: "turn/completed",
      data: { status: "completed" },
    });
  }

  seedThreadIdentity(h.deps, {
    threadId: thread.id,
    environmentId: copyEnvironment.id,
    providerThreadId: "worker-session",
  });

  if (options.machinePinned !== undefined) {
    patchThreadPluginMetadata(h.db, {
      threadId: thread.id,
      pluginId: "concurrency-limit",
      set: { machinePinned: options.machinePinned },
      remove: [],
    });
  }

  const removeCopy = vi.fn();

  const copyRecord: PluginEnvironmentProviderRecord = {
    pluginId: "environment-temporary-copy",
    provider: validatePluginEnvironmentProviderDeclaration({
      id: "temporary-copy",
      displayName: "Copy",
      description: "Prepare a temporary copy.",
      icon: "Copy",
      requires: {
        projectCheckout: false,
        gitCheckout: false,
        gitRemote: false,
        projectless: false,
      },
      inputs: z.object({}).passthrough(),
      ...providerOperations(() => ({
        action: "ready",
        environment: {
          type: "host",
          hostId: WORKER,
          path: "/tmp/git-copy",
          ownsPath: true,
        },
      })),
      remove: async () => {
        removeCopy();

        return { status: "removed" as const };
      },
    }),
  };

  const checkoutRecord: PluginEnvironmentProviderRecord = {
    pluginId: "environment-project-checkout",
    provider: validatePluginEnvironmentProviderDeclaration({
      id: "project-checkout",
      displayName: "Project checkout",
      description: "Use the original checkout.",
      icon: "Folder",
      requires: { projectCheckout: true },
      inputs: z.object({}).passthrough(),
      ...providerOperations(() => ({
        action: "ready",
        environment: {
          type: "host",
          hostId: ORIGIN,
          path: source.path,
          ownsPath: false,
        },
      })),
    }),
  };

  const records = [copyRecord, checkoutRecord];
  setPluginEnvironmentProviderBridge({
    listEnvironmentProviders: () => records,
    getEnvironmentProvider: (id) =>
      records.find((record) => record.provider.id === id),
    invokeProvider: (_pluginId, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
  });
  onTestFinished(() => {
    clearAllThreadProvisionSchedules();
    clearThreadPluginInstructionSnapshots();
    setPluginEnvironmentProviderBridge(undefined);
  });

  const respondWorkspaceStatus = async (
    dirty: boolean,
    queued?: QueuedCommand,
  ) => {
    const status =
      queued ??
      (await waitForQueuedCommand(
        h,
        (q) => q.command.type === "workspace.status",
        4000,
      ));

    await reportQueuedCommandSuccess(h, status, {
      outcome: "available",
      workspaceStatus: {
        workingTree: {
          insertions: 0,
          deletions: 0,
          lineStatsComplete: true,
          fileCount: 0,
          files: [],
          hasUncommittedChanges: dirty,
          state: dirty ? "dirty_uncommitted" : "clean",
        },
        branch: { currentBranch: "main", defaultBranch: "main" },
        checkout: { kind: "branch", branchName: "main", headSha: null },
        mergeBase: null,
      },
    });
  };

  return {
    thread,
    originEnvironment,
    copyEnvironment,
    removeCopy,
    respondWorkspaceStatus,
    session,
    originSession: origin.session,
  };
}

function copyWorld(
  h: TestAppHarness,
  copy: ReturnType<typeof setupTemporaryCopy>,
  sessionId: string,
  environmentId: string,
) {
  return {
    harness: h,
    sessionId,
    environmentId,
    projectId: copy.thread.projectId,
    providerThreadIds: new Map([[copy.thread.id, "worker-session"]]),
    turnCounter: { value: 0 },
  };
}

function suspend(...args: Parameters<typeof copyWorld>) {
  const world = copyWorld(...args);
  seedSuspension(world, args[1].thread.id, { ready: false });

  return world;
}

async function scheduleReturn(h: TestAppHarness) {
  const f = setupTemporaryCopy(h, {
    status: "active",
    includeLocalEdits: false,
  });

  const threadId = f.thread.id;

  const request = requestTemporaryCopyReturn(
    h.deps,
    {
      threadId,
      ownerUserId: LOCAL_OWNER_USER_ID,
      continuePrompt: "Check on origin",
    },
    ready,
  );

  await f.respondWorkspaceStatus(false);
  expect(await request).toMatchObject({ status: "scheduled" });
  h.db
    .update(threads)
    .set({ status: "idle" })
    .where(eq(threads.id, threadId))
    .run();
  const world = copyWorld(h, f, f.session.id, f.copyEnvironment.id);

  return { ...f, threadId, world };
}

it("leaves execution on the worker between turns of an active goal", async () => {
  await withTestHarness(async (h) => {
    const f = await scheduleReturn(h);
    const { world, threadId, copyEnvironment } = f;

    const goal = (status: "active" | "complete") =>
      postDaemonEvents(world, [
        {
          threadId,
          event: {
            type: "thread/extensionState/updated",
            threadId,
            providerThreadId: "worker-session",
            scope: threadScope(),
            kind: LEGACY_CODEX_GOAL_EXTENSION_KIND,
            payload: {
              objective: "Finish the work",
              status,
              tokensUsed: 0,
              tokenBudget: null,
              timeUsedSeconds: 0,
            },
          },
        },
      ]);

    await goal("active");

    const probe = { ...ready, agentReady: vi.fn(async () => false) };
    expect(
      await executePendingTemporaryCopyReturnIfPresent(h.deps, threadId, probe),
    ).toBe(false);
    expect(probe.agentReady).not.toHaveBeenCalled();
    expect(getThread(h.db, threadId)?.environmentId).toBe(copyEnvironment.id);
    expect(
      getThreadPluginMetadata(h.db, threadId, "environment-temporary-copy")
        .metadata.pendingReturn,
    ).toMatchObject({ continuePrompt: "Check on origin" });
    await expect(
      listIdleMachines(h.deps, { threadId, ownerUserId: LOCAL_OWNER_USER_ID }),
    ).rejects.toMatchObject({ status: 409 });

    await goal("complete");

    const returned = executePendingTemporaryCopyReturnIfPresent(
      h.deps,
      threadId,
      ready,
    );

    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    expect(await returned).toBe(true);
    expect(getThread(h.db, threadId)?.environmentId).toBe(
      f.originEnvironment.id,
    );
  });
});

it("keeps a return when the provider starts another turn during preparation", async () => {
  await withTestHarness(async (h) => {
    const f = await scheduleReturn(h);
    const { threadId, world } = f;
    const turnId = "provider-continuation";

    const executing = executePendingTemporaryCopyReturnIfPresent(
      h.deps,
      threadId,
      {
        ...ready,
        agentReady: async () => {
          await postDaemonEvents(world, [
            {
              threadId,
              event: {
                threadId,
                providerThreadId: "worker-session",
                type: "turn/started",
                scope: turnScope(turnId),
              },
            },
          ]);

          return true;
        },
      },
    );

    expect(await executing).toBe(false);
    expect(getThread(h.db, threadId)?.status).toBe("active");
    expect(
      getThreadPluginMetadata(h.db, threadId, "environment-temporary-copy")
        .metadata.pendingReturn,
    ).toMatchObject({ continuePrompt: "Check on origin" });
    expect(
      listEvents(h.db, { threadId }).filter(
        (e) =>
          e.type === "system/operation" && e.data.includes("Could not return"),
      ),
    ).toEqual([]);
    expect(f.removeCopy).not.toHaveBeenCalled();
    expect(listQueuedThreadMessages(h.db, threadId)).toHaveLength(0);

    const dispatch = vi
      .spyOn(h.deps.lifecycleDedupers.queuedMessageDispatch, "run")
      .mockResolvedValue(undefined);

    await endTurn(world, { threadId, turnId }, "completed");
    await vi.waitFor(() =>
      expect(getThread(h.db, threadId)?.status).toBe("idle"),
    );

    const resume = executePendingTemporaryCopyReturnIfPresent(
      h.deps,
      threadId,
      ready,
    );

    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    expect(await resume).toBe(true);
    dispatch.mockRestore();
    expect(getThread(h.db, threadId)?.environmentId).toBe(
      f.originEnvironment.id,
    );
    expect(listQueuedThreadMessages(h.db, threadId)).toMatchObject([
      { content: expect.stringContaining("Check on origin") },
    ]);
  });
});

it("commits one pinned follow-up before acknowledging the move or cleaning the copy", async () => {
  await withTestHarness(async (h) => {
    const f = await scheduleReturn(h);
    const { threadId } = f;

    const snapshot = () => ({
      environment: getThread(h.db, threadId)?.environmentId,
      pending: getThreadPluginMetadata(
        h.db,
        threadId,
        "environment-temporary-copy",
      ).metadata.pendingReturn,
      pin: getThreadPluginMetadata(h.db, threadId, "concurrency-limit").metadata
        .returnedMessageId,
      messages: listQueuedThreadMessages(h.db, threadId).map((row) => row.id),
    });

    f.removeCopy.mockImplementationOnce(snapshot);

    const move = () =>
      executePendingTemporaryCopyReturnIfPresent(h.deps, threadId, ready);

    const request = move();
    expect(acquireThreadContinuationAdmission(threadId)).toBeNull();
    expect(await move()).toBe(false);
    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    expect(await request).toBe(true);
    const [queued] = listQueuedThreadMessages(h.db, threadId);
    expect(queued?.content).toContain("Check on origin");
    expect(f.removeCopy.mock.results[0]?.value).toEqual({
      environment: f.originEnvironment.id,
      pending: undefined,
      pin: queued?.id,
      messages: [queued?.id],
    });
    expect(await move()).toBe(false);
    expect(await move()).toBe(false);
    expect(snapshot()).toEqual(f.removeCopy.mock.results[0]?.value);

    const dispatch = () =>
      runQueuedMessageDispatch(h.deps, { kind: "thread-ready", threadId });

    await dispatch();

    const start = await waitForQueuedCommand(
      h,
      (q) => q.command.type === "thread.start",
      4000,
    );

    expect(start.row.hostId).toBe(ORIGIN);
    expect(start.command).toMatchObject({
      threadId,
      input: expect.arrayContaining([
        expect.objectContaining({ text: "Check on origin" }),
      ]),
    });
    await dispatch();
    await dispatch();
    expect(
      listEvents(h.db, { threadId }).filter(
        (event) =>
          event.type === "client/turn/requested" &&
          event.environmentId === f.originEnvironment.id,
      ),
    ).toHaveLength(1);
    await reportQueuedCommandSuccess(h, start, {
      providerThreadId: "origin-session",
    });
  });
});

it("keeps a suspended chat on the worker for its automatic wake", async () => {
  await withTestHarness(async (h) => {
    const f = setupTemporaryCopy(h, { includeLocalEdits: false });
    suspend(h, f, f.session.id, f.copyEnvironment.id);
    expect(await maybeAutoReturnOverflowCopy(h.deps, f.thread.id, ready)).toBe(
      false,
    );
    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.copyEnvironment.id,
    );
    expect(f.removeCopy).not.toHaveBeenCalled();
  });
});

it("refuses manual moves and returns while a chat is waiting for its wake", async () => {
  await withTestHarness(async (h) => {
    const f = setupTemporaryCopy(h, { includeLocalEdits: false });
    const owner = { threadId: f.thread.id, ownerUserId: LOCAL_OWNER_USER_ID };
    suspend(h, f, f.session.id, f.copyEnvironment.id);
    expect(getExplicitClaim(h.db, f.thread.id)).toBeNull();

    const conflict = { status: 409, body: { code: "placement_refused" } };
    await expect(listIdleMachines(h.deps, owner)).rejects.toMatchObject(
      conflict,
    );

    const refused = expect(
      requestTemporaryCopyReturn(h.deps, owner, ready),
    ).rejects.toMatchObject(conflict);

    await f.respondWorkspaceStatus(false);
    await refused;

    expect(getOpenExplicitWait(h.db, f.thread.id)?.explicitPhase).toBe(
      "waiting",
    );
    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.copyEnvironment.id,
    );
    expect(h.db.select().from(threadIdleMoves).all()).toHaveLength(0);
    expect(f.removeCopy).not.toHaveBeenCalled();
  });
});

it("starts a returned chat once with its history, wait context and queued owner reply", async () => {
  await withTestHarness(async (h) => {
    const f = setupTemporaryCopy(h, { includeLocalEdits: false });
    const threadId = f.thread.id;

    const returning = requestTemporaryCopyReturn(
      h.deps,
      {
        threadId,
        ownerUserId: LOCAL_OWNER_USER_ID,
      },
      ready,
    );

    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    expect(await returning).toMatchObject({ status: "returned" });

    const world = suspend(h, f, f.originSession.id, f.originEnvironment.id);

    seedQueuedMessage(h.deps, {
      threadId,
      content: [{ type: "text", text: "Change direction", mentions: [] }],
    });

    const dispatch = () =>
      runQueuedMessageDispatch(h.deps, { kind: "thread-ready", threadId });

    await dispatch();
    expect(listQueuedThreadMessages(h.db, threadId)).toEqual([]);

    const start = await waitForQueuedCommand(
      h,
      (q) => q.command.type === "thread.start",
      4000,
    );

    expect(start.row.hostId).toBe(ORIGIN);
    expect(start.command).toMatchObject({
      threadId,
      input: [
        { text: expect.stringContaining("User message 1") },
        {
          text: expect.stringContaining("Finish the report"),
          visibility: "agent-only",
        },
        { text: "Change direction" },
      ],
    });
    expect(getExplicitClaim(h.db, threadId)).toMatchObject({
      kind: "owner",
      delivery: "sent",
    });
    expect(pendingIdleHistory(h.db, threadId)).not.toBeNull();
    await dispatch();
    await dispatch();
    expect(
      listEvents(h.db, { threadId }).filter(
        (e) =>
          e.type === "client/turn/requested" &&
          e.environmentId === f.originEnvironment.id,
      ),
    ).toHaveLength(1);

    if (start.command.type !== "thread.start") throw new Error("Missing start");

    const providerThreadId = "origin-session";

    const turn = {
      threadId,
      providerThreadId,
      scope: turnScope("first-at-origin"),
    };

    await reportQueuedCommandSuccess(h, start, { providerThreadId });
    await postDaemonEvents(world, [
      { threadId, event: { ...turn, type: "turn/started" } },
      {
        threadId,
        event: {
          ...turn,
          type: "turn/input/accepted",
          clientRequestId: start.command.requestId,
        },
      },
    ]);
    expect(getExplicitClaim(h.db, threadId)).toBeNull();
    expect(pendingIdleHistory(h.db, threadId)).toBeNull();
  });
});

it("auto-returns an idle, clean, unpinned overflowed temporary copy when origin is healthy without pinning it", async () => {
  await withTestHarness(async (h) => {
    const f = setupTemporaryCopy(h, { includeLocalEdits: false });

    expect(isOriginHealthyForAutoReturn(h.deps, ORIGIN, WORKER)).toBe(true);
    const sweep = runAutoReturnOverflowCopiesSweep(h.deps, ready);
    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    await sweep;

    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.originEnvironment.id,
    );
    expect(
      getThreadPluginMetadata(h.db, f.thread.id, "concurrency-limit").metadata
        .machinePinned,
    ).toBeUndefined();
    expect(f.removeCopy).toHaveBeenCalledTimes(1);

    const ops = listEvents(h.db, { threadId: f.thread.id }).filter(
      (event) => event.type === "system/operation",
    );

    expect(ops.at(-1)?.data).toContain(
      "Returned to Origin after overflow cleared.",
    );
  });
});

async function setupPreviewReturn(
  h: TestAppHarness,
  content: Buffer,
  file = "system-messages.html",
) {
  const f = setupTemporaryCopy(h, {
    includeLocalEdits: false,
    originName: "Mac Pro",
    assistantMessage: `::inline-vis{source="thread-storage" file="${file}"}`,
  });

  const root = await realpath(h.config.dataDir);
  const daemon = new URL("../../../host-daemon/src/", import.meta.url);
  const readModule = fileURLToPath(new URL("workspace-read-rpc.ts", daemon));

  const mutationModule = fileURLToPath(
    new URL("workspace-mutation-rpc.ts", daemon),
  );

  const [{ executeReadonlyFilesystemCommand }, { executeFilesystemMutation }] =
    await Promise.all([
      import(/* @vite-ignore */ readModule),
      import(/* @vite-ignore */ mutationModule),
    ]);

  async function connect(session: typeof f.session) {
    const dataDir = join(root, session.hostId);
    await mkdir(dataDir);
    h.db
      .update(hostDaemonSessions)
      .set({ dataDir })
      .where(eq(hostDaemonSessions.id, session.id))
      .run();

    registerTestHostRpcCapture(h.deps, {
      hostId: session.hostId,
      sessionId: session.id,
      onQueued(q) {
        const { command } = q;

        if (command.type === "workspace.status") {
          void f.respondWorkspaceStatus(false, q);

          return;
        }

        if (
          command.type !== "host.read_file_relative" &&
          command.type !== "host.read_file_chunk" &&
          command.type !== "host.mkdir" &&
          command.type !== "host.write_file"
        )
          throw new Error("Unexpected preview command " + command.type);

        const target =
          command.type === "host.read_file_relative"
            ? join(command.rootPath, command.path)
            : command.path;

        expect(isPathWithinDirectory(dataDir, target)).toBe(true);

        const result: Promise<HostDaemonRpcResultForCommand> =
          command.type === "host.mkdir" || command.type === "host.write_file"
            ? executeFilesystemMutation(command, { dataDir })
            : executeReadonlyFilesystemCommand(command);

        void result.then(
          (value) => reportQueuedCommandSuccess(h, q, value),
          (error: NodeJS.ErrnoException) =>
            reportQueuedCommandError(h, q, {
              errorCode: error.code ?? "fixture_failure",
              errorMessage: error.message,
            }),
        );
      },
    });

    return join(dataDir, "thread-storage", f.thread.id, file);
  }

  const workerFile = await connect(f.session);
  const macFile = await connect(f.originSession);
  await mkdir(dirname(workerFile), { recursive: true });
  await writeFile(workerFile, content);

  return { ...f, workerFile, macFile };
}

it("serves the worker's inline preview after automatic return to Mac Pro", async () => {
  await withTestHarness(async (h) => {
    const html = Buffer.from("<!doctype html><h1>System messages ✓</h1>\r\n");
    const f = await setupPreviewReturn(h, html);

    await runAutoReturnOverflowCopiesSweep(h.deps, ready);

    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.originEnvironment.id,
    );
    expect(f.removeCopy).toHaveBeenCalledTimes(1);
    expect(await readFile(f.macFile)).toEqual(html);

    const response = await h.app.request(
      `/api/v1/threads/${f.thread.id}/thread-storage/files/system-messages.html`,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/html");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(html);
  });
});

it("moves Markdown images relative to the document but leaves code examples behind", async () => {
  await withTestHarness(async (h) => {
    const content = Buffer.from(
      "![chart][result]\n\n[result]: chart%201.svg\n\n`![sample](skip.svg)`",
    );

    const f = await setupPreviewReturn(h, content, "reports/update.md");
    await writeFile(join(dirname(f.workerFile), "chart 1.svg"), "<svg/>");
    await writeFile(join(dirname(f.workerFile), "skip.svg"), "example");
    await runAutoReturnOverflowCopiesSweep(h.deps, ready);
    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.originEnvironment.id,
    );
    expect(await readFile(f.macFile)).toEqual(content);
    expect(
      await readFile(join(dirname(f.macFile), "chart 1.svg"), "utf8"),
    ).toEqual("<svg/>");
    await expect(
      readFile(join(dirname(f.macFile), "skip.svg")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});

it("resumes a partial preview transfer through nested CSS without copying unrelated files", async () => {
  await withTestHarness(async (h) => {
    const html = Buffer.from('<link rel="stylesheet" href="art/page.css">');
    const f = await setupPreviewReturn(h, html);
    const from = dirname(f.workerFile);
    const to = dirname(f.macFile);
    await mkdir(to, { recursive: true });
    await writeFile(f.macFile, html);
    await mkdir(join(from, "art"));
    await writeFile(
      join(from, "art", "page.css"),
      "html{background:url('../badge.png')}",
    );
    const badge = Buffer.from([137, 80, 78, 71, 0, 255]);
    await writeFile(join(from, "badge.png"), badge);
    await writeFile(join(from, "other.html"), "Unrelated");
    await runAutoReturnOverflowCopiesSweep(h.deps, ready);
    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.originEnvironment.id,
    );
    expect(await readFile(f.macFile)).toEqual(html);
    expect(await readFile(join(to, "badge.png"))).toEqual(badge);
    expect(await readFile(join(to, "art", "page.css"), "utf8")).toContain(
      "badge.png",
    );
    await expect(readFile(join(to, "other.html"))).rejects.toMatchObject({
      code: "ENOENT",
    });
  });
});

it("keeps the chat on the worker when Mac Pro has a different inline preview at the same path", async () => {
  await withTestHarness(async (h) => {
    const html = Buffer.from("<h1>Worker</h1>");
    const f = await setupPreviewReturn(h, html);
    await mkdir(dirname(f.macFile), { recursive: true });
    await writeFile(f.macFile, "<h1>Mac Pro</h1>");

    await runAutoReturnOverflowCopiesSweep(h.deps, ready);

    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.copyEnvironment.id,
    );
    expect(f.removeCopy).not.toHaveBeenCalled();
    expect(await readFile(f.workerFile)).toEqual(html);
    expect(await readFile(f.macFile, "utf8")).toBe("<h1>Mac Pro</h1>");
  });
});

it("keeps dirty, pinned, or unhealthy-origin overflow copies on the worker without recording failed moves", async () => {
  await withTestHarness(async (h) => {
    const dirty = setupTemporaryCopy(h, { includeLocalEdits: false });

    const dirtyAttempt = maybeAutoReturnOverflowCopy(
      h.deps,
      dirty.thread.id,
      ready,
    );

    await dirty.respondWorkspaceStatus(true);
    expect(await dirtyAttempt).toBe(false);
    expect(getThread(h.db, dirty.thread.id)?.environmentId).toBe(
      dirty.copyEnvironment.id,
    );
    expect(h.db.select().from(threadIdleMoves).all()).toHaveLength(0);
    expect(
      await maybeAutoReturnOverflowCopy(h.deps, dirty.thread.id, ready),
    ).toBe(false);
    expect(dirty.removeCopy).not.toHaveBeenCalled();

    patchThreadPluginMetadata(h.db, {
      threadId: dirty.thread.id,
      pluginId: "concurrency-limit",
      set: { machinePinned: true },
      remove: [],
    });
    expect(
      await maybeAutoReturnOverflowCopy(h.deps, dirty.thread.id, ready),
    ).toBe(false);

    patchThreadPluginMetadata(h.db, {
      threadId: dirty.thread.id,
      pluginId: "concurrency-limit",
      set: { machinePinned: false },
      remove: [],
    });
    h.hub.machineHealth.ping(
      ORIGIN,
      metrics({ memoryPressureLevel: "warning" }),
    );
    expect(
      await maybeAutoReturnOverflowCopy(h.deps, dirty.thread.id, ready),
    ).toBe(false);
  });
});

it("keeps a scheduled return pending until the idle chat's wait clears, then queues its continuation once", async () => {
  await withTestHarness(async (h) => {
    const f = setupTemporaryCopy(h, {
      status: "active",
      includeLocalEdits: false,
    });

    const dirtyReq = requestTemporaryCopyReturn(
      h.deps,
      {
        threadId: f.thread.id,
        ownerUserId: LOCAL_OWNER_USER_ID,
        continuePrompt: "Run checks on origin",
      },
      ready,
    );

    const dirtyAssertion = expect(dirtyReq).rejects.toThrow(
      /Commit or discard local edits/u,
    );

    await f.respondWorkspaceStatus(true);
    await dirtyAssertion;

    const scheduleReq = requestTemporaryCopyReturn(
      h.deps,
      {
        threadId: f.thread.id,
        ownerUserId: LOCAL_OWNER_USER_ID,
        continuePrompt: "Run checks on origin",
      },
      ready,
    );

    await f.respondWorkspaceStatus(false);
    expect(await scheduleReq).toEqual({
      status: "scheduled",
      originHostId: ORIGIN,
      originHostName: "Origin",
    });

    expect(
      await executePendingTemporaryCopyReturnIfPresent(
        h.deps,
        f.thread.id,
        ready,
      ),
    ).toBe(false);

    h.db
      .update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, f.thread.id))
      .run();

    suspend(h, f, f.session.id, f.copyEnvironment.id);
    expect(
      await executePendingTemporaryCopyReturnIfPresent(
        h.deps,
        f.thread.id,
        ready,
      ),
    ).toBe(false);
    expect(
      getThreadPluginMetadata(h.db, f.thread.id, "environment-temporary-copy")
        .metadata.pendingReturn,
    ).toMatchObject({ continuePrompt: "Run checks on origin" });
    expect(h.db.select().from(threadIdleMoves).all()).toHaveLength(0);
    expect(listQueuedThreadMessages(h.db, f.thread.id)).toHaveLength(0);
    expect(f.removeCopy).not.toHaveBeenCalled();

    cancelExplicitWaitForStop(h.db, { threadId: f.thread.id, now: Date.now() });

    const dispatch = vi
      .spyOn(h.deps.lifecycleDedupers.queuedMessageDispatch, "run")
      .mockResolvedValueOnce(undefined);

    await runAutoReturnOverflowCopiesSweep(h.deps, ready);
    await vi.waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith(f.thread.id, expect.any(Function)),
    );
    dispatch.mockRestore();
    expect(f.removeCopy).not.toHaveBeenCalled();

    const executing = executePendingTemporaryCopyReturnIfPresent(
      h.deps,
      f.thread.id,
      ready,
    );

    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    expect(await executing).toBe(true);

    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.originEnvironment.id,
    );
    expect(
      getThreadPluginMetadata(h.db, f.thread.id, "environment-temporary-copy")
        .metadata.pendingReturn,
    ).toBeUndefined();
    expect(
      getThreadPluginMetadata(h.db, f.thread.id, "concurrency-limit").metadata
        .machinePinned,
    ).toBeUndefined();

    const queued = listQueuedThreadMessages(h.db, f.thread.id);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.content).toContain("Run checks on origin");
    expect(
      getThreadPluginMetadata(h.db, f.thread.id, "concurrency-limit").metadata
        .returnedMessageId,
    ).toBe(queued[0]?.id);
  });
});

it("immediately returns an idle temporary copy and enqueues its optional continuation", async () => {
  await withTestHarness(async (h) => {
    const f = setupTemporaryCopy(h, {
      status: "idle",
      includeLocalEdits: false,
    });

    const req = requestTemporaryCopyReturn(
      h.deps,
      {
        threadId: f.thread.id,
        ownerUserId: LOCAL_OWNER_USER_ID,
        continuePrompt: "Resume on origin",
      },
      ready,
    );

    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    await f.respondWorkspaceStatus(false);
    const result = await req;

    expect(result).toMatchObject({
      status: "returned",
      originHostId: ORIGIN,
      originHostName: "Origin",
      queuedMessageId: expect.any(String),
    });

    if (result.status !== "returned" || !result.queuedMessageId) {
      throw new Error("Expected returned status with queuedMessageId");
    }

    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.originEnvironment.id,
    );
    expect(
      getThreadPluginMetadata(h.db, f.thread.id, "concurrency-limit").metadata
        .machinePinned,
    ).toBeUndefined();
    const queuedRow = getQueuedThreadMessage(h.db, result.queuedMessageId);

    const dispatchedTurn = listEvents(h.db, { threadId: f.thread.id }).find(
      (event) =>
        event.type === "client/turn/requested" &&
        event.environmentId === f.originEnvironment.id &&
        event.data.includes("Resume on origin"),
    );

    expect(
      queuedRow?.content.includes("Resume on origin") === true ||
        dispatchedTurn !== undefined,
    ).toBe(true);
    expect(
      getThreadPluginMetadata(h.db, f.thread.id, "concurrency-limit").metadata
        .returnedMessageId,
    ).toBe(result.queuedMessageId);
  });
});

it("clears pendingReturn and records a failed operation event if the copy turns dirty before idle", async () => {
  await withTestHarness(async (h) => {
    const f = setupTemporaryCopy(h, {
      status: "active",
      includeLocalEdits: false,
    });

    const scheduleReq = requestTemporaryCopyReturn(
      h.deps,
      { threadId: f.thread.id, ownerUserId: LOCAL_OWNER_USER_ID },
      ready,
    );

    await f.respondWorkspaceStatus(false);
    expect(await scheduleReq).toMatchObject({ status: "scheduled" });

    h.db
      .update(threads)
      .set({ status: "idle" })
      .where(eq(threads.id, f.thread.id))
      .run();

    const executing = executePendingTemporaryCopyReturnIfPresent(
      h.deps,
      f.thread.id,
      ready,
    );

    await f.respondWorkspaceStatus(true);
    expect(await executing).toBe(false);
    expect(getThread(h.db, f.thread.id)?.environmentId).toBe(
      f.copyEnvironment.id,
    );
    expect(
      getThreadPluginMetadata(h.db, f.thread.id, "environment-temporary-copy")
        .metadata.pendingReturn,
    ).toBeUndefined();

    const ops = listEvents(h.db, { threadId: f.thread.id }).filter(
      (event) => event.type === "system/operation",
    );

    expect(ops.at(-1)?.data).toContain("Could not return to Origin");
  });
});
