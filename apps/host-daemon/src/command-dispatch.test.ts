import fs from "node:fs/promises";
import path from "node:path";
import type { AgentRuntime, AgentRuntimeOptions } from "@omnyo/agent-runtime";
import { turnScope } from "@omnyo/domain";
import type {
  HostDaemonInjectedSkillSource,
  ProviderCliInstallEvent,
  ProviderCliStatus,
} from "@omnyo/host-daemon-contract";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dispatchCommand,
  dispatchOnlineRpcCommand,
} from "./command-dispatch.js";
import {
  DISPATCH_TEST_BRIDGE_LAUNCH,
  dispatchTestRuntimeBridgeLaunch,
  createFakeWorkspace,
  createThreadStartCommand as createBaseThreadStartCommand,
  createTurnSubmitCommand as createBaseTurnSubmitCommand,
  makeDispatchOptions,
} from "../test/command/dispatch-helpers.js";
import { createTempDirRegistry } from "../test/helpers/daemon-harness.js";
import type {
  CommandDispatchOptions,
  CommandOf,
} from "./command-dispatch-support.js";
import { PROVIDER_INSTALLATION_GATE_TTL_MS } from "./provider-installation-gate.js";
import { RuntimeManager } from "./runtime-manager.js";
import {
  createFixture as createServerMoveFixture,
  registerServerMoveFixtureCleanup,
} from "../test/server-move/test-fixture.js";
import { stageInjectedSkillSources } from "./injected-skills.js";

const WORKSPACE_PATH = "/tmp/omnyo-command-dispatch-test";

const tempDirRegistry = createTempDirRegistry("omnyo-command-dispatch-");

const makeTempDir = (prefix?: string) => tempDirRegistry.make(prefix);

afterEach(() => tempDirRegistry.cleanup());

registerServerMoveFixtureCleanup();

async function createUpdateAdmission() {
  return (await createServerMoveFixture()).createService({
    getRuntimeUpdateActivity: () => ({
      commands: 0,
      runtimes: 0,
      terminals: 0,
      pluginHosts: 0,
      interactions: 0,
    }),
  });
}

function createWorkspace(workspacePath = WORKSPACE_PATH) {
  return createFakeWorkspace(workspacePath).workspace;
}

function dispatchOpts(
  runtimeManager: RuntimeManager,
  overrides: Omit<Partial<CommandDispatchOptions>, "runtimeManager"> = {},
): CommandDispatchOptions {
  return makeDispatchOptions({
    dataDir: "/tmp/omnyo-data",
    eventSink: { emit: vi.fn(), flush: vi.fn(async () => undefined) },
    threadStorageRootPath: "/tmp/omnyo-thread-storage",
    runtimeManager,
    ...overrides,
  });
}

function makeManager(
  runtime: FakeDispatchRuntime = createRuntime(),
  provisionWorkspace: NonNullable<
    ConstructorParameters<typeof RuntimeManager>[0]
  >["provisionWorkspace"] = async () => createWorkspace(),
) {
  const manager = new RuntimeManager({
    createRuntime: () => runtime,
    provisionWorkspace,
  });

  return { manager, runtime };
}

function createThreadStartCmd(
  overrides: Partial<CommandOf<"thread.start">> = {},
): CommandOf<"thread.start"> {
  return createBaseThreadStartCommand({
    workspaceContext: { workspacePath: WORKSPACE_PATH },
    projectId: "proj_1",
    providerId: "codex",
    instructions: "Be concise.",
    ...overrides,
  });
}

function createGoalClearCmd(
  overrides: Partial<CommandOf<"thread.goal.clear">> = {},
): CommandOf<"thread.goal.clear"> {
  const start = createThreadStartCmd();

  return {
    bridgeLaunch: start.bridgeLaunch,
    type: "thread.goal.clear",
    environmentId: start.environmentId,
    threadId: start.threadId,
    options: start.options,
    resumeContext: {
      bridgeLaunch: start.bridgeLaunch,
      workspaceContext: { workspacePath: WORKSPACE_PATH },
      projectId: "proj_1",
      providerId: "codex",
      providerThreadId: "provider-thread-1",
      instructions: "Be concise.",
      dynamicTools: [],
      contributedEnv: [],
      injectedSkillSources: [],
      instructionMode: "append",
    },
    ...overrides,
  };
}

function createTurnSubmitCommand(
  target: CommandOf<"turn.submit">["target"],
): CommandOf<"turn.submit"> {
  return createBaseTurnSubmitCommand({
    requestId: "creq_turn_submit",
    target,
    resumeContext: {
      bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      workspaceContext: { workspacePath: WORKSPACE_PATH },
      projectId: "proj_1",
      providerId: "codex",
      providerThreadId: "provider-thread-1",
      instructions: "Be concise.",
      dynamicTools: [],
      contributedEnv: [],
      injectedSkillSources: [],
      instructionMode: "append",
    },
  });
}

interface FakeDispatchRuntime extends AgentRuntime {
  setActiveTurn: (threadId: string, turnId: string) => void;
  setIdle: (threadId: string) => void;
}

function createRuntime(): FakeDispatchRuntime {
  const activeTurnsByThreadId = new Map<string, string>();
  const hostedThreadIds = new Set<string>();

  return {
    ensureProvider: vi.fn(async () => undefined),
    startThread: vi.fn(async (args: { threadId: string }) => {
      hostedThreadIds.add(args.threadId);

      return { providerThreadId: "provider-thread-1" };
    }),
    prepareThreadRewind: vi.fn(async () => ({
      providerThreadId: "provider-thread-rewind-1",
    })),
    discardThreadRewind: vi.fn(async () => undefined),
    resumeThread: vi.fn(async (args: { threadId: string }) => {
      hostedThreadIds.add(args.threadId);

      return { providerThreadId: "provider-thread-1" };
    }),
    runTurn: vi.fn(async () => ({ status: "started" as const })),
    steerTurn: vi.fn(async () => ({ status: "steered" as const })),
    stopThread: vi.fn(async (args: { threadId: string }) => {
      activeTurnsByThreadId.delete(args.threadId);
      hostedThreadIds.delete(args.threadId);

      return { providerCheckpointId: null };
    }),
    setThreadSpeed: vi.fn(async () => undefined),
    clearThreadGoal: vi.fn(async () => ({ cleared: true })),
    renameThread: vi.fn(async () => undefined),
    archiveThread: vi.fn(async () => undefined),
    unarchiveThread: vi.fn(async () => undefined),
    listModels: vi.fn(async () => ({
      models: [],
      selectedOnlyModels: [],
    })),
    providerHealth: vi.fn(async () => ({ supported: false as const })),
    providerUsage: vi.fn(async () => ({ supported: false as const })),
    providerInstallationStatus: vi.fn(async () => {
      throw new Error("Unexpected provider installation status call");
    }),
    providerInstallationRun: vi.fn(async () => {
      throw new Error("Unexpected provider installation run call");
    }),
    listRunningProviders: vi.fn(() => ["fake"]),
    getActiveTurnId: (threadId) => activeTurnsByThreadId.get(threadId) ?? null,
    waitForActiveTurn: vi.fn(
      async (threadId: string) => activeTurnsByThreadId.get(threadId) ?? null,
    ),
    getProviderSession: (threadId) =>
      hostedThreadIds.has(threadId)
        ? { providerId: "fake", providerThreadId: "provider-thread-1" }
        : null,
    reapIdleProviderSessions: vi.fn(async () => ({
      reapedSessions: [],
      retainedSessions: [],
    })),
    hasThread: (threadId) => hostedThreadIds.has(threadId),
    getLiveThreadIds: vi.fn(() => [...activeTurnsByThreadId.keys()]),
    hasOpenBackgroundWork: () => false,
    listOpenBackgroundWork: () => [],
    reconfigureSkillRoots: vi.fn(async () => ({
      appliedToEveryProvider: false,
    })),
    updateAdditionalWorkspaceWriteRoots: vi.fn(),
    shutdown: vi.fn(async () => undefined),
    setActiveTurn: (threadId, turnId) => {
      hostedThreadIds.add(threadId);
      activeTurnsByThreadId.set(threadId, turnId);
    },
    setIdle: (threadId: string) => {
      hostedThreadIds.add(threadId);
      activeTurnsByThreadId.delete(threadId);
    },
  };
}

async function writeInjectedSkillSource(args: {
  dataDir: string;
  token: string;
}): Promise<HostDaemonInjectedSkillSource> {
  const sourceRootPath = path.join(args.dataDir, "skills", "release-notes");
  await fs.mkdir(sourceRootPath, { recursive: true });
  await fs.writeFile(
    path.join(sourceRootPath, "SKILL.md"),
    [
      "---",
      "name: release-notes",
      "description: Use release-notes when command dispatch tests run.",
      "---",
      "",
      args.token,
      "",
    ].join("\n"),
    "utf8",
  );

  return {
    kind: "workspace-path",
    sourceType: "project",
    name: "release-notes",
    description: "Use release-notes when command dispatch tests run.",
    sourceRootPath,
    skillFilePath: path.join(sourceRootPath, "SKILL.md"),
  };
}

async function setupBusySkillCatalogEnvironment(args: {
  activeThreadId: string;
}) {
  const dataDir = await makeTempDir("omnyo-command-dispatch-skills-");

  const source = await writeInjectedSkillSource({
    dataDir,
    token: "first-token",
  });

  const runtime = createRuntime();
  const createRuntimeSpy = vi.fn(() => runtime);

  const manager = new RuntimeManager({
    dataDir,
    createRuntime: createRuntimeSpy,
    provisionWorkspace: async () => createWorkspace(),
  });

  const entry = await manager.ensureEnvironment({
    environmentId: "env-1",
    injectedSkillSources: [source],
    workspacePath: WORKSPACE_PATH,
  });

  runtime.setActiveTurn(args.activeThreadId, "turn-busy-1");
  await writeInjectedSkillSource({ dataDir, token: "second-token" });

  return {
    createRuntimeSpy,
    dataDir,
    manager,
    originalCatalogHash: entry.skillCatalogHash,
    runtime,
    source,
  };
}

function createProviderCliInstallEventStream(
  events: readonly ProviderCliInstallEvent[],
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      }

      controller.close();
    },
  });
}

function claudeCodeStatus(args: {
  currentVersion: string;
  latestVersion: string | null;
}): ProviderCliStatus {
  return {
    displayName: "Claude Code",
    executableName: "claude",
    executablePath: "/Users/me/.local/bin/claude",
    installed: true,
    installSource: "external",
    currentVersion: args.currentVersion,
    latestVersion: args.latestVersion,
    minimumSupportedVersion: null,
    npmPackageName: "@anthropic-ai/claude-code",
    npmGlobalPackageVersion: null,
    installAction: {
      kind: "update",
      label: "Update",
      command: "claude update",
    },
    needsUpdate:
      args.latestVersion === null || args.currentVersion !== args.latestVersion,
    versionUnsupported: false,
  };
}

function supportedCodexInstallationStatus(): ProviderCliStatus {
  return {
    displayName: "Codex",
    executableName: "codex",
    executablePath: "/usr/local/bin/codex",
    installed: true,
    installSource: "npmGlobal",
    currentVersion: "0.146.0",
    latestVersion: null,
    minimumSupportedVersion: "0.136.0",
    npmPackageName: "@openai/codex",
    npmGlobalPackageVersion: "0.146.0",
    installAction: null,
    needsUpdate: false,
    versionUnsupported: false,
  };
}

function createInstallationGatedThreadStart(
  threadId: string,
  environmentId = "env-1",
): CommandOf<"thread.start"> {
  return createThreadStartCmd({
    bridgeLaunch: {
      ...DISPATCH_TEST_BRIDGE_LAUNCH,
      capabilities: {
        ...DISPATCH_TEST_BRIDGE_LAUNCH.capabilities,
        providerInstallation: true,
      },
    },
    environmentId,
    threadId,
    requestId: `creq_${threadId}`,
  });
}

async function runSuccessfulClaudeCodeUpdateVerification(args: {
  before: ProviderCliStatus;
  after: ProviderCliStatus;
}) {
  const dataDir = await makeTempDir("omnyo-command-dispatch-provider-cli-");
  const { manager } = makeManager(createRuntime());
  const providerInstallationStatus = vi.fn().mockResolvedValueOnce(args.after);

  const events: ProviderCliInstallEvent[] = [
    {
      type: "started",
      provider: "claude-code",
      command: "claude update",
    },
    {
      type: "completed",
      provider: "claude-code",
      exitCode: 0,
      signal: null,
      success: true,
    },
  ];

  const result = await dispatchOnlineRpcCommand(
    {
      type: "provider.installation.run",
      bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      providerId: "claude-code",
      action: "update",
    },
    dispatchOpts(manager, {
      dataDir,
      providerInstallationStatus,
      providerInstallationRun: async () => ({
        available: true,
        command: {
          command: "claude",
          args: ["update"],
          displayCommand: "claude update",
        },
        verification:
          args.before.latestVersion === null
            ? {
                kind: "version_changed",
                previousVersion: args.before.currentVersion ?? "unknown",
              }
            : {
                kind: "version_at_least",
                version: args.before.latestVersion,
              },
      }),
      serverMove: await createUpdateAdmission(),
      streamProviderInstallation: () =>
        createProviderCliInstallEventStream(events),
    }),
  );

  return { events, providerInstallationStatus, result };
}

describe("dispatchCommand", () => {
  it("delivers an edit advisory through an ordinary turn without starting extra turns or mutating the user input", async () => {
    const runtime = createRuntime();
    const create = vi.fn((_options: AgentRuntimeOptions) => runtime);

    const manager = new RuntimeManager({
      createRuntime: create,
      provisionWorkspace: async () => createWorkspace(),
    });

    const options = dispatchOpts(manager);

    for (const threadId of ["thread-1", "thread-2"]) {
      await dispatchCommand(createThreadStartCmd({ threadId }), options);

      const event = {
        threadId,
        providerThreadId: "provider",
        scope: turnScope(threadId),
      };

      const emit = create.mock.calls.at(-1)![0].onEvent;
      emit({ ...event, type: "turn/started" });
      emit({
        ...event,
        type: "item/completed",
        item: {
          type: "fileChange",
          id: "edit",
          approvalStatus: null,
          status: "completed",
          changes: [
            {
              path: "file.ts",
              kind: "update",
              diff: "@@ -1 +1 @@\n-old\n+" + threadId + "\n",
            },
          ],
        },
      });
    }

    expect(runtime.runTurn).not.toHaveBeenCalled();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
    const command = createTurnSubmitCommand({ mode: "start" });
    const original = structuredClone(command.input);
    await dispatchCommand(command, options);
    expect(runtime.runTurn).toHaveBeenCalledTimes(1);
    expect(runtime.runTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        input: [
          ...original,
          expect.objectContaining({
            visibility: "agent-only",
            text: expect.stringContaining("file.ts"),
          }),
        ],
        instructions: "Be concise.",
      }),
    );
    expect(command.input).toEqual(original);
  });

  it("steers an auto submit when the active turn appears after the server snapshot", async () => {
    const { manager, runtime } = makeManager();

    await manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: WORKSPACE_PATH,
    });
    runtime.setIdle("thread-1");
    vi.mocked(runtime.getLiveThreadIds).mockReturnValueOnce(["thread-1"]);
    vi.mocked(runtime.waitForActiveTurn).mockImplementationOnce(
      async (threadId) => {
        runtime.setActiveTurn(threadId, "turn-starting");

        return "turn-starting";
      },
    );

    const result = await dispatchCommand(
      createTurnSubmitCommand({ mode: "auto", expectedTurnId: null }),
      dispatchOpts(manager),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(runtime.waitForActiveTurn).toHaveBeenCalledWith("thread-1", {
      timeoutMs: 5_000,
    });
    expect(runtime.steerTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        clientRequestId: "creq_turn_submit",
        expectedTurnId: "turn-starting",
        threadId: "thread-1",
      }),
    );
    expect(runtime.runTurn).not.toHaveBeenCalled();
  });

  it("rebases auto input onto the daemon's newer active turn", async () => {
    const { manager, runtime } = makeManager();

    await manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: WORKSPACE_PATH,
    });
    runtime.setActiveTurn("thread-1", "turn-new");

    const result = await dispatchCommand(
      createTurnSubmitCommand({
        mode: "auto",
        expectedTurnId: "turn-old",
      }),
      dispatchOpts(manager),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(runtime.steerTurn).toHaveBeenCalledWith(
      expect.objectContaining({ expectedTurnId: "turn-new" }),
    );
    expect(runtime.runTurn).not.toHaveBeenCalled();
  });

  it("starts auto input immediately when the prior turn already completed", async () => {
    const { manager, runtime } = makeManager();

    await manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: WORKSPACE_PATH,
    });
    runtime.setIdle("thread-1");

    const result = await dispatchCommand(
      createTurnSubmitCommand({ mode: "auto", expectedTurnId: null }),
      dispatchOpts(manager),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(runtime.waitForActiveTurn).not.toHaveBeenCalled();
    expect(runtime.runTurn).toHaveBeenCalledOnce();
  });

  it("rejects auto input when a pending turn still has no id after the wait", async () => {
    const { manager, runtime } = makeManager();

    await manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: WORKSPACE_PATH,
    });
    runtime.setIdle("thread-1");
    vi.mocked(runtime.getLiveThreadIds).mockReturnValue(["thread-1"]);
    vi.mocked(runtime.waitForActiveTurn).mockResolvedValueOnce(null);

    await expect(
      dispatchCommand(
        createTurnSubmitCommand({ mode: "auto", expectedTurnId: null }),
        dispatchOpts(manager),
      ),
    ).rejects.toThrow(
      "Refusing to start a competing turn while thread-1 is still starting",
    );
    expect(runtime.runTurn).not.toHaveBeenCalled();
    expect(runtime.steerTurn).not.toHaveBeenCalled();
  });

  it.each(["env-1", "env-moved"])(
    "forwards a forced update to the runtime owning the chat from %s",
    async (environmentId) => {
      const { manager, runtime } = makeManager();
      await manager.ensureEnvironment({
        environmentId: "env-1",
        workspacePath: WORKSPACE_PATH,
      });
      runtime.setActiveTurn("thread-1", "turn-1");
      await dispatchCommand(
        {
          type: "thread.stop",
          intent: "interrupt",
          forceForUpdate: true,
          environmentId,
          threadId: "thread-1",
        },
        dispatchOpts(manager),
      );
      expect(runtime.stopThread).toHaveBeenCalledExactlyOnceWith({
        threadId: "thread-1",
        forceForUpdate: true,
      });
    },
  );

  it("flushes buffered events before reporting thread.stop success", async () => {
    const { manager, runtime } = makeManager();

    await manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: WORKSPACE_PATH,
    });
    runtime.setActiveTurn("thread-1", "turn-1");

    const flushDeferred = createDeferredPromise<void>();
    const flush = vi.fn(async () => flushDeferred.promise);
    let resolved = false;

    const dispatchPromise = dispatchCommand(
      {
        type: "thread.stop",
        intent: "interrupt",
        environmentId: "env-1",
        threadId: "thread-1",
      },
      dispatchOpts(manager, { eventSink: { emit: vi.fn(), flush } }),
    ).then((result) => {
      resolved = true;

      return result;
    });

    await vi.waitFor(() => {
      expect(runtime.stopThread).toHaveBeenCalledWith({ threadId: "thread-1" });
      expect(flush).toHaveBeenCalledTimes(1);
    });
    expect(resolved).toBe(false);

    flushDeferred.resolve(undefined);
    await expect(dispatchPromise).resolves.toEqual({
      providerCheckpointId: null,
    });

    expect(resolved).toBe(true);
    expect(runtime.hasThread("thread-1")).toBe(false);
  });

  it("cancels Plan through the active provider runtime before flushing events", async () => {
    const { manager, runtime } = makeManager();

    await manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: WORKSPACE_PATH,
    });
    runtime.setActiveTurn("thread-1", "turn-1");
    const flush = vi.fn(async () => undefined);

    const result = await dispatchCommand(
      {
        type: "thread.plan.cancel",
        environmentId: "env-1",
        threadId: "thread-1",
        expectedTurnId: "turn-1",
      },
      dispatchOpts(manager, { eventSink: { emit: vi.fn(), flush } }),
    );

    expect(result).toEqual({ cancelled: true });
    expect(runtime.stopThread).toHaveBeenCalledWith({ threadId: "thread-1" });
    expect(flush).toHaveBeenCalledOnce();
  });

  it("does not cancel Plan after its turn has already ended", async () => {
    const { manager, runtime } = makeManager();

    await manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: WORKSPACE_PATH,
    });
    runtime.setIdle("thread-1");
    const flush = vi.fn(async () => undefined);

    const result = await dispatchCommand(
      {
        type: "thread.plan.cancel",
        environmentId: "env-1",
        threadId: "thread-1",
        expectedTurnId: "turn-plan-1",
      },
      dispatchOpts(manager, { eventSink: { emit: vi.fn(), flush } }),
    );

    expect(result).toEqual({ cancelled: false });
    expect(runtime.stopThread).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("does not cancel a newer turn when the Plan cancellation is stale", async () => {
    const { manager, runtime } = makeManager();

    await manager.ensureEnvironment({
      environmentId: "env-1",
      workspacePath: WORKSPACE_PATH,
    });
    runtime.setActiveTurn("thread-1", "turn-newer-2");
    const flush = vi.fn(async () => undefined);

    const result = await dispatchCommand(
      {
        type: "thread.plan.cancel",
        environmentId: "env-1",
        threadId: "thread-1",
        expectedTurnId: "turn-plan-1",
      },
      dispatchOpts(manager, { eventSink: { emit: vi.fn(), flush } }),
    );

    expect(result).toEqual({ cancelled: false });
    expect(runtime.getActiveTurnId("thread-1")).toBe("turn-newer-2");
    expect(runtime.stopThread).not.toHaveBeenCalled();
    expect(flush).not.toHaveBeenCalled();
  });

  it("resumes a reaped Codex runtime before clearing its Goal", async () => {
    const { manager, runtime } = makeManager();
    const flush = vi.fn(async () => undefined);

    const result = await dispatchCommand(
      createGoalClearCmd(),
      dispatchOpts(manager, { eventSink: { emit: vi.fn(), flush } }),
    );

    expect(result).toEqual({ cleared: true });
    expect(runtime.resumeThread).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "codex",
        providerThreadId: "provider-thread-1",
        threadId: "thread-1",
      }),
    );
    expect(runtime.clearThreadGoal).toHaveBeenCalledWith({
      threadId: "thread-1",
    });
    expect(flush).toHaveBeenCalledOnce();
  });

  it("releases a moved thread from its old environment before resuming it", async () => {
    const oldRuntime = createRuntime();
    const newRuntime = createRuntime();

    const createRuntimeSpy = vi
      .fn<() => AgentRuntime>()
      .mockReturnValueOnce(oldRuntime)
      .mockReturnValueOnce(newRuntime);

    const manager = new RuntimeManager({
      createRuntime: createRuntimeSpy,
      provisionWorkspace: async (args) => createWorkspace(args.path),
    });

    await manager.ensureEnvironment({
      environmentId: "env-old",
      workspacePath: "/tmp/omnyo-command-dispatch-old",
    });
    oldRuntime.setIdle("thread-1");

    const command = createBaseTurnSubmitCommand({
      environmentId: "env-new",
      requestId: "creq_moved_thread",
      target: { mode: "start" },
      resumeContext: {
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        workspaceContext: { workspacePath: "/tmp/omnyo-command-dispatch-new" },
        projectId: "proj_1",
        providerId: "codex",
        providerThreadId: "provider-thread-1",
        instructions: "Be concise.",
        dynamicTools: [],
        contributedEnv: [],
        injectedSkillSources: [],
        instructionMode: "append",
      },
    });

    const result = await dispatchCommand(command, dispatchOpts(manager));

    expect(result).toEqual({ trace: { spans: [] } });
    expect(oldRuntime.stopThread).toHaveBeenCalledWith({
      threadId: "thread-1",
    });
    expect(createRuntimeSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        workspacePath: "/tmp/omnyo-command-dispatch-new",
      }),
    );
    expect(newRuntime.resumeThread).toHaveBeenCalledWith(
      expect.objectContaining({
        providerThreadId: "provider-thread-1",
        threadId: "thread-1",
      }),
    );
    expect(newRuntime.runTurn).toHaveBeenCalledOnce();
    expect(
      vi.mocked(oldRuntime.stopThread).mock.invocationCallOrder[0],
    ).toBeLessThan(
      vi.mocked(newRuntime.resumeThread).mock.invocationCallOrder[0],
    );
  });

  it("stops the old owner when the moved thread has no runtime yet", async () => {
    const oldRuntime = createRuntime();

    const manager = new RuntimeManager({
      createRuntime: () => oldRuntime,
      provisionWorkspace: async () => createWorkspace("/tmp/omnyo-stop-old"),
    });

    await manager.ensureEnvironment({
      environmentId: "env-old",
      workspacePath: "/tmp/omnyo-stop-old",
    });
    oldRuntime.setActiveTurn("thread-1", "turn-old");
    vi.mocked(oldRuntime.stopThread).mockResolvedValueOnce({
      providerCheckpointId: "pi-entry-at-stop",
    });

    const flush = vi.fn(async () => undefined);

    const result = await dispatchCommand(
      {
        type: "thread.stop",
        intent: "interrupt",
        environmentId: "env-new",
        threadId: "thread-1",
      },
      dispatchOpts(manager, { eventSink: { emit: vi.fn(), flush } }),
    );

    expect(result).toEqual({ providerCheckpointId: "pi-entry-at-stop" });
    expect(oldRuntime.stopThread).toHaveBeenCalledWith({
      threadId: "thread-1",
    });
    expect(flush).toHaveBeenCalledOnce();
  });

  it("releases an idle runtime without the active-turn wait", async () => {
    const { manager, runtime } = makeManager(createRuntime(), async () =>
      createWorkspace("/tmp/omnyo-release"),
    );

    await manager.ensureEnvironment({
      environmentId: "env-release",
      workspacePath: "/tmp/omnyo-release",
    });
    runtime.setIdle("thread-1");

    const options = dispatchOpts(manager);

    await dispatchCommand(
      {
        type: "thread.stop",
        intent: "release",
        environmentId: "env-release",
        threadId: "thread-1",
      },
      options,
    );
    expect(runtime.waitForActiveTurn).not.toHaveBeenCalled();
    expect(runtime.stopThread).toHaveBeenCalledWith({ threadId: "thread-1" });

    runtime.setIdle("thread-1");
    await dispatchCommand(
      {
        type: "thread.stop",
        intent: "interrupt",
        environmentId: "env-release",
        threadId: "thread-1",
      },
      options,
    );
    expect(runtime.waitForActiveTurn).toHaveBeenCalledWith("thread-1", {
      timeoutMs: expect.any(Number),
    });
  });

  it("reports a retained turn instead of releasing a turn that started after the server read the thread", async () => {
    const { manager, runtime } = makeManager(createRuntime(), async () =>
      createWorkspace("/tmp/omnyo-release-race"),
    );

    await manager.ensureEnvironment({
      environmentId: "env-release-race",
      workspacePath: "/tmp/omnyo-release-race",
    });
    runtime.setActiveTurn("thread-1", "turn-new");

    const options = dispatchOpts(manager);

    const result = await dispatchCommand(
      {
        type: "thread.stop",
        intent: "release",
        environmentId: "env-release-race",
        threadId: "thread-1",
      },
      options,
    );

    expect(runtime.stopThread).not.toHaveBeenCalled();
    expect(runtime.getActiveTurnId("thread-1")).toBe("turn-new");
    expect(result).toEqual({
      providerCheckpointId: null,
      activeTurnRetained: true,
    });

    const interrupted = await dispatchCommand(
      {
        type: "thread.stop",
        intent: "interrupt",
        environmentId: "env-release-race",
        threadId: "thread-1",
      },
      options,
    );

    expect(runtime.stopThread).toHaveBeenCalledWith({ threadId: "thread-1" });
    expect(runtime.getActiveTurnId("thread-1")).toBeNull();
    expect(interrupted).toEqual({ providerCheckpointId: null });
  });

  it("treats thread.stop as successful when no runtime holds the thread", async () => {
    const { manager } = makeManager();

    await expect(
      dispatchCommand(
        {
          type: "thread.stop",
          intent: "interrupt",
          environmentId: "env-missing-runtime",
          threadId: "thread-1",
        },
        dispatchOpts(manager),
      ),
    ).resolves.toEqual({ providerCheckpointId: null });
  });

  it("cancels a plan in the environment the thread moved away from", async () => {
    const oldRuntime = createRuntime();

    const { manager } = makeManager(oldRuntime, async () =>
      createWorkspace("/tmp/omnyo-plan-old"),
    );

    await manager.ensureEnvironment({
      environmentId: "env-old",
      workspacePath: "/tmp/omnyo-plan-old",
    });
    oldRuntime.setActiveTurn("thread-1", "turn-old");

    const result = await dispatchCommand(
      {
        type: "thread.plan.cancel",
        environmentId: "env-new",
        threadId: "thread-1",
        expectedTurnId: "turn-old",
      },
      dispatchOpts(manager),
    );

    expect(result).toEqual({ cancelled: true });
    expect(oldRuntime.stopThread).toHaveBeenCalledWith({
      threadId: "thread-1",
    });
  });

  it("leaves a plan alone when no runtime runs the expected turn", async () => {
    const oldRuntime = createRuntime();

    const { manager } = makeManager(oldRuntime, async () =>
      createWorkspace("/tmp/omnyo-plan-old"),
    );

    await manager.ensureEnvironment({
      environmentId: "env-old",
      workspacePath: "/tmp/omnyo-plan-old",
    });
    oldRuntime.setActiveTurn("thread-1", "turn-other");

    const result = await dispatchCommand(
      {
        type: "thread.plan.cancel",
        environmentId: "env-new",
        threadId: "thread-1",
        expectedTurnId: "turn-old",
      },
      dispatchOpts(manager),
    );

    expect(result).toEqual({ cancelled: false });
    expect(oldRuntime.stopThread).not.toHaveBeenCalled();
  });

  it("keeps an old-environment turn alive through a rename", async () => {
    const oldRuntime = createRuntime();
    const newRuntime = createRuntime();

    const createRuntimeSpy = vi
      .fn<() => AgentRuntime>()
      .mockReturnValueOnce(oldRuntime)
      .mockReturnValueOnce(newRuntime);

    const manager = new RuntimeManager({
      createRuntime: createRuntimeSpy,
      provisionWorkspace: async (args) => createWorkspace(args.path),
    });

    await manager.ensureEnvironment({
      environmentId: "env-old",
      workspacePath: "/tmp/omnyo-rename-old",
    });
    await manager.ensureEnvironment({
      environmentId: "env-new",
      workspacePath: "/tmp/omnyo-rename-new",
    });
    oldRuntime.setActiveTurn("thread-1", "turn-old");

    const result = await dispatchCommand(
      {
        type: "thread.rename",
        environmentId: "env-new",
        threadId: "thread-1",
        title: "Renamed",
      },
      dispatchOpts(manager),
    );

    expect(result).toEqual({});
    expect(oldRuntime.stopThread).not.toHaveBeenCalled();
    expect(oldRuntime.getActiveTurnId("thread-1")).toBe("turn-old");
    expect(newRuntime.renameThread).toHaveBeenCalledWith({
      threadId: "thread-1",
      title: "Renamed",
    });
  });

  it("refuses a goal clear while the old environment still runs the turn", async () => {
    const oldRuntime = createRuntime();
    const newRuntime = createRuntime();

    const createRuntimeSpy = vi
      .fn<() => AgentRuntime>()
      .mockReturnValueOnce(oldRuntime)
      .mockReturnValueOnce(newRuntime);

    const manager = new RuntimeManager({
      createRuntime: createRuntimeSpy,
      provisionWorkspace: async (args) => createWorkspace(args.path),
    });

    await manager.ensureEnvironment({
      environmentId: "env-old",
      workspacePath: "/tmp/omnyo-goal-old",
    });
    oldRuntime.setActiveTurn("thread-1", "turn-old");

    await expect(
      dispatchCommand(
        createGoalClearCmd({
          environmentId: "env-new",
          resumeContext: {
            ...createGoalClearCmd().resumeContext,
            workspaceContext: { workspacePath: "/tmp/omnyo-goal-new" },
          },
        }),
        dispatchOpts(manager),
      ),
    ).rejects.toMatchObject({ code: "thread_busy_in_other_environment" });
    expect(oldRuntime.stopThread).not.toHaveBeenCalled();
    expect(newRuntime.clearThreadGoal).not.toHaveBeenCalled();
  });

  it("treats thread.rename as best-effort when the runtime is not loaded", async () => {
    const { manager, runtime } = makeManager();

    const result = await dispatchCommand(
      {
        type: "thread.rename",
        environmentId: "env-missing-runtime",
        threadId: "thread-1",
        title: "Renamed",
      },
      dispatchOpts(manager),
    );

    expect(result).toEqual({});
    expect(runtime.renameThread).not.toHaveBeenCalled();
  });

  it("blocks any installation-managed provider whose bridge reports an unsupported version", async () => {
    const { manager, runtime } = makeManager();

    await expect(
      dispatchCommand(
        createInstallationGatedThreadStart("thread-1"),
        dispatchOpts(manager, {
          providerInstallationStatus: async () => ({
            displayName: "Example Agent",
            executableName: "example-agent",
            executablePath: "/usr/local/bin/example-agent",
            installed: true,
            installSource: "npmGlobal",
            currentVersion: "0.135.0",
            latestVersion: null,
            minimumSupportedVersion: "0.136.0",
            npmPackageName: "example-agent",
            npmGlobalPackageVersion: "0.135.0",
            installAction: {
              kind: "update",
              label: "Update",
              command: "example-agent update",
            },
            needsUpdate: false,
            versionUnsupported: true,
          }),
        }),
      ),
    ).rejects.toMatchObject({
      code: "provider_cli_unsupported_version",
    });

    expect(runtime.startThread).not.toHaveBeenCalled();
  });

  it("skips version checks when the provider declaration does not support installation", async () => {
    const { manager, runtime } = makeManager();

    const providerInstallationStatus = vi.fn(async () => {
      throw new Error("Provider installation status should not be checked");
    });

    const result = await dispatchCommand(
      createThreadStartCmd({
        requestId: "creq_unmanaged_provider",
        options: {
          ...createThreadStartCmd().options,
          model: "claude-sonnet-4-6",
        },
      }),
      dispatchOpts(manager, { providerInstallationStatus }),
    );

    expect(result).toEqual({ providerThreadId: "provider-thread-1" });
    expect(providerInstallationStatus).not.toHaveBeenCalled();
    expect(runtime.startThread).toHaveBeenCalledOnce();
  });

  it("prepares a Codex rewind through the requested retained turn", async () => {
    const { manager, runtime } = makeManager();
    const start = createInstallationGatedThreadStart("thread-1");

    const command: CommandOf<"thread.rewind.prepare"> = {
      bridgeLaunch: start.bridgeLaunch,
      type: "thread.rewind.prepare",
      environmentId: start.environmentId,
      threadId: start.threadId,
      workspaceContext: start.workspaceContext,
      projectId: start.projectId,
      providerId: start.providerId,
      leaseId: "lease-1",
      sourceProviderThreadId: "provider-source-1",
      retainThroughProviderCheckpoint: "turn-before-edit",
      options: start.options,
      instructions: start.instructions,
      dynamicTools: start.dynamicTools,
      contributedEnv: [],
      injectedSkillSources: start.injectedSkillSources,
      instructionMode: start.instructionMode,
    };

    const providerInstallationStatus = vi.fn(async () =>
      supportedCodexInstallationStatus(),
    );

    await expect(
      dispatchCommand(
        command,
        dispatchOpts(manager, { providerInstallationStatus }),
      ),
    ).resolves.toEqual({ providerThreadId: "provider-thread-rewind-1" });
    expect(providerInstallationStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        requirement: "thread_rewind",
        checkUpdates: false,
      }),
    );
    expect(runtime.prepareThreadRewind).toHaveBeenCalledWith(
      expect.objectContaining({
        leaseId: "lease-1",
        sourceProviderThreadId: "provider-source-1",
        retainThroughProviderCheckpoint: "turn-before-edit",
        threadId: "thread-1",
      }),
    );
    await manager.invalidateProviderMaintenanceRuntime();
    await expect(
      dispatchCommand(
        { ...command, leaseId: "lease-old-codex" },
        dispatchOpts(manager, {
          providerInstallationStatus: async () => ({
            ...supportedCodexInstallationStatus(),
            currentVersion: "0.140.0",
            minimumSupportedVersion: "0.143.0",
            npmGlobalPackageVersion: "0.140.0",
            versionUnsupported: true,
          }),
        }),
      ),
    ).rejects.toMatchObject({ code: "provider_cli_unsupported_version" });
    expect(runtime.prepareThreadRewind).toHaveBeenCalledOnce();

    await expect(
      dispatchCommand(
        {
          type: "thread.rewind.discard",
          environmentId: "env-1",
          threadId: "thread-1",
          leaseId: "lease-1",
        },
        dispatchOpts(manager),
      ),
    ).resolves.toEqual({});
    expect(runtime.discardThreadRewind).toHaveBeenCalledWith({
      leaseId: "lease-1",
    });
  });

  it("reuses a supported installation probe across thread starts", async () => {
    const runtime = createRuntime();

    const manager = new RuntimeManager({
      createRuntime: () => runtime,
      provisionWorkspace: async () => createWorkspace(),
    });

    const providerInstallationStatus = vi.fn(async () =>
      supportedCodexInstallationStatus(),
    );

    const options = makeDispatchOptions({
      runtimeManager: manager,
      providerInstallationStatus,
    });

    await expect(
      dispatchCommand(createInstallationGatedThreadStart("thread-1"), options),
    ).resolves.toEqual({ providerThreadId: "provider-thread-1" });
    await expect(
      dispatchCommand(createInstallationGatedThreadStart("thread-2"), options),
    ).resolves.toEqual({ providerThreadId: "provider-thread-1" });

    expect(providerInstallationStatus).toHaveBeenCalledOnce();
    expect(runtime.startThread).toHaveBeenCalledTimes(2);
    expect(providerInstallationStatus).toHaveBeenCalledWith(
      expect.objectContaining({ checkUpdates: false }),
    );
  });

  it("retries concurrent thread starts when a shell env refresh interrupts their shared probe", async () => {
    const runtime = createRuntime();

    const manager = new RuntimeManager({
      createRuntime: () => runtime,
      provisionWorkspace: async () => createWorkspace(),
      shellEnv: { PATH: "/old/bin" },
    });

    const staleProbe = createDeferredPromise<ProviderCliStatus>();

    const providerInstallationStatus = vi
      .fn<() => Promise<ProviderCliStatus>>()
      .mockReturnValueOnce(staleProbe.promise)
      .mockResolvedValueOnce(supportedCodexInstallationStatus());

    const options = makeDispatchOptions({
      runtimeManager: manager,
      providerInstallationStatus,
    });

    const starts = Promise.all([
      dispatchCommand(createInstallationGatedThreadStart("thread-1"), options),
      dispatchCommand(createInstallationGatedThreadStart("thread-2"), options),
    ]);

    await vi.waitFor(() =>
      expect(providerInstallationStatus).toHaveBeenCalledOnce(),
    );

    await manager.replaceBaseShellEnv({ PATH: "/new/bin" });
    staleProbe.reject(new Error("Runtime shutting down"));

    await expect(starts).resolves.toEqual([
      { providerThreadId: "provider-thread-1" },
      { providerThreadId: "provider-thread-1" },
    ]);
    expect(providerInstallationStatus).toHaveBeenCalledTimes(2);
    expect(runtime.startThread).toHaveBeenCalledTimes(2);
  });

  it("keys the rewind requirement separately from thread start", async () => {
    const runtime = createRuntime();

    const manager = new RuntimeManager({
      createRuntime: () => runtime,
      provisionWorkspace: async () => createWorkspace(),
    });

    const providerInstallationStatus = vi.fn(async () =>
      supportedCodexInstallationStatus(),
    );

    const options = makeDispatchOptions({
      runtimeManager: manager,
      providerInstallationStatus,
    });

    const start = createInstallationGatedThreadStart("thread-1");

    const rewind: CommandOf<"thread.rewind.prepare"> = {
      bridgeLaunch: start.bridgeLaunch,
      type: "thread.rewind.prepare",
      environmentId: start.environmentId,
      threadId: start.threadId,
      workspaceContext: start.workspaceContext,
      projectId: start.projectId,
      providerId: start.providerId,
      leaseId: "lease-1",
      sourceProviderThreadId: "provider-source-1",
      retainThroughProviderCheckpoint: "turn-before-edit",
      options: start.options,
      instructions: start.instructions,
      dynamicTools: start.dynamicTools,
      contributedEnv: [],
      injectedSkillSources: start.injectedSkillSources,
      instructionMode: start.instructionMode,
    };

    await dispatchCommand(start, options);
    await expect(dispatchCommand(rewind, options)).resolves.toEqual({
      providerThreadId: "provider-thread-rewind-1",
    });

    expect(providerInstallationStatus).toHaveBeenCalledTimes(2);
    expect(providerInstallationStatus).toHaveBeenLastCalledWith(
      expect.objectContaining({ requirement: "thread_rewind" }),
    );
  });

  it("re-probes and launches with the new PATH when the shell env refresh finds a change", async () => {
    const oldPath = "/usr/bin:/bin";
    const newPath = "/home/u/.local/bin:/usr/bin:/bin";
    const runtime = createRuntime();
    const createdRuntimeShellPaths: (string | undefined)[] = [];

    const manager = new RuntimeManager({
      createRuntime: (runtimeOptions) => {
        createdRuntimeShellPaths.push(runtimeOptions.shellEnv?.PATH);

        return runtime;
      },
      provisionWorkspace: async () => createWorkspace(),
      shellEnv: { PATH: oldPath },
    });

    let loginShellPath = oldPath;

    const refreshShellEnv = vi.fn(async () => {
      await manager.replaceBaseShellEnv({ PATH: loginShellPath });
    });

    const providerInstallationStatus = vi.fn(async () =>
      supportedCodexInstallationStatus(),
    );

    const options = makeDispatchOptions({
      runtimeManager: manager,
      providerInstallationStatus,
      refreshShellEnv,
    });

    await dispatchCommand(
      createInstallationGatedThreadStart("thread-1"),
      options,
    );
    await dispatchCommand(
      createInstallationGatedThreadStart("thread-2"),
      options,
    );
    expect(providerInstallationStatus).toHaveBeenCalledOnce();

    loginShellPath = newPath;
    await dispatchCommand(
      createInstallationGatedThreadStart("thread-3", "env-2"),
      options,
    );

    expect(providerInstallationStatus).toHaveBeenCalledTimes(2);
    expect(manager.getShellEnv().PATH).toBe(newPath);
    expect(createdRuntimeShellPaths).toEqual([oldPath, newPath]);
    expect(refreshShellEnv).toHaveBeenCalledTimes(3);
  });

  it("remembers the first probe after a shell env change", async () => {
    const runtime = createRuntime();

    const manager = new RuntimeManager({
      createRuntime: () => runtime,
      provisionWorkspace: async () => createWorkspace(),
      shellEnv: { PATH: "/old/bin" },
    });

    const refreshShellEnv = async () => {
      await manager.replaceBaseShellEnv({ PATH: "/new/bin" });
    };

    const providerInstallationStatus = vi.fn(async () => {
      await refreshShellEnv();

      return supportedCodexInstallationStatus();
    });

    const options = makeDispatchOptions({
      runtimeManager: manager,
      providerInstallationStatus,
      refreshShellEnv,
    });

    await dispatchCommand(
      createInstallationGatedThreadStart("thread-1"),
      options,
    );
    await dispatchCommand(
      createInstallationGatedThreadStart("thread-2"),
      options,
    );

    expect(manager.getShellEnv().PATH).toBe("/new/bin");
    expect(providerInstallationStatus).toHaveBeenCalledOnce();
  });

  it("does not remember a not-installed provider that enforces a minimum version", async () => {
    const runtime = createRuntime();

    const manager = new RuntimeManager({
      createRuntime: () => runtime,
      provisionWorkspace: async () => createWorkspace(),
    });

    const providerInstallationStatus = vi
      .fn<() => Promise<ProviderCliStatus>>()
      .mockResolvedValueOnce({
        ...supportedCodexInstallationStatus(),
        installed: false,
        executablePath: null,
        currentVersion: null,
        npmGlobalPackageVersion: null,
        installAction: {
          kind: "install",
          label: "Install",
          command: "npm i -g @openai/codex",
        },
      })
      .mockResolvedValueOnce({
        ...supportedCodexInstallationStatus(),
        currentVersion: "0.135.0",
        npmGlobalPackageVersion: "0.135.0",
        versionUnsupported: true,
      });

    const options = makeDispatchOptions({
      runtimeManager: manager,
      providerInstallationStatus,
    });

    await expect(
      dispatchCommand(createInstallationGatedThreadStart("thread-1"), options),
    ).resolves.toEqual({ providerThreadId: "provider-thread-1" });
    await expect(
      dispatchCommand(createInstallationGatedThreadStart("thread-2"), options),
    ).rejects.toMatchObject({ code: "provider_cli_unsupported_version" });

    expect(providerInstallationStatus).toHaveBeenCalledTimes(2);
    expect(runtime.startThread).toHaveBeenCalledOnce();
  });

  it("expires the remembered probe after the gate TTL", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(0);

    try {
      const runtime = createRuntime();

      const manager = new RuntimeManager({
        createRuntime: () => runtime,
        provisionWorkspace: async () => createWorkspace(),
      });

      const providerInstallationStatus = vi.fn(async () =>
        supportedCodexInstallationStatus(),
      );

      const options = makeDispatchOptions({
        runtimeManager: manager,
        providerInstallationStatus,
      });

      await dispatchCommand(
        createInstallationGatedThreadStart("thread-1"),
        options,
      );
      now.mockReturnValue(PROVIDER_INSTALLATION_GATE_TTL_MS - 1);
      await dispatchCommand(
        createInstallationGatedThreadStart("thread-2"),
        options,
      );
      expect(providerInstallationStatus).toHaveBeenCalledOnce();

      now.mockReturnValue(PROVIDER_INSTALLATION_GATE_TTL_MS);
      await dispatchCommand(
        createInstallationGatedThreadStart("thread-3"),
        options,
      );
      await vi.waitFor(() => {
        expect(providerInstallationStatus).toHaveBeenCalledTimes(2);
      });
    } finally {
      now.mockRestore();
    }
  });

  it("invalidates the provider maintenance runtime after a verified provider update", async () => {
    const dataDir = await makeTempDir("omnyo-command-dispatch-provider-cli-");
    const admission = await createUpdateAdmission();
    const staleRuntime = createRuntime();
    const freshRuntime = createRuntime();
    const createRuntimeSpy = vi.fn(() => staleRuntime);
    createRuntimeSpy.mockReturnValueOnce(staleRuntime);
    createRuntimeSpy.mockReturnValueOnce(freshRuntime);

    const manager = new RuntimeManager({
      createRuntime: createRuntimeSpy,
      dataDir,
      provisionWorkspace: async () => createWorkspace(),
    });

    await manager.ensureProviderMaintenanceRuntime({ dataDir });

    const events: ProviderCliInstallEvent[] = [
      {
        type: "started",
        provider: "codex",
        command: "codex update",
      },
      {
        type: "completed",
        provider: "codex",
        exitCode: 0,
        signal: null,
        success: true,
      },
    ];

    const streamProviderInstallation = vi.fn(() => {
      expect(() =>
        admission.assertDirectAccessAdmission("terminal.create"),
      ).not.toThrow();
      expect(() =>
        admission.assertDirectAccessAdmission("thread.start"),
      ).toThrow();
      expect(() =>
        admission.assertDirectAccessAdmission("provider.health"),
      ).toThrow();

      return createProviderCliInstallEventStream(events);
    });

    const result = await dispatchOnlineRpcCommand(
      {
        type: "provider.installation.run",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        providerId: "codex",
        action: "update",
      },
      dispatchOpts(manager, {
        dataDir,
        providerInstallationRun: async () => ({
          available: true,
          command: {
            command: "codex",
            args: ["update"],
            displayCommand: "codex update",
          },
          verification: { kind: "version_changed", previousVersion: "0.1.0" },
        }),
        providerInstallationStatus: async () => {
          expect(() =>
            admission.assertDirectAccessAdmission("thread.start"),
          ).toThrow();

          return {
            executableName: "codex",
            executablePath: "/usr/local/bin/codex",
            installed: true,
            installSource: "external",
            currentVersion: "0.2.0",
            latestVersion: "0.2.0",
            minimumSupportedVersion: null,
            npmPackageName: null,
            npmGlobalPackageVersion: null,
            installAction: null,
            needsUpdate: false,
            versionUnsupported: false,
          };
        },
        serverMove: admission,
        streamProviderInstallation,
      }),
    );

    expect(result).toEqual({ events });
    expect(() =>
      admission.assertDirectAccessAdmission("thread.start"),
    ).not.toThrow();
    expect(streamProviderInstallation).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "codex",
        plan: {
          command: "codex",
          args: ["update"],
          displayCommand: "codex update",
        },
      }),
    );
    expect(staleRuntime.shutdown).toHaveBeenCalledOnce();

    await manager.ensureProviderMaintenanceRuntime({ dataDir });
    expect(createRuntimeSpy).toHaveBeenCalledTimes(2);
    expect(freshRuntime.shutdown).not.toHaveBeenCalled();
  });

  it("keeps the provider maintenance runtime after a failed provider update", async () => {
    const cases: Array<{
      action: CommandOf<"provider.installation.run">["action"];
      events: ProviderCliInstallEvent[];
      provider: CommandOf<"provider.installation.run">["providerId"];
    }> = [
      {
        action: "update",
        provider: "codex",
        events: [
          {
            type: "completed",
            provider: "codex",
            exitCode: 1,
            signal: null,
            success: false,
          },
        ],
      },
    ];

    for (const testCase of cases) {
      const dataDir = await makeTempDir("omnyo-command-dispatch-provider-cli-");
      const runtime = createRuntime();
      const createRuntimeSpy = vi.fn(() => runtime);

      const manager = new RuntimeManager({
        createRuntime: createRuntimeSpy,
        dataDir,
        provisionWorkspace: async () => createWorkspace(),
      });

      await manager.ensureProviderMaintenanceRuntime({ dataDir });

      const streamProviderInstallation = vi.fn(() =>
        createProviderCliInstallEventStream(testCase.events),
      );

      const result = await dispatchOnlineRpcCommand(
        {
          type: "provider.installation.run",
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          providerId: testCase.provider,
          action: testCase.action,
        },
        dispatchOpts(manager, {
          dataDir,
          providerInstallationRun: async () => ({
            available: true,
            command: {
              command: testCase.provider,
              args: [testCase.action],
              displayCommand: `${testCase.provider} ${testCase.action}`,
            },
            verification: {
              kind: "version_changed",
              previousVersion: "2.1.220",
            },
          }),
          serverMove: await createUpdateAdmission(),
          streamProviderInstallation,
        }),
      );

      expect(result).toEqual({ events: testCase.events });
      expect(runtime.shutdown).not.toHaveBeenCalled();
      await expect(
        manager.ensureProviderMaintenanceRuntime({ dataDir }),
      ).resolves.toBe(runtime);
      expect(createRuntimeSpy).toHaveBeenCalledTimes(1);
    }
  });

  it("reports a successful Claude update command as failed when the active executable stays old", async () => {
    const dataDir = await makeTempDir("omnyo-command-dispatch-provider-cli-");
    const runtime = createRuntime();

    const manager = new RuntimeManager({
      createRuntime: () => runtime,
      dataDir,
      provisionWorkspace: async () => createWorkspace(),
    });

    const providerInstallationStatus = vi.fn().mockResolvedValueOnce(
      claudeCodeStatus({
        currentVersion: "2.1.220",
        latestVersion: "2.1.227",
      }),
    );

    const result = await dispatchOnlineRpcCommand(
      {
        type: "provider.installation.run",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        providerId: "claude-code",
        action: "update",
      },
      dispatchOpts(manager, {
        dataDir,
        providerInstallationStatus,
        providerInstallationRun: async () => ({
          available: true,
          command: {
            command: "claude",
            args: ["update"],
            displayCommand: "claude update",
          },
          verification: { kind: "version_at_least", version: "2.1.227" },
        }),
        serverMove: await createUpdateAdmission(),
        streamProviderInstallation: () =>
          createProviderCliInstallEventStream([
            {
              type: "started",
              provider: "claude-code",
              command: "claude update",
            },
            {
              type: "output",
              provider: "claude-code",
              stream: "stdout",
              text: "Successfully updated from 2.1.220 to version 2.1.227\n",
            },
            {
              type: "completed",
              provider: "claude-code",
              exitCode: 0,
              signal: null,
              success: true,
            },
          ]),
      }),
    );

    expect(providerInstallationStatus).toHaveBeenCalledOnce();
    expect(result.events).toEqual([
      expect.objectContaining({ type: "started" }),
      expect.objectContaining({ type: "output" }),
      expect.objectContaining({
        type: "error",
        provider: "claude-code",
        message: expect.stringContaining(
          "could not verify the installed result",
        ),
      }),
      {
        type: "completed",
        provider: "claude-code",
        exitCode: 0,
        signal: null,
        success: false,
      },
    ]);
  });

  it("does not spawn when the provider withdraws a stale installation action", async () => {
    const dataDir = await makeTempDir("omnyo-command-dispatch-provider-cli-");

    const manager = new RuntimeManager({
      createRuntime,
      dataDir,
      provisionWorkspace: async () => createWorkspace(),
    });

    const providerInstallationStatus = vi.fn();
    const streamProviderInstallation = vi.fn();

    const result = await dispatchOnlineRpcCommand(
      {
        type: "provider.installation.run",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        providerId: "claude-code",
        action: "update",
      },
      dispatchOpts(manager, {
        dataDir,
        providerInstallationStatus,
        providerInstallationRun: async () => ({
          available: false,
          message: "Claude Code update is no longer available on this host.",
        }),
        serverMove: await createUpdateAdmission(),
        streamProviderInstallation,
      }),
    );

    expect(providerInstallationStatus).not.toHaveBeenCalled();
    expect(streamProviderInstallation).not.toHaveBeenCalled();
    expect(result.events).toEqual([
      {
        type: "error",
        provider: "claude-code",
        code: "provider_installation_unavailable",
        message: "Claude Code update is no longer available on this host.",
      },
    ]);
  });

  it("accepts a Claude update that advances when the release channel is unknown", async () => {
    const verification = await runSuccessfulClaudeCodeUpdateVerification({
      before: claudeCodeStatus({
        currentVersion: "2.1.69",
        latestVersion: null,
      }),
      after: claudeCodeStatus({
        currentVersion: "2.1.221",
        latestVersion: null,
      }),
    });

    expect(verification.providerInstallationStatus).toHaveBeenCalledOnce();
    expect(verification.result).toEqual({ events: verification.events });
  });

  it("rejects a Claude update that does not advance when the release channel is unknown", async () => {
    const verification = await runSuccessfulClaudeCodeUpdateVerification({
      before: claudeCodeStatus({
        currentVersion: "2.1.69",
        latestVersion: null,
      }),
      after: claudeCodeStatus({
        currentVersion: "2.1.69",
        latestVersion: null,
      }),
    });

    expect(verification.result.events).toEqual([
      expect.objectContaining({ type: "started" }),
      expect.objectContaining({
        type: "error",
        provider: "claude-code",
        message: expect.stringContaining(
          "could not verify the installed result",
        ),
      }),
      {
        type: "completed",
        provider: "claude-code",
        exitCode: 0,
        signal: null,
        success: false,
      },
    ]);
  });

  it("injects the current skill snapshot when spawning beside an active sibling", async () => {
    const fixture = await setupBusySkillCatalogEnvironment({
      activeThreadId: "sibling-thread",
    });

    const result = await dispatchCommand(
      createThreadStartCmd({
        requestId: "creq_2345678923",
        injectedSkillSources: [fixture.source],
      }),
      dispatchOpts(fixture.manager, {
        dataDir: fixture.dataDir,
        providerInstallationStatus: async () =>
          supportedCodexInstallationStatus(),
      }),
    );

    expect(result.providerThreadId).toBe("provider-thread-1");
    expect(fixture.runtime.startThread).toHaveBeenCalledTimes(1);

    const currentCatalog = await stageInjectedSkillSources({
      dataDir: fixture.dataDir,
      injectedSkillSources: [fixture.source],
    });

    expect(currentCatalog.catalogHash).not.toBe(fixture.originalCatalogHash);
    await expect(
      fs.readFile(
        path.join(
          currentCatalog.skillRoots[0]!.path,
          "release-notes",
          "SKILL.md",
        ),
        "utf8",
      ),
    ).resolves.toContain("second-token");
    expect(fixture.runtime.startThread).toHaveBeenCalledWith(
      expect.objectContaining({ skillRoots: currentCatalog.skillRoots }),
    );
    expect(fixture.createRuntimeSpy).toHaveBeenCalledTimes(1);
    expect(fixture.runtime.shutdown).not.toHaveBeenCalled();
    expect(fixture.manager.get("env-1")?.skillCatalogHash).toBe(
      fixture.originalCatalogHash,
    );
  });

  it("reuses a busy runtime when turn.submit carries a changed skill catalog", async () => {
    const fixture = await setupBusySkillCatalogEnvironment({
      activeThreadId: "thread-1",
    });

    const submit = createTurnSubmitCommand({ mode: "start" });

    const result = await dispatchCommand(
      {
        ...submit,
        requestId: "creq_2345678923",
        resumeContext: {
          ...submit.resumeContext!,
          injectedSkillSources: [fixture.source],
        },
      },
      dispatchOpts(fixture.manager, { dataDir: fixture.dataDir }),
    );

    expect(result).toEqual({ trace: { spans: [] } });
    expect(fixture.runtime.runTurn).toHaveBeenCalledTimes(1);
    expect(fixture.runtime.resumeThread).not.toHaveBeenCalled();
    expect(fixture.createRuntimeSpy).toHaveBeenCalledTimes(1);
    expect(fixture.runtime.shutdown).not.toHaveBeenCalled();
    expect(fixture.manager.get("env-1")?.skillCatalogHash).toBe(
      fixture.originalCatalogHash,
    );
  });

  it("checks for RTK on the agent PATH without running it", async () => {
    const agentPath = await makeTempDir("omnyo-rtk-status-");

    const manager = new RuntimeManager({
      createRuntime: () => createRuntime(),
      provisionWorkspace: async () => createWorkspace(),
      shellEnv: { PATH: agentPath, HOME: agentPath, USERPROFILE: agentPath },
    });

    const options = makeDispatchOptions({ runtimeManager: manager });
    const command = { type: "host.rtk_status" } as const;

    const executable = process.platform === "win32" ? "rtk.exe" : "rtk";
    const rtkPath = path.join(agentPath, executable);

    const before = await dispatchOnlineRpcCommand(command, options);
    expect(before.binaryPath).not.toBe(rtkPath);

    await fs.writeFile(
      rtkPath,
      process.platform === "win32" ? "" : '#!/bin/sh\necho "rtk 1.0.0"\n',
      { mode: 0o755 },
    );

    await expect(dispatchOnlineRpcCommand(command, options)).resolves.toEqual({
      installed: true,
      version: "rtk 1.0.0",
      binaryPath: rtkPath,
    });
  });

  it("detects onboarding CLIs on the host PATH without running them", async () => {
    const agentPath = await makeTempDir("omnyo-provider-detection-");

    const manager = new RuntimeManager({
      createRuntime: () => createRuntime(),
      provisionWorkspace: async () => createWorkspace(),
      shellEnv: { PATH: agentPath, HOME: agentPath, USERPROFILE: agentPath },
    });

    const options = makeDispatchOptions({ runtimeManager: manager });

    const command: CommandOf<"host.detect_provider_clis"> = {
      type: "host.detect_provider_clis",
      customAgents: [],
    };

    const before = await dispatchOnlineRpcCommand(command, options);
    expect(before.providers.every((provider) => !provider.installed)).toBe(
      true,
    );

    for (const name of ["claude", "opencode"]) {
      const executable = process.platform === "win32" ? `${name}.exe` : name;
      await fs.writeFile(
        path.join(agentPath, executable),
        "invalid executable",
        { mode: 0o755 },
      );
    }

    const after = await dispatchOnlineRpcCommand(command, options);
    expect(
      after.providers
        .filter((provider) => provider.installed)
        .map((provider) => provider.id),
    ).toEqual(["claude-code", "acp-opencode"]);

    const custom = await dispatchOnlineRpcCommand(
      {
        type: "host.detect_provider_clis",
        customAgents: [
          { id: "acp-team", displayName: "Team agent", command: "opencode" },
        ],
      },
      options,
    );

    expect(
      custom.providers.find((provider) => provider.id === "acp-team")
        ?.installed,
    ).toBe(true);

    const localHome = await makeTempDir("omnyo-agy-home-");
    const localBin = path.join(localHome, ".local", "bin");
    await fs.mkdir(localBin, { recursive: true });
    await fs.writeFile(
      path.join(localBin, process.platform === "win32" ? "agy.exe" : "agy"),
      "",
      { mode: 0o755 },
    );

    const agyManager = new RuntimeManager({
      createRuntime: () => createRuntime(),
      provisionWorkspace: async () => createWorkspace(),
      shellEnv: { PATH: agentPath, HOME: localHome },
    });

    const withAgy = await dispatchOnlineRpcCommand(
      command,
      makeDispatchOptions({ runtimeManager: agyManager }),
    );

    expect(
      withAgy.providers.find((provider) => provider.id === "acp-antigravity")
        ?.installed,
    ).toBe(true);
  });

  it("routes provider health and usage to the targeted bridge runtime", async () => {
    const runtime = createRuntime();

    const manager = new RuntimeManager({
      createRuntime: () => runtime,
      provisionWorkspace: async () => createWorkspace(),
    });

    const providerHealth = vi.fn(async () => ({ supported: false as const }));
    const providerUsage = vi.fn(async () => ({ supported: false as const }));

    const options = dispatchOpts(manager, {
      dataDir: "/tmp/omnyo-test-data",
      providerHealth,
      providerUsage,
    });

    await expect(
      dispatchOnlineRpcCommand(
        {
          type: "provider.health",
          providerId: "pi",
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          cwd: "/tmp/workspace",
        },
        options,
      ),
    ).resolves.toEqual({ supported: false });
    await expect(
      dispatchOnlineRpcCommand(
        {
          type: "provider.usage",
          providerId: "pi",
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        },
        options,
      ),
    ).resolves.toEqual({ supported: false });

    expect(providerHealth).toHaveBeenCalledWith({
      providerId: "pi",
      cwd: "/tmp/workspace",
      bridgeLaunch: dispatchTestRuntimeBridgeLaunch(options.dataDir),
    });
    expect(providerUsage).toHaveBeenCalledWith({
      providerId: "pi",
      bridgeLaunch: dispatchTestRuntimeBridgeLaunch(options.dataDir),
    });
  });

  it("resolves claudeProfileBinding via withClaudeProfileEnvironment for provider.health", async () => {
    const runtime = createRuntime();

    const manager = new RuntimeManager({
      createRuntime: () => runtime,
      provisionWorkspace: async () => createWorkspace(),
    });

    const profileId = "00000000-0000-4000-8000-000000000001";
    const providerHealth = vi.fn(async () => ({ supported: false as const }));

    const options = dispatchOpts(manager, {
      dataDir: "/tmp/omnyo-test-data",
      providerHealth,
    });

    await expect(
      dispatchOnlineRpcCommand(
        {
          type: "provider.health",
          providerId: "pi",
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          cwd: "/tmp/workspace",
          claudeProfileBinding: { profileId },
        },
        options,
      ),
    ).rejects.toThrow("Native Claude accounts require the Claude provider.");

    expect(providerHealth).not.toHaveBeenCalled();
  });
});
