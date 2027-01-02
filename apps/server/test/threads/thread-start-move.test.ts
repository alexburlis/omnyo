import {
  sweepProviderEnvironment,
  cleanupEnvironment,
} from "../../src/services/environments/environment-engine.js";
import { ENVIRONMENT_HOOK_TIMEOUT_MS } from "../../src/services/environments/environment-hooks.js";
import { createDeferredPromise } from "@omnyo/test-helpers";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import { healthAnswer } from "../helpers/provider-model-catalogs.js";
import {
  verifyCopySource,
  overflowRoute,
} from "../../src/services/threads/automatic-overflow.js";
import {
  createProjectSource,
  getEnvironment,
  getPreparingEnvironment,
  updatePreparingEnvironment,
  getThread,
  hosts,
  releaseQueuedThreadMessageEditHold,
  replaceStoredThreadTabs,
  queuedThreadMessages,
  listEvents,
  setPluginKvValue,
  LOCAL_OWNER_USER_ID,
} from "@omnyo/db";
import {
  MACHINE_PING_MS,
  systemOperationEventDataSchema,
  turnScope,
  PERSONAL_PROJECT_ID,
  type MachineMetrics,
} from "@omnyo/domain";
import { appendThreadEvent } from "../../src/services/threads/thread-events.js";
import * as pluginEvents from "../../src/services/plugins/plugin-thread-events.js";
import {
  submissionContractSchema,
  submissionReceiptSchema,
} from "@omnyo/server-contract";
import type { PluginHookName, PluginHookHandler } from "@omnyo/plugin-sdk";
import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  invokePluginInline,
  setPluginHookProvider,
  type PluginHookRegistration,
} from "../../src/services/plugins/plugin-extension-bridge.js";
import { readPendingThreadStartContext } from "../../src/services/threads/dispatch-attempt.js";
import { isDispatchRequeuedRecently } from "../../src/services/threads/dispatch-hooks.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  holdQueuedMessageForEdit,
  sendQueuedMessageNow,
} from "../../src/services/threads/queued-messages.js";
import { toThreadQueuedMessage } from "../../src/services/threads/thread-queued-messages.js";
import { createThreadFromRequest } from "../../src/services/threads/thread-create.js";
import {
  hostRpcTargetProbe,
  listWaitingStartMachines,
  moveWaitingThreadStart,
  routeWaitingStartMove,
  TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  type MoveRouteContext,
  type StartMoveTargetProbe,
} from "../../src/services/threads/thread-start-move.js";
import { readThreadProvisionContext } from "../../src/services/threads/thread-startup-store.js";
import {
  seedTimelineTurns,
  timelineRequestId,
} from "../helpers/timeline-scenario.js";
import {
  existingCandidate,
  historyForMove,
} from "../../src/services/threads/existing-overflow.js";
import { patchThreadPluginMetadata, listQueuedThreadMessages } from "@omnyo/db";
import { installFakePersonalWorkspaceProvider } from "../helpers/environment-provider.js";
import { toThreadResponseFromThread } from "../../src/services/threads/thread-runtime-display.js";
import {
  installDefaultEnvironmentProviders,
  installFakeEnvironmentProvider,
} from "../helpers/environment-provider.js";
import { z } from "zod";
import { textInput } from "../helpers/prompt-input.js";
import {
  reportNextEnvironmentAttachSuccess,
  listQueuedThreadCommands,
  reportQueuedCommandError,
  waitForQueuedCommand,
  reportQueuedCommandSuccess,
} from "../helpers/commands.js";
import {
  seedHost,
  seedHostSession,
  seedSession,
  seedProjectWithSource,
  seedEnvironment,
  seedThread,
  seedQueuedMessage,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

const ORIGIN = "host-origin";

const TARGET = "host-target";

const PLUGIN = { kind: "plugin", pluginId: "concurrency-limit" } as const;

it("never inherits history transfer permission from a new-chat route", async () => {
  await withTestHarness(async (harness) => {
    configureOverflow(harness);
    expect(overflowRoute(harness.db, ORIGIN, TARGET)).toMatchObject({
      kind: "explicit",
      existingChats: "off",
    });
    configureOverflow(harness, true, "automatic");
    expect(overflowRoute(harness.db, ORIGIN, TARGET)).toMatchObject({
      kind: "explicit",
      existingChats: "automatic",
    });
    expect(overflowRoute(harness.db, ORIGIN, "elsewhere")).toEqual({
      kind: "disabled",
    });
  });
});

const readyProbe: StartMoveTargetProbe = {
  agentReady: async () => true,
  modelOffered: async () => true,
};

type HookRegistry = {
  [K in PluginHookName]: PluginHookRegistration<K>[];
};

afterEach(() => {
  setPluginHookProvider(undefined);
});

function installDispatchHook(
  handler: PluginHookHandler<"message.dispatch">,
): void {
  const registry: HookRegistry = {
    "message.dispatch": [{ pluginId: PLUGIN.pluginId, handler }],
  };

  setPluginHookProvider({
    listHooks: (hook) => registry[hook],
    invokeHook: (_record, _label, run) => invokePluginInline(run),
    decisionTimeoutMs: 10_000,
  });
}

function holdStartsOn(...heldHostIds: string[]): void {
  installDispatchHook((context) =>
    context.host !== null && heldHostIds.includes(context.host.id)
      ? { action: "wait", reason: context.host.name + " is full" }
      : { action: "proceed" },
  );
}

function seedMachines(harness: TestAppHarness): void {
  seedHostSession(harness.deps, { id: ORIGIN, name: "Origin" });
  seedHostSession(harness.deps, { id: TARGET, name: "Target" });
}

function overflowFailures(h: TestAppHarness, threadId: string) {
  const events = listEvents(h.db, { threadId });
  expect(JSON.stringify(events)).not.toContain("private diagnostic");

  return events
    .filter((event) => event.type === "system/operation")
    .map((event) =>
      systemOperationEventDataSchema.parse(JSON.parse(event.data)),
    )
    .filter(
      (event) => event.operation === "machine_placement" && event.metadata,
    )
    .map((event) => event.metadata);
}

function createPersonalChat(
  harness: TestAppHarness,
  machineChoice: "default" | "explicit",
) {
  return createThreadFromRequest(harness.deps, {
    environment: {
      type: "host",
      hostId: ORIGIN,
      workspace: { type: "personal" },
      machineChoice,
    },
    input: textInput("Plan the week"),
    origin: "app",
    projectId: PERSONAL_PROJECT_ID,
    providerId: "codex",
    startedOnBehalfOf: null,
  });
}

async function waitingChat(
  harness: TestAppHarness,
  machineChoice: "default" | "explicit" = "default",
) {
  seedMachines(harness);
  harness.hub.machineHealth.ping(TARGET, idle);
  installFakePersonalWorkspaceProvider();
  holdStartsOn(ORIGIN, TARGET);

  const thread = await createPersonalChat(harness, machineChoice);
  expect(getThread(harness.db, thread.id)?.status).toBe("pending");

  return thread;
}

function configureOverflow(
  harness: TestAppHarness,
  enabled = true,
  existingChats?: string,
  includeLocalEdits = true,
  preferProjectSources?: string[],
) {
  setPluginKvValue(
    harness.db,
    PLUGIN.pluginId,
    "configuration",
    JSON.stringify({
      overflow: {
        enabled,
        preferProjectSources,
        hosts: [],
        origins: [
          {
            hostId: ORIGIN,
            enabled: true,
            destinationHostIds: [TARGET],
            includeLocalEdits,
            existingChats,
          },
        ],
      },
    }),
  );
}

const idle = {
  cpuPercent: 1,
  gpuPercent: null,
  vramUsedBytes: null,
  vramTotalBytes: null,
  memoryUsedBytes: 1,
  memoryTotalBytes: 100,
  memoryPressurePercent: null,
  swapUsedBytes: null,
  swapTotalBytes: null,
  diskBusyPercent: null,
  diskLatencyMs: null,
  diskFreeBytes: null,
  diskTotalBytes: null,
};

function saturateOrigin(
  harness: TestAppHarness,
  load: Partial<MachineMetrics> = { cpuPercent: 100 },
) {
  const now = Date.now() - 1;

  for (const delta of [2, 1, 0])
    harness.hub.machineHealth.ping(
      ORIGIN,
      { ...idle, ...load },
      now - delta * MACHINE_PING_MS,
    );
}

describe("automatic placement", () => {
  it.each([
    ["remote", ["moved", "admit:host-target", "dispatched"]],
    ["unhealthy", ["target_unavailable", "admit:host-origin", "held"]],
    ["local", ["stay", "admit:host-origin", "dispatched"]],
    ["pinned", ["admit:host-origin", "held"]],
    ["pinned-busy", ["admit:host-origin", "queued"]],
    ["pinned-remote", ["admit:host-target", "dispatched"]],
    ["disabled", ["admit:host-origin", "held"]],
    ["failure", ["error", "admit:host-origin", "held"]],
  ] as const)("orders composer events for %s", async (scenario, expected) => {
    await withTestHarness(async (harness) => {
      seedMachines(harness);
      installFakePersonalWorkspaceProvider();
      configureOverflow(harness, scenario !== "disabled");

      if (scenario === "pinned-busy") saturateOrigin(harness);

      if (scenario !== "unhealthy")
        harness.hub.machineHealth.ping(TARGET, idle);

      const machineChoice = scenario.startsWith("pinned")
        ? "explicit"
        : "default";

      const events: string[] = [];

      const queued = vi
        .spyOn(pluginEvents, "emitPluginMessageQueued")
        .mockImplementation((entry) => {
          events.push(entry.waitingOn?.kind === "plugin" ? "held" : "queued");
        });

      const dispatched = vi
        .spyOn(pluginEvents, "emitPluginMessageDispatched")
        .mockImplementation(() => {
          events.push("dispatched");
        });

      const handler: PluginHookHandler<"message.dispatch"> = (context) => {
        events.push("admit:" + context.host?.id);

        return scenario !== "local" &&
          scenario !== "pinned-busy" &&
          context.host?.id === ORIGIN
          ? { action: "wait", reason: "Origin is full" }
          : { action: "proceed" };
      };

      handler.experimental_placeStart = async ({
        threadId,
        hostId,
        isCurrent,
      }) => {
        if (!isCurrent()) return;

        if (scenario === "local") {
          events.push("stay");

          return;
        }

        if (scenario === "failure") {
          events.push("error");
          throw new Error("Placement failed");
        }

        const result = await moveWaitingThreadStart(
          harness.deps,
          {
            threadId,
            expectedHostId: hostId,
            hostId: TARGET,
            initiator: PLUGIN,
            note: "Origin is full.",
          },
          readyProbe,
        );

        events.push(result.kind === "moved" ? "moved" : result.code);
      };

      installDispatchHook(handler);

      try {
        const contract = await harness.app.request(
          "/api/v1/submissions/contract",
        );

        const { storeId } = submissionContractSchema.parse(
          await contract.json(),
        );

        const response = await harness.app.request("/api/v1/submissions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            version: 1,
            storeId,
            submissionId: "sub_0123456789abcdef0123456789abcdef",
            attachments: [],
            action: {
              kind: "new-thread",
              thread: {
                environment:
                  scenario === "pinned-busy"
                    ? {
                        type: "provider",
                        environmentProviderId: "personal-workspace",
                        machine: { type: "existing", hostId: ORIGIN },
                        inputs: null,
                        machineChoice,
                      }
                    : {
                        type: "host",
                        hostId: scenario === "pinned-remote" ? TARGET : ORIGIN,
                        workspace: { type: "personal" },
                        machineChoice,
                      },
                input: textInput("Plan the week"),
                origin: "app",
                projectId: PERSONAL_PROJECT_ID,
                providerId: "codex",
                model: "gpt-5-mini",
              },
            },
          }),
        });

        expect(response.status).toBe(200);

        const { threadId, queuedMessageId } = submissionReceiptSchema.parse(
          await response.json(),
        );

        await vi.waitFor(() =>
          expect(
            queued.mock.calls.length + dispatched.mock.calls.length,
          ).toBeGreaterThan(0),
        );

        if (dispatched.mock.calls.length)
          await runQueuedMessageDispatch(harness.deps, {
            kind: "thread-ready",
            threadId,
          });
        expect(events).toEqual(expected);
        expect(
          (dispatched.mock.calls[0] ?? queued.mock.calls[0])?.[0].content,
        ).toMatchObject([
          {
            text: "Plan the week",
            submissionId: "sub_0123456789abcdef0123456789abcdef",
          },
        ]);

        if (scenario === "pinned-busy") {
          expect(queued.mock.calls[0]?.[0].waitingOn).toMatchObject({
            kind: "time",
            reason: expect.stringContaining(
              "Sustained CPU saturation on Origin",
            ),
          });
          expect(
            await sendQueuedMessageNow(harness.deps, {
              mode: "auto",
              queuedMessageId,
              threadId,
              overrideFailures: false,
            }),
          ).toEqual({ delivery: "sent" });
          expect(
            readThreadProvisionContext(harness.db, threadId)?.request
              .environmentIntent,
          ).toMatchObject({
            machine: { hostId: ORIGIN },
          });
        }

        expect((dispatched.mock.calls[0] ?? queued.mock.calls[0])?.[0].id).toBe(
          queuedMessageId,
        );
      } finally {
        queued.mockRestore();
        dispatched.mockRestore();
      }
    });
  });

  it("rechecks the destination Google sign-in before moving even with fresh readiness", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, { id: TARGET });

      const health = vi
        .fn()
        .mockReturnValueOnce(healthAnswer("ready"))
        .mockReturnValue(healthAnswer("unauthenticated"));

      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: ({ command }) => {
          if (command.type !== "provider.health") throw new Error(command.type);

          return health();
        },
      });
      const probe = hostRpcTargetProbe(harness.deps);
      const target = { hostId: host.id, providerId: "acp-antigravity" };
      expect(await probe.agentReady(target)).toBe(true);
      expect(await probe.agentReady(target)).toBe(false);
      expect(health).toHaveBeenCalledTimes(2);
    });
  });

  it.each(["sendAt", "editHeldUntil"] as const)(
    "does not reserve a remote slot while %s blocks a start",
    async (field) => {
      await withTestHarness(async (harness) => {
        const thread = await waitingChat(harness);
        harness.db
          .update(queuedThreadMessages)
          .set({ [field]: Date.now() + 60_000 })
          .where(eq(queuedThreadMessages.threadId, thread.id))
          .run();
        const probe = { ...readyProbe, agentReady: vi.fn(async () => true) };
        expect(
          await moveWaitingThreadStart(
            harness.deps,
            {
              threadId: thread.id,
              hostId: TARGET,
              expectedHostId: ORIGIN,
              initiator: PLUGIN,
            },
            probe,
          ),
        ).toMatchObject({ kind: "refused", code: "not_waiting" });
        expect(probe.agentReady).not.toHaveBeenCalled();
      });
    },
  );
  it("rejects direct copy selection before probing the target machine", async () => {
    await withTestHarness(async (harness) => {
      seedMachines(harness);

      const { project, source } = seedProjectWithSource(harness.deps, {
        hostId: ORIGIN,
      });

      await expect(
        createThreadFromRequest(harness.deps, {
          environment: {
            type: "provider",
            environmentProviderId: "temporary-copy",
            machine: { type: "existing", hostId: TARGET },
            inputs: {
              sourceHostId: ORIGIN,
              sourcePath: source.path,
              includeLocalEdits: true,
            },
          },
          input: textInput("Review"),
          origin: "app",
          projectId: project.id,
          providerId: "codex",
          startedOnBehalfOf: null,
        }),
      ).rejects.toThrow(/Temporary copies require/);
    });
  });
  it.each([
    [{ cpuPercent: 100 }, "Sustained CPU saturation"],
    [{ memoryPressurePercent: 96 }, "High memory pressure"],
    [{ diskBusyPercent: 100, diskLatencyMs: 100 }, "Sustained disk congestion"],
  ] as const)(
    "keeps a pinned start queued through %s and resumes once on its machine",
    async (load, reason) => {
      await withTestHarness(async (harness) => {
        seedMachines(harness);
        const provider = installFakePersonalWorkspaceProvider();
        saturateOrigin(harness, load);
        const thread = await createPersonalChat(harness, "explicit");

        const queued = () =>
          listQueuedThreadMessages(harness.db, thread.id, {
            includeClaimed: true,
          }).map(toThreadQueuedMessage);

        const first = queued()[0]!;
        expect(first.waitingOn).toEqual({
          kind: "time",
          reason: reason + " on Origin · Retrying automatically",
        });
        expect(first.sendAt).toBeGreaterThan(Date.now());
        configureOverflow(harness);
        harness.hub.machineHealth.ping(TARGET, idle);
        holdStartsOn(TARGET);
        expect(
          await moveWaitingThreadStart(
            harness.deps,
            {
              threadId: thread.id,
              hostId: TARGET,
              expectedHostId: ORIGIN,
              initiator: PLUGIN,
            },
            readyProbe,
          ),
        ).toMatchObject({ kind: "refused", code: "pinned" });

        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: first.sendAt!,
        });
        expect(queued()).toMatchObject([
          { id: first.id, failureReason: null, waitingOn: first.waitingOn },
        ]);
        expect(getThread(harness.db, thread.id)?.status).toBe("pending");
        expect(provider.contexts).toHaveLength(0);

        harness.hub.machineHealth.ping(ORIGIN, idle);
        harness.hub.unregisterDaemon(
          harness.hub.getDaemonSessionIdForHost(ORIGIN)!,
        );
        await runQueuedMessageDispatch(harness.deps, {
          kind: "time-reached",
          now: queued()[0]!.sendAt!,
        });
        expect(queued()).toMatchObject([
          {
            id: first.id,
            waitingOn: { reason: "Waiting for Origin to reconnect" },
          },
        ]);
        expect(provider.contexts).toHaveLength(0);
        seedSession(harness.deps, ORIGIN);

        const due = {
          kind: "time-reached",
          now: queued()[0]!.sendAt!,
        } as const;

        await runQueuedMessageDispatch(harness.deps, due);
        await runQueuedMessageDispatch(harness.deps, due);
        expect(await provider.waitForProvision()).toMatchObject({
          host: { id: ORIGIN },
        });
        expect(provider.contexts).toHaveLength(1);
        expect(queued()).toHaveLength(0);
      });
    },
  );

  it("keeps a pressure retry from starting after execution permission is revoked", async () => {
    await withTestHarness(async (harness) => {
      seedMachines(harness);
      const provider = installFakePersonalWorkspaceProvider();
      saturateOrigin(harness);
      const thread = await createPersonalChat(harness, "explicit");
      const [row] = listQueuedThreadMessages(harness.db, thread.id);
      harness.db
        .update(hosts)
        .set({ executionEnabled: 0 })
        .where(eq(hosts.id, ORIGIN))
        .run();
      harness.hub.machineHealth.ping(ORIGIN, idle);
      await runQueuedMessageDispatch(harness.deps, {
        kind: "time-reached",
        now: row!.sendAt!,
      });
      expect(listQueuedThreadMessages(harness.db, thread.id)).toMatchObject([
        { id: row!.id, failureReason: expect.stringContaining("not enabled") },
      ]);
      expect(getThread(harness.db, thread.id)?.status).toBe("pending");
      expect(provider.contexts).toHaveLength(0);
    });
  });

  it("only defers default placement under load with an enabled origin and a live hook", async () => {
    await withTestHarness(async (harness) => {
      seedMachines(harness);
      installFakePersonalWorkspaceProvider();
      configureOverflow(harness);
      saturateOrigin(harness);
      await expect(
        createPersonalChat(harness, "default"),
      ).rejects.toMatchObject({ status: 503 });
      holdStartsOn(ORIGIN, TARGET);
      const pinned = await createPersonalChat(harness, "explicit");
      expect(
        listQueuedThreadMessages(harness.db, pinned.id).map(
          toThreadQueuedMessage,
        ),
      ).toMatchObject([{ waitingOn: { ...PLUGIN, reason: "Origin is full" } }]);
      const thread = await createPersonalChat(harness, "default");

      const move = {
        threadId: thread.id,
        hostId: TARGET,
        expectedHostId: ORIGIN,
        initiator: PLUGIN,
      };

      const probe = { ...readyProbe, agentReady: vi.fn(async () => true) };
      expect(
        await moveWaitingThreadStart(harness.deps, move, probe),
      ).toMatchObject({ kind: "refused", code: "target_unavailable" });
      expect(probe.agentReady).not.toHaveBeenCalled();
      harness.hub.machineHealth.ping(TARGET, idle);
      expect(
        await moveWaitingThreadStart(harness.deps, move, probe),
      ).toMatchObject({ kind: "moved" });
      expect(
        readPendingThreadStartContext(harness.deps, thread.id)
          ?.environmentIntent,
      ).toMatchObject({ automaticOrigin: ORIGIN, machine: { hostId: TARGET } });
      expect(
        await moveWaitingThreadStart(
          harness.deps,
          { ...move, hostId: ORIGIN, expectedHostId: TARGET },
          probe,
        ),
      ).toMatchObject({ kind: "refused", code: "pinned" });
    });
  });
  it("rechecks a revoked grant after probes and refuses disabled execution before probing", async () => {
    await withTestHarness(async (harness) => {
      const thread = await waitingChat(harness);
      configureOverflow(harness);
      harness.hub.machineHealth.ping(TARGET, idle);

      const args = {
        threadId: thread.id,
        hostId: TARGET,
        expectedHostId: ORIGIN,
        initiator: PLUGIN,
      };

      const probe = {
        ...readyProbe,
        agentReady: vi.fn(async () => {
          configureOverflow(harness, false);

          return true;
        }),
      };

      expect(
        await moveWaitingThreadStart(harness.deps, args, probe),
      ).toMatchObject({ kind: "refused", code: "target_unavailable" });
      expect(probe.agentReady).toHaveBeenCalledTimes(1);
      configureOverflow(harness);
      harness.db
        .update(hosts)
        .set({ executionEnabled: 0 })
        .where(eq(hosts.id, TARGET))
        .run();
      expect(
        await moveWaitingThreadStart(harness.deps, args, probe),
      ).toMatchObject({ kind: "refused", code: "target_unavailable" });
      expect(probe.agentReady).toHaveBeenCalledTimes(1);
    });
  });
  it("checks the exact registered worker source and opt-in again during transfer", async () => {
    await withTestHarness(async (h) => {
      seedMachines(h);
      holdStartsOn(ORIGIN);

      const { project, source } = seedProjectWithSource(h.deps, {
        hostId: ORIGIN,
      });

      const local = createProjectSource(h.db, h.hub, {
        projectId: project.id,
        type: "local_path",
        hostId: TARGET,
        path: "/tmp/registered-worker",
      });

      const localSource = { id: local.id, path: local.path };

      const inputs = {
        sourceHostId: ORIGIN,
        sourcePath: source.path,
        includeLocalEdits: false,
        localSource,
      };

      const args = {
        projectId: project.id,
        ownerUserId: LOCAL_OWNER_USER_ID,
        hostId: TARGET,
        automaticOrigin: ORIGIN,
        inputs,
      };

      configureOverflow(h, true, undefined, false, [project.id]);
      expect(() => verifyCopySource(h.deps, args)).not.toThrow();

      const invalidInputs: Record<
        string,
        string | boolean | typeof localSource
      >[] = [
        { localSource: { ...localSource, path: "/wrong" } },
        { localSource: { ...localSource, id: "src_other" } },
        { folderSourceId: source.id },
        { includeLocalEdits: true },
      ];

      for (const change of invalidInputs) {
        expect(() =>
          verifyCopySource(h.deps, {
            ...args,
            inputs: { ...inputs, ...change },
          }),
        ).toThrow();
      }

      configureOverflow(h, true, undefined, false, ["unrelated"]);
      expect(() => verifyCopySource(h.deps, args)).toThrow();
    });
  });
  it("requires a coordinator move, registered source and current grant at transfer", async () => {
    await withTestHarness(async (harness) => {
      seedMachines(harness);

      const { project, source } = seedProjectWithSource(harness.deps, {
        hostId: ORIGIN,
      });

      holdStartsOn(ORIGIN);
      configureOverflow(harness);

      const inputs = {
        sourceHostId: ORIGIN,
        sourcePath: source.path,
        includeLocalEdits: true,
      };

      const args = {
        projectId: project.id,
        ownerUserId: LOCAL_OWNER_USER_ID,
        hostId: TARGET,
        inputs,
      };

      expect(() => verifyCopySource(harness.deps, args)).toThrow();
      const moved = { ...args, automaticOrigin: ORIGIN };
      expect(() => verifyCopySource(harness.deps, moved)).not.toThrow();
      expect(() =>
        verifyCopySource(harness.deps, {
          ...moved,
          inputs: { ...inputs, folderSourceId: "src_changed" },
        }),
      ).toThrow();
      expect(() =>
        verifyCopySource(harness.deps, {
          ...moved,
          inputs: { ...inputs, sourcePath: "/other" },
        }),
      ).toThrow();
      configureOverflow(harness, false);
      expect(() => verifyCopySource(harness.deps, moved)).toThrow();
    });
  });
});

describe("moveWaitingThreadStart", () => {
  it.each(["preflight", "held"])(
    "moves an unpinned follow-up from a non-Git project root without copying the folder (%s)",
    async (phase) => {
      await withTestHarness(async (h) => {
        seedMachines(h);
        holdStartsOn(ORIGIN);
        configureOverflow(h, true, "automatic", false);
        h.hub.machineHealth.ping(TARGET, idle);

        const { project, source } = seedProjectWithSource(h.deps, {
          hostId: ORIGIN,
        });

        const local = createProjectSource(h.db, h.hub, {
          projectId: project.id,
          type: "local_path",
          hostId: TARGET,
          path: "/tmp/worker-source",
        });

        configureOverflow(h, true, "automatic", false, [project.id]);

        const environment = seedEnvironment(h.deps, {
          hostId: ORIGIN,
          projectId: project.id,
          path: source.path,
          isGitRepo: false,
          environmentProviderId: "project-checkout",
          environmentProviderPluginId: "environment-project-checkout",
        });

        const thread = seedThread(h.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });

        seedTimelineTurns(h.db, thread, {
          itemsPerTurn: [0],
          completeLastTurn: true,
        });

        const previous = {
          threadId: thread.id,
          environmentId: environment.id,
          scope: turnScope("turn-1"),
        };

        appendThreadEvent(h.deps, {
          ...previous,
          type: "system/git-activity",
          data: {
            workspacePath: source.path + "/nested",
            activity: {
              commits: [
                {
                  sha: "a".repeat(40),
                  subject: "omitted subject",
                  kind: "commit",
                  branch: "main",
                  replacedSha: null,
                  committedAt: 1,
                  remoteRefs: [],
                },
              ],
              pushes: [],
              remotes: [],
            },
          },
        });
        appendThreadEvent(h.deps, {
          ...previous,
          type: "system/userQuestion/lifecycle",
          data: {
            interactionId: "q1",
            providerId: "codex",
            providerRequestId: "request",
            status: "resolved",
            payload: {
              kind: "user_question",
              questions: [
                {
                  id: "q",
                  prompt: "Which repo?",
                  multiSelect: false,
                  allowFreeText: true,
                  options: [{ label: "Nested", value: "nested" }],
                },
              ],
            },
            resolution: {
              kind: "user_answer",
              answers: {
                q: { selected: ["nested"], freeText: "private answer" },
              },
            },
            statusReason: null,
          },
        });
        appendThreadEvent(h.deps, {
          ...previous,
          type: "turn/plan/updated",
          data: {
            providerThreadId: "provider",
            plan: [{ step: "Verify", status: "pending" }],
          },
        });
        seedQueuedMessage(h.deps, {
          threadId: thread.id,
          content: textInput("Next question"),
          waitingOn:
            phase === "preflight"
              ? { kind: "thread-busy", starting: true }
              : {
                  kind: "plugin",
                  pluginId: PLUGIN.pluginId,
                  reason: "6 of 6 running",
                },
        });
        expect(existingCandidate(h.deps, thread, TARGET)).toBeNull();
        patchThreadPluginMetadata(h.db, {
          threadId: thread.id,
          pluginId: PLUGIN.pluginId,
          set: { machinePinned: false },
          remove: [],
        });

        const provider = installFakeEnvironmentProvider({
          id: "temporary-copy",
          pluginId: "environment-temporary-copy",
          displayName: "Copy",
          requires: {
            projectCheckout: false,
            gitCheckout: false,
            gitRemote: false,
            projectless: false,
          },
          inputs: z.object({}).passthrough(),
          decide: () => ({
            action: "ready",
            environment: {
              type: "host",
              hostId: TARGET,
              path: "/tmp/agent-workspace",
              ownsPath: true,
            },
          }),
        });

        const args = {
          threadId: thread.id,
          initiator: PLUGIN,
          expectedHostId: ORIGIN,
          hostId: TARGET,
        };

        if (phase === "preflight") {
          // INVARIANT: An ordinary call cannot move an unheld row outside its admission.
          expect(
            await moveWaitingThreadStart(h.deps, args, readyProbe),
          ).toMatchObject({ kind: "refused" });
          const events: string[] = [];

          const handler: PluginHookHandler<"message.dispatch"> = ({ host }) => {
            events.push("admit:" + host?.id);

            return host?.id === TARGET
              ? { action: "proceed" }
              : { action: "wait", reason: "Full" };
          };

          handler.experimental_placeStart = async ({ isCurrent }) => {
            if (!isCurrent()) return;

            const result = await moveWaitingThreadStart(
              h.deps,
              args,
              readyProbe,
            );

            events.push(result.kind);
          };

          installDispatchHook(handler);

          const drain = runQueuedMessageDispatch(h.deps, {
            kind: "thread-ready",
            threadId: thread.id,
          });

          await vi.waitFor(() =>
            expect(events).toEqual(["moved", "admit:" + TARGET]),
          );
          await drain;
        } else {
          expect(
            await moveWaitingThreadStart(h.deps, args, readyProbe),
          ).toMatchObject({ kind: "moved" });
        }

        expect(await provider.waitForProvision()).toMatchObject({
          host: { id: TARGET },
          inputs: { sourceHostId: ORIGIN, folderSourceId: source.id },
        });

        const attach = await waitForQueuedCommand(
          h,
          (q) => q.command.type === "environment.attach",
          4000,
        );

        expect(attach.row.hostId).toBe(TARGET);
        await reportQueuedCommandSuccess(h, attach, {
          path: "/tmp/agent-workspace",
          isGitRepo: false,
          isWorktree: false,
          branchName: null,
          defaultBranch: null,
          transcript: [],
        });

        const start = await waitForQueuedCommand(
          h,
          (q) => q.command.type === "thread.start",
          4000,
        );

        expect(start.row.hostId).toBe(TARGET);
        expect(start.command).toMatchObject({
          instructions: expect.stringContaining(
            "registered source " + local.id,
          ),
        });
        expect(start.command).toMatchObject({
          threadId: thread.id,
          instructions: expect.stringContaining(
            `omnyo run --no-request-access --machine ${ORIGIN} --source ${source.id}`,
          ),
          input: [
            { text: expect.stringContaining("User message 1") },
            { text: "Next question" },
          ],
        });

        if (
          start.command.type !== "thread.start" ||
          start.command.input[0]?.type !== "text"
        )
          throw new Error("Missing move history");
        const history = start.command.input[0].text;
        expect(history).not.toContain("omitted subject");
        expect(history).not.toContain("private answer");
        expect(JSON.parse(history.split("\n").at(-1)!)).toMatchObject({
          handoff: {
            version: 1,
            origin: {
              projectId: project.id,
              hostId: ORIGIN,
              environmentId: environment.id,
              sourceId: source.id,
              workspace: "folder",
            },
            task: {
              plan: [{ step: "Verify", status: "pending" }],
              userMessageSeqs: [expect.any(Number)],
            },
            decisions: [{ question: "Which repo?", choices: ["Nested"] }],
            recentGitActivity: {
              relativeDirectory: "nested",
              commit: "a".repeat(40),
              branch: "main",
            },
          },
        });
        expect(
          listQueuedThreadMessages(h.db, thread.id, { includeClaimed: true }),
        ).toHaveLength(0);
        await reportQueuedCommandSuccess(h, start, {
          providerThreadId: "destination-session",
        });
      });
    },
  );
  it.each(["copy", "disconnect", "timeout"])(
    "returns an automatic start to the original queue on %s and starts there once",
    async (failure) => {
      await withTestHarness(async (h) => {
        const thread = await waitingChat(h);
        configureOverflow(h);
        h.hub.machineHealth.ping(TARGET, idle);
        const original = readPendingThreadStartContext(h.deps, thread.id);

        const provider = installFakePersonalWorkspaceProvider(({ host }) =>
          host?.id === TARGET
            ? {
                action: "reject",
                message:
                  "The selected source commit changed during the transfer.",
              }
            : { action: "wait", reason: "Preparing original workspace" },
        );

        installDispatchHook(({ host }) => {
          if (host?.id === ORIGIN)
            return { action: "wait", reason: "Origin is full" };

          if (failure === "disconnect")
            h.hub.unregisterDaemon(h.hub.getDaemonSessionIdForHost(TARGET)!);

          if (failure === "timeout")
            h.hub.machineHealth.command(TARGET, "timeout");

          return { action: "proceed" };
        });

        const args = {
          threadId: thread.id,
          hostId: TARGET,
          expectedHostId: ORIGIN,
          initiator: PLUGIN,
        };

        expect(
          await moveWaitingThreadStart(h.deps, args, readyProbe),
        ).toMatchObject({ kind: "moved" });
        await vi.waitFor(
          () => {
            expect(
              readPendingThreadStartContext(h.deps, thread.id),
            ).toMatchObject({
              environmentIntent: original?.environmentIntent,
              machinePinned: true,
              moveNote: null,
            });
            expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
              {
                waitingOn: expect.stringContaining("Origin is full"),
                claimedAt: null,
                failureReason: null,
              },
            ]);
          },
          { timeout: 4000 },
        );
        expect(provider.contexts).toHaveLength(failure === "copy" ? 1 : 0);

        if (failure === "copy")
          expect(overflowFailures(h, thread.id)).toMatchObject([
            { stage: "provisioning", errorCode: "copy_source_changed" },
          ]);
        expect(getThread(h.db, thread.id)?.status).toBe("pending");
        expect(
          await moveWaitingThreadStart(h.deps, args, readyProbe),
        ).toMatchObject({ kind: "refused", code: "pinned" });
        registerHostRpcResponder(h, {
          hostId: ORIGIN,
          sessionId: h.hub.getDaemonSessionIdForHost(ORIGIN)!,
          handle: ({ command }) => {
            if (command.type !== "provider.health")
              throw new Error(command.type);

            return healthAnswer("ready");
          },
        });
        holdStartsOn();
        await vi.waitFor(
          () => expect(isDispatchRequeuedRecently(thread.id)).toBe(false),
          { timeout: 2500 },
        );
        await runQueuedMessageDispatch(h.deps, { kind: "plugin-recheck" });
        await vi.waitFor(() => {
          expect(getThread(h.db, thread.id)?.status).toBe("starting");
          expect(
            provider.contexts.filter((c) => c.host?.id === ORIGIN),
          ).toHaveLength(1);
        });
        expect(
          readThreadProvisionContext(h.db, thread.id)?.request.input,
        ).toMatchObject([{ text: "Plan the week" }]);
        expect(
          listQueuedThreadMessages(h.db, thread.id, { includeClaimed: true }),
        ).toHaveLength(0);
        expect(
          listEvents(h.db, { threadId: thread.id }).filter(
            (e) => e.type === "system/error",
          ),
        ).toHaveLength(0);
      });
    },
  );

  it.each([
    { git: false, fail: false },
    { git: true, fail: false },
    { git: true, fail: true },
    { git: false, fail: false, prefer: true, edits: false },
    { git: true, fail: false, prefer: true, edits: false },
    { git: true, fail: true, prefer: true, edits: false },
    { git: true, fail: false, prefer: true, edits: true },
  ])(
    "selects the right copy and preserves the original checkout for %o",
    async ({ git, fail, prefer = false, edits = true }) => {
      await withTestHarness(async (h) => {
        seedMachines(h);

        if (fail) holdStartsOn(ORIGIN);
        else holdStartsOn(ORIGIN, TARGET);
        h.hub.machineHealth.ping(TARGET, idle);

        const { project, source } = seedProjectWithSource(h.deps, {
          hostId: ORIGIN,
        });

        const worker = createProjectSource(h.db, h.hub, {
          projectId: project.id,
          type: "local_path",
          hostId: TARGET,
          path: "/tmp/registered-worker",
        });

        configureOverflow(
          h,
          true,
          undefined,
          edits,
          prefer ? [project.id] : undefined,
        );

        const thread = await createThreadFromRequest(h.deps, {
          environment: {
            type: "provider",
            environmentProviderId: "project-checkout",
            machine: { type: "existing", hostId: ORIGIN },
            machineChoice: "default",
            inputs: { path: source.path },
          },
          input: textInput("Investigate the issue"),
          origin: "app",
          projectId: project.id,
          providerId: "codex",
          startedOnBehalfOf: null,
        });

        const held = fail && !prefer;
        const gate = createDeferredPromise<void>();

        const removing = vi.fn(async () => {
          if (held) await gate.promise;

          return { status: "removed" as const };
        });

        installFakeEnvironmentProvider({
          remove: removing,
          id: "temporary-copy",
          pluginId: "environment-temporary-copy",
          displayName: "Copy",
          requires: {
            projectCheckout: false,
            gitCheckout: false,
            gitRemote: false,
            projectless: false,
          },
          inputs: z.object({}).passthrough(),
          decide: () =>
            fail
              ? {
                  action: "reject",
                  message:
                    "Could not copy the project: ENOSPC, write /private diagnostic",
                }
              : { action: "wait", reason: "Testing" },
        });

        const move = moveWaitingThreadStart(
          h.deps,
          {
            threadId: thread.id,
            hostId: TARGET,
            expectedHostId: ORIGIN,
            initiator: PLUGIN,
          },
          readyProbe,
        );

        const check = await waitForQueuedCommand(
          h,
          (q) => q.command.type === "host.paths_exist",
        );

        expect(check.row.hostId).toBe(ORIGIN);
        await reportQueuedCommandSuccess(h, check, {
          existence: {
            [source.path + "/."]: true,
            [source.path + "/.git"]: git,
          },
        });
        expect(await move).toMatchObject({ kind: "moved" });

        if (held) {
          try {
            await vi.waitFor(() => expect(removing).toHaveBeenCalledOnce());
            const retry = listQueuedThreadMessages(h.db, thread.id)[0]!;

            const later = seedQueuedMessage(h.deps, {
              threadId: thread.id,
              content: textInput("Follow up"),
            });

            const work = () =>
              toThreadResponseFromThread(h.deps, {
                thread: getThread(h.db, thread.id)!,
              }).work;

            expect(work()?.primary.label).toBe("waiting");
            expect(work()?.notices).toMatchObject([
              { code: "workspace-cleanup", title: "Cleaning up on Target" },
            ]);

            const clock = vi
              .spyOn(Date, "now")
              .mockReturnValue(Date.now() + ENVIRONMENT_HOOK_TIMEOUT_MS + 1);

            try {
              expect(work()?.notices).toMatchObject([
                { title: "Cleanup needs attention", severity: "warning" },
              ]);
            } finally {
              clock.mockRestore();
            }

            const hook = vi.fn(() => ({ action: "proceed" as const }));

            installDispatchHook(hook);
            await runQueuedMessageDispatch(h.deps, {
              kind: "thread-ready",
              threadId: thread.id,
            });

            for (const id of [retry.id, later.id]) {
              expect(
                await sendQueuedMessageNow(h.deps, {
                  threadId: thread.id,
                  queuedMessageId: id,
                  overrideFailures: true,
                  mode: "auto",
                }),
              ).toMatchObject({ delivery: "queued" });
            }

            expect(hook).not.toHaveBeenCalled();
            expect(
              listQueuedThreadMessages(h.db, thread.id).map((r) => r.id),
            ).toEqual([retry.id, later.id]);
            expect(removing).toHaveBeenCalledOnce();

            const otherEnvironment = seedEnvironment(h.deps, {
              projectId: project.id,
              hostId: ORIGIN,
              path: "/tmp/independent-checkout",
            });

            const other = seedThread(h.deps, {
              projectId: project.id,
              environmentId: otherEnvironment.id,
              status: "idle",
            });

            seedQueuedMessage(h.deps, {
              threadId: other.id,
              content: textInput("Another request"),
            });

            const drain = runQueuedMessageDispatch(h.deps, {
              kind: "thread-ready",
              threadId: other.id,
            });

            const competitor = await waitForQueuedCommand(
              h,
              (q) =>
                q.command.type === "thread.start" &&
                q.command.threadId === other.id,
              4000,
            );

            expect(competitor.row.hostId).toBe(ORIGIN);
            expect(
              listQueuedThreadCommands(h, "thread.start", thread.id),
            ).toHaveLength(0);
            await reportQueuedCommandSuccess(h, competitor, {
              providerThreadId: "other-session",
            });
            await drain;
          } finally {
            holdStartsOn(ORIGIN);
            gate.resolve();
          }
        }

        if (fail) {
          await vi.waitFor(
            () => {
              expect(
                readPendingThreadStartContext(h.deps, thread.id),
              ).toMatchObject({
                machinePinned: true,
                environmentIntent: {
                  environmentProviderId: "project-checkout",
                  machine: { hostId: ORIGIN },
                  inputs: { path: source.path },
                },
              });
              expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
                {
                  content: expect.stringContaining("Investigate the issue"),
                  waitingOn: expect.stringContaining("Origin"),
                },
                ...(held
                  ? [{ content: expect.stringContaining("Follow up") }]
                  : []),
              ]);
            },
            { timeout: 3000 },
          );

          if (held) {
            const retired = getPreparingEnvironment(h.db, thread.id)!;

            expect(retired.teardownStatus).toBe("removed");
            expect(
              toThreadResponseFromThread(h.deps, {
                thread: getThread(h.db, thread.id)!,
              }).work?.notices,
            ).toMatchObject([{ title: "Origin is full" }]);
            installDefaultEnvironmentProviders();
            registerHostRpcResponder(h, {
              restoreCommandCaptureAfterResponse: true,
              hostId: ORIGIN,
              sessionId: h.hub.getDaemonSessionIdForHost(ORIGIN)!,
              handle: ({ command }) => {
                if (command.type !== "provider.health")
                  throw new Error(command.type);

                return healthAnswer("ready");
              },
            });
            holdStartsOn();
            await vi.waitFor(
              () => expect(isDispatchRequeuedRecently(thread.id)).toBe(false),
              { timeout: 2500 },
            );
            await runQueuedMessageDispatch(h.deps, { kind: "plugin-recheck" });
            await reportNextEnvironmentAttachSuccess(h, thread.id);

            const start = await waitForQueuedCommand(
              h,
              (q) => q.command.type === "thread.start",
              4000,
            );

            expect(start.row.hostId).toBe(ORIGIN);
            expect(start.command).toMatchObject({
              threadId: thread.id,
              input: [{ text: "Investigate the issue" }],
            });
            await reportQueuedCommandSuccess(h, start, {
              providerThreadId: "recovered-session",
            });
            await runQueuedMessageDispatch(h.deps, {
              kind: "thread-ready",
              threadId: thread.id,
            });
            expect(
              listQueuedThreadCommands(h, "thread.start", thread.id),
            ).toHaveLength(0);
            expect(getThread(h.db, thread.id)?.environmentId).not.toBe(
              retired.id,
            );
            expect(getEnvironment(h.db, retired.id)).toMatchObject({
              ownerThreadId: null,
              teardownStatus: "removed",
            });
            expect(overflowFailures(h, thread.id)).toMatchObject([
              {
                stage: "provisioning",
                errorCode: "ENOSPC",
                targetHostId: TARGET,
                environmentId: retired.id,
                attempt: retired.attempt,
              },
            ]);
            expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
              { content: expect.stringContaining("Follow up") },
            ]);
          }

          return;
        }

        const intent = readPendingThreadStartContext(
          h.deps,
          thread.id,
        )?.environmentIntent;

        expect(intent).toMatchObject({
          automaticOrigin: ORIGIN,
          inputs: { sourcePath: source.path, sourceHostId: ORIGIN },
        });

        if (git && prefer && !edits)
          expect(intent).toHaveProperty("inputs.localSource", {
            id: worker.id,
            path: worker.path,
          });
        else expect(intent).not.toHaveProperty("inputs.localSource");

        if (git) expect(intent).not.toHaveProperty("inputs.folderSourceId");
        else expect(intent).toHaveProperty("inputs.folderSourceId", source.id);
      });
    },
  );
  it("isolates a failed host probe from other destinations", async () => {
    await withTestHarness(async (h) => {
      const thread = await waitingChat(h);
      seedHostSession(h.deps, { id: "host-broken", name: "Broken" });

      const listing = await listWaitingStartMachines(
        h.deps,
        { threadId: thread.id, initiator: PLUGIN },
        {
          ...readyProbe,
          agentReady: async ({ hostId }) => {
            if (hostId === "host-broken") throw new Error("private diagnostic");

            return true;
          },
        },
      );

      expect(listing.machines).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ hostId: TARGET, eligible: true }),
          expect.objectContaining({ hostId: "host-broken", eligible: false }),
        ]),
      );
      expect(JSON.stringify(listing)).not.toContain("private diagnostic");
    });
  });

  function followUp(
    h: TestAppHarness,
    ready = false,
    status: "idle" | "error" = "idle",
    remove?: Parameters<typeof installFakePersonalWorkspaceProvider>[1],
  ) {
    seedMachines(h);
    installFakePersonalWorkspaceProvider(
      ready
        ? () => ({
            action: "ready",
            environment: {
              type: "host",
              hostId: TARGET,
              path: "/tmp/overflow-destination",
            },
          })
        : undefined,
      remove,
    );
    holdStartsOn(ORIGIN);
    configureOverflow(h, true, "include-older");
    h.hub.machineHealth.ping(TARGET, idle);

    const environment = seedEnvironment(h.deps, {
      hostId: ORIGIN,
      projectId: PERSONAL_PROJECT_ID,
      environmentProviderId: "personal-workspace",
    });

    const thread = seedThread(h.deps, {
      projectId: PERSONAL_PROJECT_ID,
      environmentId: environment.id,
      status,
    });

    seedTimelineTurns(h.db, thread, {
      itemsPerTurn: [0],
      completeLastTurn: true,
    });
    const prior = { requestId: timelineRequestId(1) };

    const row = seedQueuedMessage(h.deps, {
      threadId: thread.id,
      content: textInput("Next question"),
      waitingOn: { kind: "plugin", pluginId: PLUGIN.pluginId, reason: "Full" },
    });

    return {
      thread,
      row,
      prior,
      args: {
        threadId: thread.id,
        hostId: TARGET,
        expectedHostId: ORIGIN,
        initiator: PLUGIN,
      },
    };
  }

  it("keeps background and lifecycle-owned work on its original machine", async () => {
    await withTestHarness(async (h) => {
      const { thread } = followUp(h);
      expect(existingCandidate(h.deps, thread, TARGET)).not.toBeNull();

      for (const props of [
        { lifecycleOwnerThreadId: "owner" },
        { pluginHome: true },
        { quiet: true },
      ])
        expect(
          existingCandidate(h.deps, { ...thread, ...props }, TARGET),
        ).toBeNull();
    });
  });

  it("rechecks the browser owner during a move and allows overflow after the tab closes", async () => {
    await withTestHarness(async (h) => {
      const { thread, row, args } = followUp(h);

      const tab = {
        id: "console",
        kind: "browser",
        environmentId: null,
        title: null,
        url: "https://example.test/",
      };

      const save = (expectedRevision: number, tabs: unknown[]) =>
        replaceStoredThreadTabs(h.db, {
          threadId: thread.id,
          expectedRevision,
          tabsJson: JSON.stringify(tabs),
        });

      save(0, [tab]);
      expect(existingCandidate(h.deps, thread, TARGET)).not.toBeNull();

      const result = await moveWaitingThreadStart(h.deps, args, {
        ...readyProbe,
        modelOffered: async () => {
          save(1, [
            {
              ...tab,
              desktopTarget: {
                hostId: ORIGIN,
                instanceId: "desktop",
                generation: "one",
              },
            },
          ]);

          return true;
        },
      });

      expect(result.kind).toBe("refused");

      const canMove = async (initiator: typeof PLUGIN | { kind: "person" }) => {
        const listing = await listWaitingStartMachines(
          h.deps,
          { threadId: thread.id, initiator },
          readyProbe,
        );

        return listing.machines.find((machine) => machine.hostId === TARGET)
          ?.eligible;
      };

      expect(await canMove(PLUGIN)).toBe(false);
      expect(await canMove({ kind: "person" })).toBe(true);
      expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
        { id: row.id, content: row.content, claimedAt: null },
      ]);
      expect(getThread(h.db, thread.id)?.environmentId).toBe(
        thread.environmentId,
      );

      save(2, []);
      expect(await canMove(PLUGIN)).toBe(true);
    });
  });

  it("only includes unknown machine choices with explicit consent and never overrides a pin", async () => {
    await withTestHarness(async (h) => {
      const { thread, args } = followUp(h);
      configureOverflow(h, true, "automatic");
      expect(existingCandidate(h.deps, thread, TARGET)).toBeNull();
      patchThreadPluginMetadata(h.db, {
        threadId: thread.id,
        pluginId: PLUGIN.pluginId,
        set: { machinePinned: false },
        remove: [],
      });
      expect(existingCandidate(h.deps, thread, TARGET)).not.toBeNull();
      configureOverflow(h, true, "include-older");
      patchThreadPluginMetadata(h.db, {
        threadId: thread.id,
        pluginId: PLUGIN.pluginId,
        set: { machinePinned: true },
        remove: [],
      });
      expect(
        await moveWaitingThreadStart(h.deps, args, readyProbe),
      ).toMatchObject({ kind: "refused" });
    });
  });
  it.each(["before", "during"])(
    "keeps a follow-up editable when a hold begins %s the machine probe",
    async (when) => {
      await withTestHarness(async (h) => {
        const { thread, row, args } = followUp(h);

        const hold = () =>
          holdQueuedMessageForEdit(h.deps, {
            threadId: thread.id,
            queuedMessageId: row.id,
          });

        if (when === "before") hold();

        const probe = vi.fn(async () => {
          if (when === "during") hold();

          return true;
        });

        const result = await moveWaitingThreadStart(h.deps, args, {
          ...readyProbe,
          agentReady: probe,
        });

        expect(result.kind).toBe("refused");
        expect(probe).toHaveBeenCalledTimes(when === "before" ? 0 : 1);
        expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
          { id: row.id, content: row.content, claimedAt: null },
        ]);
        expect(existingCandidate(h.deps, thread, TARGET)).toBeNull();
        expect(
          releaseQueuedThreadMessageEditHold(h.db, {
            threadId: thread.id,
            id: row.id,
          }),
        ).toBe(true);
        expect(existingCandidate(h.deps, thread, TARGET)?.row.id).toBe(row.id);
      });
    },
  );

  it("keeps a follow-up on its machine if the history grant changes during probing", async () => {
    await withTestHarness(async (h) => {
      const { thread, args, row } = followUp(h);
      expect(
        await moveWaitingThreadStart(h.deps, args, {
          ...readyProbe,
          modelOffered: async () => {
            configureOverflow(h);

            return true;
          },
        }),
      ).toMatchObject({ kind: "refused" });
      expect(listQueuedThreadMessages(h.db, thread.id)[0]?.id).toBe(row.id);
      expect(getThread(h.db, thread.id)?.environmentId).toBe(
        thread.environmentId,
      );
    });
  });
  it.each([
    { includeLocalEdits: false, dirty: true },
    { includeLocalEdits: false, dirty: false },
    { includeLocalEdits: true, dirty: true },
  ])(
    "preserves the original Git checkout during preparation with %o",
    async ({ includeLocalEdits, dirty }) => {
      await withTestHarness(async (h) => {
        seedMachines(h);
        holdStartsOn(ORIGIN);
        configureOverflow(h, true, "include-older", includeLocalEdits);
        h.hub.machineHealth.ping(TARGET, idle);

        const { project, source } = seedProjectWithSource(h.deps, {
          hostId: ORIGIN,
        });

        const environment = seedEnvironment(h.deps, {
          hostId: ORIGIN,
          projectId: project.id,
          path: source.path,
          environmentProviderId: "project-checkout",
          environmentProviderPluginId: "environment-project-checkout",
        });

        const thread = seedThread(h.deps, {
          projectId: project.id,
          environmentId: environment.id,
        });

        seedTimelineTurns(h.db, thread, {
          itemsPerTurn: [0],
          completeLastTurn: true,
        });
        seedQueuedMessage(h.deps, {
          threadId: thread.id,
          content: textInput("Next question"),
          waitingOn: {
            kind: "plugin",
            pluginId: PLUGIN.pluginId,
            reason: "Full",
          },
        });

        const provider = installFakeEnvironmentProvider({
          id: "temporary-copy",
          pluginId: "environment-temporary-copy",
          displayName: "Copy",
          requires: {
            projectCheckout: false,
            gitCheckout: false,
            gitRemote: false,
            projectless: false,
          },
          inputs: z.object({}).passthrough(),
          decide: () => ({ action: "wait", reason: "Testing copy" }),
        });

        const args = {
          threadId: thread.id,
          initiator: PLUGIN,
          expectedHostId: ORIGIN,
          hostId: TARGET,
        };

        const move = moveWaitingThreadStart(h.deps, args, readyProbe);

        if (!includeLocalEdits) {
          const status = await waitForQueuedCommand(
            h,
            (q) => q.command.type === "workspace.status",
          );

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

          if (dirty) {
            expect(await move).toMatchObject({
              kind: "refused",
              code: "not_movable",
            });
            expect(listQueuedThreadMessages(h.db, thread.id)).toHaveLength(1);
            expect(getThread(h.db, thread.id)?.environmentId).toBe(
              environment.id,
            );

            return;
          }
        }

        expect(await move).toMatchObject({ kind: "moved" });
        expect(await provider.waitForProvision()).toMatchObject({
          host: { id: TARGET },
          environment: null,
          inputs: {
            sourcePath: source.path,
            sourceHostId: ORIGIN,
            includeLocalEdits,
          },
        });
        expect(getThread(h.db, thread.id)?.environmentId).toBe(environment.id);
      });
    },
  );
  it.each([
    ["Host is not connected", "host_offline"],
    [
      "The overflow machine is unavailable.",
      "overflow_destination_unavailable",
    ],
    ["Could not copy the project: cancelled", "cancelled"],
    ["private diagnostic", "environment_provider_rejected"],
  ])(
    "returns a failed follow-up copy without re-sending the transferred history on %s",
    async (message, errorCode) => {
      await withTestHarness(async (h) => {
        const { thread, args } = followUp(h);
        installFakePersonalWorkspaceProvider(() => ({
          action: "reject",
          message,
        }));
        expect(
          await moveWaitingThreadStart(h.deps, args, readyProbe),
        ).toMatchObject({ kind: "moved" });
        await vi.waitFor(
          () =>
            expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
              {
                waitingOn: expect.stringContaining("Origin is full"),
                content: expect.stringContaining("Next question"),
              },
            ]),
          { timeout: 4000 },
        );
        expect(getThread(h.db, thread.id)).toMatchObject({
          status: "idle",
          environmentId: thread.environmentId,
        });
        expect(
          listQueuedThreadMessages(h.db, thread.id)[0]?.content,
        ).not.toContain("User message 1");
        expect(existingCandidate(h.deps, thread, TARGET)).toBeNull();
        expect(readThreadProvisionContext(h.db, thread.id)).toBeNull();
        expect(overflowFailures(h, thread.id)).toMatchObject([
          { stage: "provisioning", errorCode, targetHostId: TARGET },
        ]);
      });
    },
  );
  it("retains a failed attachment until cleanup succeeds, including exhaustion and explicit recovery", async () => {
    await withTestHarness(async (h) => {
      let repaired = false;

      const remove = vi.fn(async () =>
        repaired
          ? { status: "removed" as const }
          : { status: "failed" as const, message: "Copy not verified" },
      );

      const { thread, args } = followUp(h, true, "idle", remove);
      expect(
        await moveWaitingThreadStart(h.deps, args, readyProbe),
      ).toMatchObject({ kind: "moved" });

      const attach = await waitForQueuedCommand(
        h,
        (q) => q.command.type === "environment.attach",
        4000,
      );

      const id = getThread(h.db, thread.id)!.environmentId!;
      expect(id).not.toBe(thread.environmentId);
      expect(getPreparingEnvironment(h.db, thread.id)).toBeNull();

      const work = () =>
        toThreadResponseFromThread(h.deps, {
          thread: getThread(h.db, thread.id)!,
        }).work;

      await reportQueuedCommandError(h, attach, {
        errorCode: "host_offline",
        errorMessage: "Host is not connected",
      });
      await vi.waitFor(() =>
        expect(getEnvironment(h.db, id)).toMatchObject({
          ownerThreadId: thread.id,
          teardownStatus: "failed",
        }),
      );
      const retry = listQueuedThreadMessages(h.db, thread.id)[0]!;

      for (let attempt = 1; attempt < 5; attempt++) {
        const row = getEnvironment(h.db, id)!;
        expect(row.teardownAttempt).toBe(attempt);
        expect(row.retireAt).toBeGreaterThan(Date.now());
        expect(work()?.notices).toMatchObject([
          { title: "Cleanup on Target failed", retryAt: row.retireAt },
        ]);
        await sweepProviderEnvironment(h.deps, id);
        expect(remove).toHaveBeenCalledTimes(attempt);
        expect(
          updatePreparingEnvironment(h.db, {
            ...row,
            retireAt: Date.now() - 1,
          }),
        ).toBe(true);
        await sweepProviderEnvironment(h.deps, id);
      }

      await sweepProviderEnvironment(h.deps, id);
      expect(remove).toHaveBeenCalledTimes(5);
      expect(work()?.notices).toMatchObject([
        {
          title: "Cleanup needs attention",
          severity: "warning",
          text: expect.stringContaining("5 attempts"),
        },
      ]);
      expect(getThread(h.db, thread.id)?.environmentId).toBe(
        thread.environmentId,
      );
      expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
        { id: retry.id, claimedAt: null },
      ]);
      repaired = true;
      expect(cleanupEnvironment(h.deps, id, { hookStopped: false })).toBe(true);
      await vi.waitFor(() =>
        expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
          {
            id: retry.id,
            waitingOn: expect.stringContaining("Origin is full"),
          },
        ]),
      );
      expect(getEnvironment(h.db, id)?.teardownStatus).toBe("removed");
      expect(remove).toHaveBeenCalledTimes(6);
    });
  });
  it("queues a follow-up on the original environment when attachment fails", async () => {
    await withTestHarness(async (h) => {
      const { thread, args } = followUp(h, true);
      expect(
        await moveWaitingThreadStart(h.deps, args, readyProbe),
      ).toMatchObject({ kind: "moved" });

      const attach = await waitForQueuedCommand(
        h,
        (q) => q.command.type === "environment.attach",
        4000,
      );

      await reportQueuedCommandError(h, attach, {
        errorCode: "host_offline",
        errorMessage: "private diagnostic",
      });
      await vi.waitFor(() =>
        expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
          { waitingOn: expect.stringContaining("Origin is full") },
        ]),
      );
      expect(getThread(h.db, thread.id)).toMatchObject({
        status: "idle",
        environmentId: thread.environmentId,
      });
      expect(overflowFailures(h, thread.id)).toMatchObject([
        { stage: "attach", errorCode: "host_offline", targetHostId: TARGET },
      ]);
    });
  });
  it("does not deliver prior history after permission is revoked during setup", async () => {
    await withTestHarness(async (h) => {
      const { thread, args } = followUp(h, true);
      expect(
        await moveWaitingThreadStart(h.deps, args, readyProbe),
      ).toMatchObject({ kind: "moved" });
      await waitForQueuedCommand(
        h,
        (q) => q.command.type === "environment.attach",
        4000,
      );
      configureOverflow(h);
      await reportNextEnvironmentAttachSuccess(h, thread.id);
      await vi.waitFor(
        () => expect(getThread(h.db, thread.id)?.status).toBe("idle"),
        { timeout: 4000 },
      );
      expect(listQueuedThreadMessages(h.db, thread.id)).toMatchObject([
        { content: expect.stringContaining("Next question") },
      ]);
      expect(
        listQueuedThreadMessages(h.db, thread.id)[0]?.content,
      ).not.toContain("User message 1");
      expect(getThread(h.db, thread.id)?.environmentId).toBe(
        thread.environmentId,
      );
      expect(readThreadProvisionContext(h.db, thread.id)).toBeNull();
    });
  });
  it("requires the existing transfer grant even for a manual move", async () => {
    await withTestHarness(async (h) => {
      const { thread, args } = followUp(h, true);
      configureOverflow(h, false);
      const manual = { ...args, initiator: { kind: "person" as const } };

      const listing = await listWaitingStartMachines(
        h.deps,
        manual,
        readyProbe,
      );

      expect(listing.machines.some((machine) => machine.eligible)).toBe(false);
      expect(
        await moveWaitingThreadStart(h.deps, manual, readyProbe),
      ).toMatchObject({ kind: "refused" });
      expect(getThread(h.db, thread.id)?.environmentId).toBe(
        thread.environmentId,
      );
    });
  });
  it.each([PLUGIN, { kind: "person" as const }])(
    "attaches on the destination and starts a fresh session under the same chat ID for $kind",
    async (initiator) => {
      await withTestHarness(async (h) => {
        const fixture = followUp(h, true);
        const { thread } = fixture;
        const args = { ...fixture.args, initiator };

        const listing = await listWaitingStartMachines(
          h.deps,
          args,
          readyProbe,
        );

        expect(listing.originHostId).toBe(ORIGIN);
        expect(
          listing.machines.find((machine) => machine.hostId === TARGET)
            ?.eligible,
        ).toBe(true);
        expect(
          await moveWaitingThreadStart(h.deps, args, readyProbe),
        ).toMatchObject({ kind: "moved" });

        const attach = await waitForQueuedCommand(
          h,
          (q) => q.command.type === "environment.attach",
          4000,
        );

        expect(attach.row.hostId).toBe(TARGET);
        await reportNextEnvironmentAttachSuccess(h, thread.id);

        const start = await waitForQueuedCommand(
          h,
          (q) => q.command.type === "thread.start",
          4000,
        );

        expect(start.row.hostId).toBe(TARGET);
        expect(start.command).toMatchObject({
          threadId: thread.id,
          input: [
            { text: expect.stringContaining("User message 1") },
            { text: "Next question" },
          ],
        });
        expect(getThread(h.db, thread.id)?.environmentId).not.toBe(
          thread.environmentId,
        );
        await reportQueuedCommandSuccess(h, start, {
          providerThreadId: "destination-session",
        });
      });
    },
  );
  it.each(["inline", "retry"])(
    "admits a waiting %s once with prior text only in the provider input",
    async (kind) => {
      await withTestHarness(async (h) => {
        const { thread, args, row, prior } = followUp(
          h,
          false,
          kind === "retry" ? "error" : "idle",
        );

        if (kind === "retry")
          h.db
            .update(queuedThreadMessages)
            .set({
              payloadKind: "retry",
              retryOfTurnRequestId: prior.requestId,
              retryAttempt: 2,
              retryReason: "manual",
            })
            .where(eq(queuedThreadMessages.id, row.id))
            .run();
        const candidate = existingCandidate(h.deps, thread, TARGET);
        expect(candidate).not.toBeNull();
        expect(historyForMove(h.db, thread, candidate!.seq)).toMatchObject({
          text: expect.stringContaining("User message 1"),
        });
        expect(
          await moveWaitingThreadStart(h.deps, args, readyProbe),
        ).toMatchObject({ kind: "moved" });
        await vi.waitFor(
          () => expect(getThread(h.db, thread.id)?.status).toBe("starting"),
          { timeout: 5000 },
        );
        expect(
          listEvents(h.db, { threadId: thread.id })
            .filter((e) => e.type === "system/error")
            .map((e) => e.data),
        ).toEqual([]);
        const provision = readThreadProvisionContext(h.db, thread.id);
        expect(provision?.request.environmentIntent).toMatchObject({
          automaticOrigin: ORIGIN,
          machine: { hostId: TARGET },
        });
        expect(provision?.request.input).toMatchObject([
          {
            visibility: "agent-only",
            text: expect.stringContaining("User message 1"),
          },
          { text: "Next question" },
        ]);
        expect(
          listQueuedThreadMessages(h.db, thread.id, { includeClaimed: true }),
        ).toHaveLength(0);
        expect(
          await moveWaitingThreadStart(h.deps, args, readyProbe),
        ).toMatchObject({ kind: "refused" });

        const requests = listEvents(h.db, { threadId: thread.id }).filter(
          (e) => e.type === "client/turn/requested",
        );

        expect(requests).toHaveLength(2);
        expect(requests[1]!.data).not.toContain("User message 1");

        if (kind === "retry")
          expect(requests[1]!.data).toContain(prior.requestId);
      });
    },
  );
  it("starts a waiting chat on a free machine without waiting out the requeue pacing", async () => {
    await withTestHarness(async (harness) => {
      seedMachines(harness);
      harness.hub.machineHealth.ping(TARGET, idle);
      installFakePersonalWorkspaceProvider();
      holdStartsOn(ORIGIN);

      const thread = await createPersonalChat(harness, "default");
      await runQueuedMessageDispatch(harness.deps, { kind: "plugin-recheck" });

      expect(getThread(harness.db, thread.id)?.status).toBe("pending");
      expect(isDispatchRequeuedRecently(thread.id)).toBe(true);

      const result = await moveWaitingThreadStart(
        harness.deps,
        {
          threadId: thread.id,
          hostId: TARGET,
          expectedHostId: ORIGIN,
          initiator: PLUGIN,
          note: "Started on Target because Origin was full.",
        },
        readyProbe,
      );

      expect(result).toEqual({
        kind: "moved",
        threadId: thread.id,
        fromHostId: ORIGIN,
        toHostId: TARGET,
        environmentProviderId: "personal-workspace",
      });

      await vi.waitFor(
        () => expect(getThread(harness.db, thread.id)?.status).toBe("starting"),
        { timeout: 5_000 },
      );
      expect(
        readThreadProvisionContext(harness.db, thread.id)?.request
          .environmentIntent,
      ).toMatchObject({
        type: "provider",
        machine: { type: "existing", hostId: TARGET },
      });
      expect(
        JSON.stringify(
          listEvents(harness.db, { threadId: thread.id }).filter(
            (event) => event.type === "system/thread-provisioning",
          ),
        ),
      ).toContain("Started on Target because Origin was full.");

      const moves = await harness.app.request(
        "/api/v1/threads/" + thread.id + "/machine-moves",
      );

      expect(await moves.json()).toEqual([
        expect.objectContaining({
          message: "Started on Target because Origin was full.",
        }),
      ]);

      const operations = listEvents(harness.db, { threadId: thread.id })
        .filter(
          (event) =>
            event.type === "system/operation" && event.scopeKind === "thread",
        )
        .map((event) => JSON.parse(event.data) as unknown);

      expect(operations).toContainEqual(
        expect.objectContaining({
          operation: "machine_placement",
          status: "completed",
          message: "Started on Target because Origin was full.",
        }),
      );
    });
  });

  it("keeps a pinned chat away from plugins but lets a person move it", async () => {
    await withTestHarness(async (harness) => {
      const thread = await waitingChat(harness, "explicit");

      const byPlugin = await moveWaitingThreadStart(
        harness.deps,
        {
          threadId: thread.id,
          hostId: TARGET,
          expectedHostId: ORIGIN,
          initiator: PLUGIN,
        },
        readyProbe,
      );

      expect(byPlugin).toMatchObject({ kind: "refused", code: "pinned" });

      const byPerson = await moveWaitingThreadStart(
        harness.deps,
        {
          threadId: thread.id,
          hostId: TARGET,
          expectedHostId: ORIGIN,
          initiator: { kind: "person" },
        },
        readyProbe,
      );

      expect(byPerson).toMatchObject({ kind: "moved", toHostId: TARGET });

      const [moved] = listQueuedThreadMessages(harness.db, thread.id, {
        includeClaimed: true,
      });

      expect(moved?.waitingOn).toBeNull();
      expect(moved?.waitHolder).toBeNull();
      await vi.waitFor(() =>
        expect(
          listQueuedThreadMessages(harness.db, thread.id)[0]?.waitingOn,
        ).toContain("Target"),
      );

      const pending = readPendingThreadStartContext(harness.deps, thread.id);
      expect(pending?.machinePinned).toBe(true);
      expect(pending?.moveNote).toBe("Moved from Origin to Target.");
      expect(pending?.environmentIntent).toMatchObject({
        machine: { type: "existing", hostId: TARGET },
      });
    });
  });

  it("records an unpinned default chat as movable by plugins", async () => {
    await withTestHarness(async (harness) => {
      const thread = await waitingChat(harness, "default");

      expect(
        readPendingThreadStartContext(harness.deps, thread.id)?.machinePinned,
      ).toBe(false);
    });
  });

  it.each([
    {
      name: "a stale expected machine",
      code: "machine_changed",
      args: { hostId: TARGET, expectedHostId: "host-elsewhere" },
      probe: readyProbe,
    },
    {
      name: "the machine it already waits on",
      code: "same_machine",
      args: { hostId: ORIGIN, expectedHostId: ORIGIN },
      probe: readyProbe,
    },
    {
      name: "an agent that is not ready there",
      code: "agent_not_ready",
      args: { hostId: TARGET, expectedHostId: ORIGIN },
      probe: { ...readyProbe, agentReady: async () => false },
    },
    {
      name: "a model the machine does not offer",
      code: "model_unavailable",
      args: { hostId: TARGET, expectedHostId: ORIGIN },
      probe: { ...readyProbe, modelOffered: async () => false },
    },
  ])("refuses $name", async ({ code, args, probe }) => {
    await withTestHarness(async (harness) => {
      const thread = await waitingChat(harness);

      const result = await moveWaitingThreadStart(
        harness.deps,
        { threadId: thread.id, initiator: PLUGIN, ...args },
        probe,
      );

      expect(result).toMatchObject({ kind: "refused", code });
      expect(
        readPendingThreadStartContext(harness.deps, thread.id)
          ?.environmentIntent,
      ).toMatchObject({ machine: { type: "existing", hostId: ORIGIN } });
    });
  });

  it("refuses a machine whose permission ceiling is below the chat's mode", async () => {
    await withTestHarness(async (harness) => {
      const thread = await waitingChat(harness);

      harness.db
        .update(hosts)
        .set({ maxPermissionMode: "accept-edits" })
        .where(eq(hosts.id, TARGET))
        .run();

      const result = await moveWaitingThreadStart(
        harness.deps,
        {
          threadId: thread.id,
          hostId: TARGET,
          expectedHostId: ORIGIN,
          initiator: PLUGIN,
        },
        readyProbe,
      );

      expect(result).toMatchObject({
        kind: "refused",
        code: "permission_ceiling",
      });
    });
  });

  it("refuses a disconnected machine", async () => {
    await withTestHarness(async (harness) => {
      const thread = await waitingChat(harness);
      seedHost(harness.deps, { id: "host-offline", name: "Offline" });

      const result = await moveWaitingThreadStart(
        harness.deps,
        {
          threadId: thread.id,
          hostId: "host-offline",
          expectedHostId: ORIGIN,
          initiator: PLUGIN,
        },
        readyProbe,
      );

      expect(result).toMatchObject({
        kind: "refused",
        code: "target_unavailable",
      });
    });
  });

  it("refuses a chat that already started", async () => {
    await withTestHarness(async (harness) => {
      seedMachines(harness);
      installFakePersonalWorkspaceProvider();
      holdStartsOn();

      const thread = await createPersonalChat(harness, "default");

      const result = await moveWaitingThreadStart(
        harness.deps,
        {
          threadId: thread.id,
          hostId: TARGET,
          expectedHostId: ORIGIN,
          initiator: PLUGIN,
        },
        readyProbe,
      );

      expect(result).toMatchObject({ kind: "refused", code: "not_waiting" });
    });
  });
});

describe("start-machine routes", () => {
  it("returns refusals as typed results and lists why each machine is ineligible", async () => {
    await withTestHarness(async (harness) => {
      const thread = await waitingChat(harness, "explicit");

      const moved = await harness.app.request(
        `/api/v1/threads/${thread.id}/start-machine`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            hostId: TARGET,
            expectedHostId: ORIGIN,
            initiator: PLUGIN,
          }),
        },
      );

      expect(moved.status).toBe(200);
      expect(await moved.json()).toMatchObject({
        kind: "refused",
        code: "pinned",
      });

      const listed = await harness.app.request(
        `/api/v1/threads/${thread.id}/start-machines?pluginId=${PLUGIN.pluginId}`,
      );

      expect(listed.status).toBe(200);
      expect(await listed.json()).toEqual({
        originHostId: ORIGIN,
        machines: [
          {
            hostId: TARGET,
            name: "Target",
            eligible: false,
            environmentProviderId: null,
            reason: "This chat is pinned to its machine.",
          },
        ],
      });
    });
  });
});

describe("routeWaitingStartMove", () => {
  const base: MoveRouteContext = {
    inputs: { branch: { kind: "default" } },
    originHostId: ORIGIN,
    originSourcePath: "/Users/developer/projects/app",
    targetHasCheckout: false,
    temporaryCopyAvailable: false,
  };

  it.each(["git-worktree", "project-checkout"])(
    "uses a single copy-back route for %s on a warm receiver",
    (provider) => {
      const inputs = provider === "git-worktree" ? base.inputs : {};
      expect(
        routeWaitingStartMove(provider, {
          ...base,
          inputs,
          targetHasCheckout: true,
          temporaryCopyAvailable: true,
          includeLocalEdits: true,
        }),
      ).toMatchObject({
        environmentProviderId: "temporary-copy",
        inputs: {
          sourceHostId: ORIGIN,
          sourcePath: base.originSourcePath,
          includeLocalEdits: true,
          worktree:
            provider === "git-worktree"
              ? base.inputs
              : { branch: { kind: "named", name: "HEAD" } },
        },
      });
    },
  );

  it.each([
    {
      name: "a personal workspace keeps its inputs",
      provider: "personal-workspace",
      context: { ...base, inputs: null },
      route: { environmentProviderId: "personal-workspace", inputs: null },
    },
    {
      name: "a worktree moves to a machine with a checkout",
      provider: "git-worktree",
      context: { ...base, targetHasCheckout: true },
      route: {
        environmentProviderId: "git-worktree",
        inputs: { branch: { kind: "default" } },
      },
    },
    {
      name: "a worktree becomes a temporary copy without a checkout",
      provider: "git-worktree",
      context: { ...base, temporaryCopyAvailable: true },
      route: {
        environmentProviderId: TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
        inputs: {
          sourceHostId: ORIGIN,
          sourcePath: "/Users/developer/projects/app",
          worktree: { branch: { kind: "default" } },
        },
      },
    },
  ])("$name", ({ provider, context, route }) => {
    expect(routeWaitingStartMove(provider, context)).toEqual(route);
  });

  it.each([
    {
      name: "an adopted folder",
      provider: "git-worktree",
      context: {
        ...base,
        inputs: { kind: "existing", path: "/Users/developer/w" },
        targetHasCheckout: true,
      },
      code: "not_movable",
    },
    {
      name: "a worktree with nowhere to put its code",
      provider: "git-worktree",
      context: base,
      code: "no_checkout",
    },
    {
      name: "a chat in the machine's own checkout",
      provider: "project-checkout",
      context: base,
      code: "not_movable",
    },
  ])("refuses $name", ({ provider, context, code }) => {
    expect(routeWaitingStartMove(provider, context)).toMatchObject({
      kind: "refused",
      code,
    });
  });
});
