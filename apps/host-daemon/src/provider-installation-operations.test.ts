import { describe, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
import type {
  HostDaemonOnlineRpcCommand,
  HostDaemonRpcCommand,
  ProviderCliInstallEvent,
} from "@omnyo/host-daemon-contract";
import type { ProviderInstallationStatus } from "@omnyo/provider-bridge-protocol";
import {
  dispatchOnlineRpcCommand,
  type CommandDispatchOptions,
} from "./command-dispatch.js";
import {
  createHarness,
  createThreadStartCommand as createThreadStartCommandForTest,
  DISPATCH_TEST_BRIDGE_LAUNCH,
  noopEventSink,
} from "../test/command/dispatch-helpers.js";
import { CommandRouter } from "./command-router.js";
import {
  createFixture,
  registerServerMoveFixtureCleanup,
} from "../test/server-move/test-fixture.js";

registerServerMoveFixtureCleanup();

const installedStatus: ProviderInstallationStatus = {
  executableName: "codex",
  executablePath: "/fixture/codex",
  installed: true,
  installSource: "external",
  currentVersion: "2.0.0",
  latestVersion: "2.0.0",
  minimumSupportedVersion: null,
  npmPackageName: null,
  npmGlobalPackageVersion: null,
  installAction: null,
  needsUpdate: false,
  versionUnsupported: false,
};

function startCommand(operationId = "installation-one") {
  return {
    type: "provider.installation.start" as const,
    operationId,
    providerId: "codex",
    action: "update" as const,
    bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
  };
}

async function createInstallationHarness(
  activity: Partial<{
    commands: number;
    runtimes: number;
    terminals: number;
    pluginHosts: number;
    interactions: number;
  }> = {},
) {
  const fixture = await createFixture();
  const runtimeHarness = createHarness();
  let busy = false;

  const service = fixture.createService({
    getRuntimeUpdateActivity: () => ({
      commands: 0,
      runtimes: busy ? 1 : 0,
      terminals: 0,
      pluginHosts: 0,
      interactions: 0,
      ...activity,
    }),
  });

  const output = createDeferredPromise<void>();
  const verification = createDeferredPromise<ProviderInstallationStatus>();

  const providerRun = vi.fn(async () => ({
    available: true as const,
    command: {
      command: "fixture-installer",
      args: [],
      displayCommand: "fixture-installer",
    },
    verification: { kind: "version_at_least" as const, version: "2.0.0" },
  }));

  const providerStatus = vi.fn(() => verification.promise);

  const events: ProviderCliInstallEvent[] = [
    { type: "started", provider: "codex", command: "fixture-installer" },
    { type: "output", provider: "codex", stream: "stdout", text: "updated\n" },
    {
      type: "completed",
      provider: "codex",
      exitCode: 0,
      signal: null,
      success: true,
    },
  ];

  const stream = vi.fn(
    () =>
      new ReadableStream<Uint8Array>({
        async start(controller) {
          await output.promise;
          const encoder = new TextEncoder();

          for (const event of events) {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          }

          controller.close();
        },
      }),
  );

  const options: CommandDispatchOptions = {
    ...runtimeHarness.dispatchOptions({ dataDir: fixture.options.dataDir }),
    serverMove: service,
    providerInstallationRun: providerRun,
    providerInstallationStatus: providerStatus,
    streamProviderInstallation: stream,
  };

  return {
    service,
    output,
    verification,
    providerRun,
    providerStatus,
    stream,
    events,
    options,
    setBusy(value: boolean) {
      busy = value;
    },
    start: (operationId?: string) =>
      dispatchOnlineRpcCommand(startCommand(operationId), options),
    get: (operationId = "installation-one") =>
      dispatchOnlineRpcCommand(
        {
          type: "provider.installation.get",
          operationId,
        },
        options,
      ),
  };
}

describe("provider installation operations", () => {
  it.each([
    { activity: { commands: 1 }, blocker: "commands 1" },
    { activity: { runtimes: 1 }, blocker: "runtimes 1" },
    { activity: { interactions: 1 }, blocker: "interactions 1" },
    { activity: { terminals: -1 }, blocker: "terminals invalid" },
    { activity: { pluginHosts: Number.NaN }, blocker: "pluginHosts invalid" },
  ])(
    "preserves provider admission for $blocker",
    async ({ activity, blocker }) => {
      const harness = await createInstallationHarness(activity);
      await expect(harness.start()).rejects.toMatchObject({
        code: "runtime_update_busy",
        message: `Worker activity prevents a provider update: ${blocker}`,
      });
      expect(harness.providerRun).not.toHaveBeenCalled();
      expect(harness.service.runtimeUpdateStatus().held).toBe(false);
    },
  );

  it("uses provider admission for the synchronous installation route too", async () => {
    const harness = await createInstallationHarness({
      terminals: 1,
      pluginHosts: 1,
    });

    harness.output.resolve();
    harness.verification.resolve(installedStatus);

    const result = await dispatchOnlineRpcCommand(
      {
        type: "provider.installation.run",
        providerId: "codex",
        action: "update",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      },
      harness.options,
    );

    expect(result.events).toContainEqual({
      type: "completed",
      provider: "codex",
      exitCode: 0,
      signal: null,
      success: true,
    });
    expect(harness.service.runtimeUpdateStatus().held).toBe(false);
  });

  it("updates a provider while unrelated terminals and plugin hosts remain resident", async () => {
    const harness = await createInstallationHarness({
      terminals: 2,
      pluginHosts: 3,
    });

    expect(harness.service.tryAcquireRuntimeUpdateHold()).toBe(false);
    expect(await harness.start()).toMatchObject({ state: "installing" });
    expect(() =>
      harness.service.assertDirectAccessAdmission("thread.start"),
    ).toThrow();
    harness.output.resolve();
    harness.verification.resolve(installedStatus);
    await vi.waitFor(async () =>
      expect(await harness.get()).toMatchObject({
        operation: { state: "completed" },
        held: false,
      }),
    );
    expect(harness.service.tryAcquireRuntimeUpdateHold()).toBe(false);
    expect(harness.providerRun).toHaveBeenCalledOnce();
  });

  it("refuses active host work before preparing an installer", async () => {
    const harness = await createInstallationHarness();
    harness.setBusy(true);
    await expect(harness.start()).rejects.toMatchObject({
      code: "runtime_update_busy",
    });
    expect(harness.providerRun).not.toHaveBeenCalled();
    expect(await harness.get()).toEqual({
      operation: null,
      held: false,
      holdOwner: null,
    });
    harness.setBusy(false);
    expect(harness.service.restoreRuntimeUpdateHold("installation-one")).toBe(
      true,
    );
    await expect(harness.start()).rejects.toMatchObject({
      code: "runtime_update_busy",
    });
    expect(harness.providerRun).not.toHaveBeenCalled();
    harness.service.releaseRuntimeUpdateHold("installation-one");
  });

  it("holds admission through verification and deduplicates repeated starts", async () => {
    const harness = await createInstallationHarness();
    const started = await harness.start();
    expect(started).toMatchObject({
      operationId: "installation-one",
      state: "installing",
    });
    expect(harness.service.runtimeUpdateStatus()).toMatchObject({
      held: true,
      holdOwner: "installation-one",
    });
    expect(() =>
      harness.service.assertDirectAccessAdmission("thread.start"),
    ).toThrow();
    expect(() =>
      harness.service.assertDirectAccessAdmission("provider.installation.get"),
    ).not.toThrow();
    expect(() =>
      harness.service.assertDirectAccessAdmission(
        "provider.installation.start",
      ),
    ).not.toThrow();
    expect(await harness.start()).toMatchObject({
      operationId: "installation-one",
      state: "installing",
    });
    await vi.waitFor(() => expect(harness.stream).toHaveBeenCalledOnce());
    expect(harness.providerRun).toHaveBeenCalledOnce();
    await expect(harness.start("installation-two")).rejects.toMatchObject({
      code: "runtime_update_busy",
    });

    harness.output.resolve();
    await vi.waitFor(() =>
      expect(harness.providerStatus).toHaveBeenCalledOnce(),
    );
    expect(await harness.get()).toMatchObject({
      operation: { state: "verifying", events: harness.events.slice(0, 2) },
      held: true,
      holdOwner: "installation-one",
    });
    expect(harness.providerStatus).toHaveBeenCalledWith(
      expect.objectContaining({ checkUpdates: false }),
    );
    harness.verification.resolve(installedStatus);
    await vi.waitFor(async () =>
      expect(await harness.get()).toMatchObject({
        operation: { state: "completed", events: harness.events },
        held: false,
        holdOwner: null,
      }),
    );
    expect(await harness.start()).toMatchObject({ state: "completed" });
    expect(harness.providerRun).toHaveBeenCalledOnce();
  });

  it("rejects reuse of an operation id with different installation inputs", async () => {
    const harness = await createInstallationHarness();
    await harness.start();

    const other = {
      ...startCommand(),
      providerId: "claude",
    } satisfies HostDaemonOnlineRpcCommand;

    await expect(
      dispatchOnlineRpcCommand(other, harness.options),
    ).rejects.toMatchObject({
      code: "provider_installation_operation_conflict",
    });
    harness.output.resolve();
    harness.verification.resolve(installedStatus);
    await vi.waitFor(async () =>
      expect(await harness.get()).toMatchObject({
        operation: { state: "completed" },
        held: false,
      }),
    );
  });

  it("records an installer failure and releases only its own hold", async () => {
    const harness = await createInstallationHarness();
    harness.providerRun.mockRejectedValueOnce(
      new Error("Fixture installation failed"),
    );
    await harness.start();
    await vi.waitFor(async () =>
      expect(await harness.get()).toMatchObject({
        operation: {
          state: "failed",
          events: [{ type: "error", message: "Fixture installation failed" }],
        },
        held: false,
        holdOwner: null,
      }),
    );
    expect(() =>
      harness.service.assertDirectAccessAdmission("thread.start"),
    ).not.toThrow();
    expect(await harness.start()).toMatchObject({ state: "failed" });
    expect(harness.providerRun).toHaveBeenCalledOnce();

    const release = vi
      .spyOn(harness.service, "releaseRuntimeUpdateHold")
      .mockImplementationOnce(() => {
        throw new Error("Fixture admission release failed");
      });

    try {
      await harness.start("installation-two");
      harness.output.resolve();
      harness.verification.resolve(installedStatus);
      await vi.waitFor(async () =>
        expect(await harness.get("installation-two")).toMatchObject({
          operation: {
            state: "failed",
            events: [
              harness.events[0],
              harness.events[1],
              { ...harness.events[2], success: false },
              { type: "error", message: "Fixture admission release failed" },
            ],
          },
          held: true,
          holdOwner: "installation-two",
        }),
      );
    } finally {
      release.mockRestore();
      harness.service.releaseRuntimeUpdateHold("installation-two");
    }
  });

  it("reports verification failure instead of installer exit success", async () => {
    const harness = await createInstallationHarness();
    await harness.start();
    harness.output.resolve();
    harness.verification.resolve({
      ...installedStatus,
      currentVersion: "1.0.0",
    });
    await vi.waitFor(async () =>
      expect(await harness.get()).toMatchObject({
        operation: {
          state: "failed",
          events: expect.arrayContaining([
            {
              type: "completed",
              provider: "codex",
              exitCode: 0,
              signal: null,
              success: false,
            },
          ]),
        },
        held: false,
      }),
    );
  });

  it("preserves output when post-install runtime invalidation fails", async () => {
    const harness = await createInstallationHarness();
    vi.spyOn(
      harness.options.runtimeManager,
      "invalidateProviderMaintenanceRuntime",
    ).mockRejectedValueOnce(new Error("Fixture runtime invalidation failed"));
    await harness.start();
    harness.output.resolve();
    harness.verification.resolve(installedStatus);
    await vi.waitFor(async () =>
      expect(await harness.get()).toMatchObject({
        operation: {
          state: "failed",
          events: [
            harness.events[0],
            harness.events[1],
            { ...harness.events[2], success: false },
            {
              type: "error",
              code: "command_failed",
              message: "Fixture runtime invalidation failed",
            },
          ],
        },
        held: false,
      }),
    );
  });

  it("uses the actual acquiring RPC count and serves status under its hold", async () => {
    const fixture = await createFixture();
    const harness = createHarness();
    let router: CommandRouter;

    const admission = fixture.createService({
      getRuntimeUpdateActivity: () => ({
        commands: router.getDirectAccessActivityCount(),
        runtimes: 0,
        terminals: 0,
        pluginHosts: 0,
        interactions: 0,
      }),
    });

    const plan =
      createDeferredPromise<
        Awaited<ReturnType<CommandDispatchOptions["providerInstallationRun"]>>
      >();

    const providerRun = vi.fn(() => plan.promise);
    router = new CommandRouter({
      ...harness.dispatchOptions({ dataDir: fixture.options.dataDir }),
      eventSink: noopEventSink,
      serverMove: admission,
      providerInstallationRun: providerRun,
    });

    const request = (command: HostDaemonRpcCommand) =>
      router.handleOnlineRpcRequest({
        type: "host-rpc.request",
        requestId: "installation-rpc",
        command,
      });

    expect(await request(startCommand())).toMatchObject({
      ok: true,
      result: { state: "installing" },
    });
    expect(await request(startCommand())).toMatchObject({
      ok: true,
      result: { state: "installing" },
    });
    expect(
      await request({
        type: "provider.installation.get",
        operationId: "installation-one",
      }),
    ).toMatchObject({
      ok: true,
      result: {
        operation: { state: "installing" },
        held: true,
        holdOwner: "installation-one",
      },
    });
    expect(
      await request({ type: "host.paths_exist", paths: ["/fixture"] }),
    ).not.toMatchObject({ ok: false, errorCode: "runtime_update_held" });
    expect(await request(createThreadStartCommandForTest())).toMatchObject({
      ok: false,
      errorCode: "runtime_update_held",
    });
    expect(
      await request({
        type: "provider.health",
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      }),
    ).toMatchObject({ ok: false, errorCode: "runtime_update_held" });
    await vi.waitFor(() => expect(providerRun).toHaveBeenCalledOnce());
    plan.resolve({
      available: false,
      message: "Fixture update is unavailable",
    });
    await vi.waitFor(async () =>
      expect(
        await request({
          type: "provider.installation.get",
          operationId: "installation-one",
        }),
      ).toMatchObject({
        ok: true,
        result: {
          operation: {
            state: "failed",
            events: [
              { type: "error", code: "provider_installation_unavailable" },
            ],
          },
          held: false,
          holdOwner: null,
        },
      }),
    );
  });

  it("drains concurrent provider probes without starving provider.installation.start or run", async () => {
    const fixture = await createFixture();
    const harness = createHarness();
    let router: CommandRouter;
    let runtimeBusy = false;
    let blockProbe = false;
    const probeStarted = createDeferredPromise<void>();
    const releaseProbe = createDeferredPromise<void>();

    const admission = fixture.createService({
      getRuntimeUpdateActivity: ({ scope }) => ({
        commands: router.getRuntimeUpdateActivityCount(scope),
        runtimes:
          (runtimeBusy ? 1 : 0) +
          harness.manager.getRuntimeUpdateActivityCount(scope),
        terminals: 0,
        pluginHosts: 0,
        interactions: 0,
      }),
      canReserveProviderUpdateDrain: ({ ownCommands }) =>
        router.getProviderExecutionCommandCount() === ownCommands &&
        !runtimeBusy &&
        harness.manager.getProviderExecutionActivityCount("provider") === 0,
    });

    const providerRun = vi.fn(async () => ({
      available: true as const,
      command: {
        command: "fixture-installer",
        args: [],
        displayCommand: "fixture-installer",
      },
      verification: { kind: "installed" as const },
    }));

    const providerStatus = vi.fn(async () => installedStatus);

    const stream = vi.fn(
      () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(
              encoder.encode(
                `${JSON.stringify({
                  type: "completed",
                  provider: "codex",
                  exitCode: 0,
                  signal: null,
                  success: true,
                })}\n`,
              ),
            );
            controller.close();
          },
        }),
    );

    router = new CommandRouter({
      ...harness.dispatchOptions({ dataDir: fixture.options.dataDir }),
      eventSink: noopEventSink,
      serverMove: admission,
      providerInstallationRun: providerRun,
      providerInstallationStatus: providerStatus,
      streamProviderInstallation: stream,
      providerHealth: async () => {
        if (blockProbe) {
          probeStarted.resolve();
          await releaseProbe.promise;
        }

        return { supported: false };
      },
    });

    const request = (command: HostDaemonOnlineRpcCommand) =>
      router.handleOnlineRpcRequest({
        type: "host-rpc.request",
        requestId: "drain-rpc",
        command,
      });

    runtimeBusy = true;
    expect(await request(startCommand("busy-runtime"))).toMatchObject({
      ok: false,
      errorCode: "runtime_update_busy",
    });
    expect(
      await request({
        type: "provider.health",
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      }),
    ).toMatchObject({ ok: true });
    runtimeBusy = false;

    blockProbe = true;

    const inflightProbe = request({
      type: "provider.health",
      providerId: "codex",
      bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
    });

    await probeStarted.promise;
    expect(await request(startCommand("drain-start"))).toMatchObject({
      ok: false,
      errorCode: "runtime_update_busy",
    });
    expect(
      await request({
        type: "provider.health",
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      }),
    ).toMatchObject({ ok: false, errorCode: "runtime_update_held" });

    releaseProbe.resolve();
    await inflightProbe;
    expect(await request(startCommand("drain-start"))).toMatchObject({
      ok: true,
      result: { state: "installing" },
    });
    await vi.waitFor(async () =>
      expect(
        await request({
          type: "provider.installation.get",
          operationId: "drain-start",
        }),
      ).toMatchObject({
        ok: true,
        result: { operation: { state: "completed" }, held: false },
      }),
    );
    expect(providerStatus).toHaveBeenCalledWith(
      expect.objectContaining({ checkUpdates: false }),
    );
  });

  it("allows provider.installation.run to wait out an in-flight probe under drain", async () => {
    const fixture = await createFixture();
    const harness = createHarness();
    let router: CommandRouter;
    const probeStarted = createDeferredPromise<void>();
    const releaseProbe = createDeferredPromise<void>();

    const admission = fixture.createService({
      getRuntimeUpdateActivity: ({ scope }) => ({
        commands: router.getRuntimeUpdateActivityCount(scope),
        runtimes: harness.manager.getRuntimeUpdateActivityCount(scope),
        terminals: 0,
        pluginHosts: 0,
        interactions: 0,
      }),
      canReserveProviderUpdateDrain: ({ ownCommands }) =>
        router.getProviderExecutionCommandCount() === ownCommands &&
        harness.manager.getProviderExecutionActivityCount("provider") === 0,
    });

    const stream = vi.fn(
      () =>
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              new TextEncoder().encode(
                `${JSON.stringify({
                  type: "completed",
                  provider: "codex",
                  exitCode: 0,
                  signal: null,
                  success: true,
                })}\n`,
              ),
            );
            controller.close();
          },
        }),
    );

    router = new CommandRouter({
      ...harness.dispatchOptions({ dataDir: fixture.options.dataDir }),
      eventSink: noopEventSink,
      serverMove: admission,
      providerInstallationRun: async () => ({
        available: true as const,
        command: {
          command: "fixture-installer",
          args: [],
          displayCommand: "fixture-installer",
        },
        verification: { kind: "installed" as const },
      }),
      providerInstallationStatus: async () => installedStatus,
      streamProviderInstallation: stream,
      providerHealth: async () => {
        probeStarted.resolve();
        await releaseProbe.promise;

        return { supported: false };
      },
    });

    const inflightProbe = router.handleOnlineRpcRequest({
      type: "host-rpc.request",
      requestId: "probe",
      command: {
        type: "provider.health",
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      },
    });

    await probeStarted.promise;

    const runPromise = router.handleOnlineRpcRequest({
      type: "host-rpc.request",
      requestId: "run",
      command: {
        type: "provider.installation.run",
        providerId: "codex",
        action: "update",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      },
    });

    await vi.waitFor(async () =>
      expect(
        await router.handleOnlineRpcRequest({
          type: "host-rpc.request",
          requestId: "fenced-probe",
          command: {
            type: "provider.health",
            providerId: "codex",
            bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
          },
        }),
      ).toMatchObject({ ok: false, errorCode: "runtime_update_held" }),
    );

    releaseProbe.resolve();
    await inflightProbe;
    expect(await runPromise).toMatchObject({
      ok: true,
      result: {
        events: [expect.objectContaining({ type: "completed", success: true })],
      },
    });
  });

  it("rejects action=install during runtime-scope holds and serializes shared npm prefix writes", async () => {
    const harness = await createInstallationHarness();

    expect(harness.service.tryAcquireRuntimeUpdateHold(0, "rt-owner")).toBe(
      true,
    );
    await expect(
      dispatchOnlineRpcCommand(
        {
          type: "provider.installation.run",
          providerId: "codex",
          action: "install",
          bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
        },
        harness.options,
      ),
    ).rejects.toThrow(/private runtime update/u);
    harness.service.releaseRuntimeUpdateHold("rt-owner");

    const npmStarted = createDeferredPromise<void>();
    const npmRelease = createDeferredPromise<void>();

    const npmOptions: CommandDispatchOptions = {
      ...harness.options,
      providerInstallationRun: vi.fn(async () => ({
        available: true as const,
        command: {
          command: "npm",
          args: ["install", "-g", "@openai/codex@latest"],
          displayCommand: "npm install -g @openai/codex@latest",
        },
        verification: { kind: "installed" as const },
      })),
      providerInstallationStatus: vi.fn(async () => installedStatus),
      streamProviderInstallation: vi.fn(
        () =>
          new ReadableStream<Uint8Array>({
            async start(controller) {
              npmStarted.resolve();
              await npmRelease.promise;
              controller.enqueue(
                new TextEncoder().encode(
                  `${JSON.stringify({
                    type: "completed",
                    provider: "codex",
                    exitCode: 0,
                    signal: null,
                    success: true,
                  })}\n`,
                ),
              );
              controller.close();
            },
          }),
      ),
    };

    const firstInstall = dispatchOnlineRpcCommand(
      {
        type: "provider.installation.run",
        providerId: "codex",
        action: "install",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      },
      npmOptions,
    );

    await npmStarted.promise;

    const secondInstall = await dispatchOnlineRpcCommand(
      {
        type: "provider.installation.run",
        providerId: "pi",
        action: "install",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      },
      npmOptions,
    );

    expect(secondInstall).toMatchObject({
      events: [
        expect.objectContaining({
          type: "error",
          provider: "pi",
          code: "provider_installation_in_progress",
        }),
      ],
    });

    npmRelease.resolve();
    await expect(firstInstall).resolves.toMatchObject({
      events: [
        expect.objectContaining({
          type: "completed",
          provider: "codex",
          success: true,
        }),
      ],
    });
  });

  it("tracks provider-scoped command counts separately in CommandRouter", async () => {
    const harness = createHarness();
    const fixture = await createFixture();
    const probeStarted = createDeferredPromise<void>();
    const probeRelease = createDeferredPromise<void>();

    const service = fixture.createService({
      getRuntimeUpdateActivity: ({ scope, providerId }) => ({
        commands: router.getRuntimeUpdateActivityCount(scope, providerId),
        runtimes: 0,
        terminals: 0,
        pluginHosts: 0,
        interactions: 0,
      }),
      canReserveProviderUpdateDrain: ({ ownCommands, providerId }) =>
        router.getProviderExecutionCommandCount(providerId) === ownCommands,
    });

    const router = new CommandRouter({
      dataDir: fixture.dataDir,
      logger: { debug: vi.fn(), warn: vi.fn() },
      runtimeManager: harness.manager,
      workspaceReads: harness.workspaceReads,
      eventSink: noopEventSink(),
      serverMove: service,
      providerHealth: async () => {
        probeStarted.resolve();
        await probeRelease.promise;

        return { supported: false };
      },
      fetchProjectAttachment: vi.fn(),
      listModels: vi.fn(),
      resolveBridgeLaunch: vi.fn(),
      refreshShellEnv: vi.fn(),
      providerUsage: vi.fn(),
      providerInstallationStatus: vi.fn(),
      providerInstallationRun: vi.fn(),
    });

    const inflight = router.handleOnlineRpcRequest({
      type: "host-rpc.request",
      requestId: "codex-probe",
      command: {
        type: "provider.health",
        providerId: "codex",
        bridgeLaunch: DISPATCH_TEST_BRIDGE_LAUNCH,
      },
    });

    await probeStarted.promise;
    expect(router.getRuntimeUpdateActivityCount("provider", "codex")).toBe(1);
    expect(
      router.getRuntimeUpdateActivityCount("provider", "claude-code"),
    ).toBe(0);
    probeRelease.resolve();
    await inflight;
    expect(router.getRuntimeUpdateActivityCount("provider", "codex")).toBe(0);
  });
});
