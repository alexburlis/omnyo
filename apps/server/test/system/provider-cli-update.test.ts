import { eq } from "drizzle-orm";
import {
  getThread,
  getAppSettings,
  setAppSettings,
  listEvents,
  listQueuedThreadMessages,
  threads,
} from "@omnyo/db";
import {
  providerCliInstallEventSchema,
  type HostDaemonOnlineRpcRequestMessage,
  type ProviderInstallationOperation,
} from "@omnyo/host-daemon-contract";
import { describe, expect, it, vi } from "vitest";
import { installProviderModelCatalogPrewarm } from "../../src/services/providers/provider-model-catalog-prewarm.js";
import {
  beginProviderCliStartup,
  requestAutomaticProviderCliInstall,
  sweepAutomaticProviderCliUpdates,
  whenProviderCliStartupSettled,
} from "../../src/services/system/provider-cli-startup.js";
import {
  isHostUpdateDraining,
  reserveHostUpdateDrain,
} from "../../src/services/system/server-update-drain.js";
import { runQueuedMessageDispatch } from "../../src/services/threads/queued-message-dispatch.js";
import {
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import {
  EMPTY_WORKSPACE_AGENT_CONTEXT,
  currentWorkspaceIdentity,
  registerHostRpcResponder,
  type HostRpcHandlerResult,
} from "../helpers/host-rpc.js";
import {
  seedHostSession,
  seedThread,
  seedThreadFixture,
  seedThreadRuntimeState,
  seedTurnStarted,
} from "../helpers/seed.js";
import { withTestHarness, type TestAppHarness } from "../helpers/test-app.js";

function deferred() {
  let resolve = () => {};

  const promise = new Promise<void>((accept) => {
    resolve = accept;
  });

  return { promise, resolve };
}

function seedRunningThread(
  harness: TestAppHarness,
  id: string,
  status: "active" | "idle" = "active",
) {
  const fixture = seedThreadFixture(harness, {
    session: { id },
    thread: { status },
  });

  seedThreadRuntimeState(harness.deps, {
    threadId: fixture.thread.id,
    environmentId: fixture.environment.id,
    providerThreadId: "provider-cli-update-thread",
    inputText: "Finish the requested task",
    model: "gpt-5",
    permissionMode: "auto",
    reasoningLevel: "high",
    serviceTier: "default",
  });
  seedTurnStarted(harness.deps, {
    threadId: fixture.thread.id,
    environmentId: fixture.environment.id,
    providerThreadId: "provider-cli-update-thread",
    turnId: "provider-cli-update-turn",
  });

  return fixture;
}

function startUpdate(harness: TestAppHarness, hostId: string) {
  return harness.app.request(`/api/v1/hosts/${hostId}/provider-clis/install`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      provider: "codex",
      actionKind: "update",
      confirmInterruptingThreads: true,
    }),
  });
}

function readEvents(text: string) {
  return text
    .split("\n")
    .filter(Boolean)
    .map((line) => providerCliInstallEventSchema.parse(JSON.parse(line)));
}

function operationFor(
  command: Extract<
    HostDaemonOnlineRpcRequestMessage["command"],
    { type: "provider.installation.start" }
  >,
  state: ProviderInstallationOperation["state"],
): ProviderInstallationOperation {
  return {
    operationId: command.operationId,
    providerId: command.providerId,
    action: command.action,
    state,
    events:
      state === "completed"
        ? [
            {
              type: "completed",
              provider: command.providerId,
              exitCode: 0,
              signal: null,
              success: true,
            },
          ]
        : state === "failed"
          ? [
              {
                type: "error",
                provider: command.providerId,
                code: "provider_installation_verification_failed",
                message: "The installed version did not change.",
              },
            ]
          : [],
  };
}

function startupStatus(providerId: string): HostRpcHandlerResult {
  return {
    ok: true,
    result: {
      executableName: "codex",
      executablePath: "/bin/codex",
      installed: providerId === "codex",
      installSource: "external",
      currentVersion: "1.0.0",
      latestVersion: "2.0.0",
      minimumSupportedVersion: null,
      npmPackageName: null,
      npmGlobalPackageVersion: null,
      installAction: {
        kind: "update",
        label: "Update",
        command: "codex update",
      },
      needsUpdate: true,
      versionUnsupported: false,
    },
  };
}

function contextResponse(
  request: HostDaemonOnlineRpcRequestMessage,
): HostRpcHandlerResult {
  if (request.command.type === "host.prepare_workspace_identity_v1") {
    return {
      ok: true,
      result: currentWorkspaceIdentity(request.command.rootPath),
    };
  }

  if (request.command.type === "host.read_workspace_agent_context") {
    return { ok: true, result: EMPTY_WORKSPACE_AGENT_CONTEXT };
  }

  throw new Error(`Unexpected RPC ${request.command.type}`);
}

describe("provider CLI Update now", () => {
  it("does not hold or inspect a machine when startup updates are disabled", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedRunningThread(harness, "startup-disabled", "idle");
      setAppSettings(harness.db, {
        ...getAppSettings(harness.db),
        autoUpdateProviderClisOnStartup: false,
      });
      await beginProviderCliStartup(
        harness.deps,
        fixture.host.id,
        fixture.session.id,
      );
      expect(isHostUpdateDraining(harness.deps, fixture.host.id)).toBe(false);
    });
  });

  it.each(["ready", "timeout", "verification"] as const)(
    "handles startup admission without interrupting chats (%s)",
    async (scenario) => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedRunningThread(
          harness,
          "startup-" + scenario,
          "idle",
        );

        const operationIds: string[] = [];
        let operation: ProviderInstallationOperation | null = null;
        const now = Date.now();
        let elapsed = 0;

        const clock = vi
          .spyOn(Date, "now")
          .mockImplementation(() => now + elapsed);

        const reason = "Worker activity prevents a provider update: commands 3";

        const responder = registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle({ command }) {
            if (command.type === "provider.health")
              return { ok: true, result: { supported: false } };

            if (command.type === "provider.installation.status")
              return startupStatus(command.providerId);

            if (command.type === "provider.installation.start") {
              operationIds.push(command.operationId);

              if (
                scenario === "timeout" ||
                (scenario === "ready" && operationIds.length === 1)
              ) {
                if (operationIds.length === 2) elapsed = 30_000;

                return {
                  ok: false,
                  errorCode: "runtime_update_busy",
                  errorMessage:
                    operationIds.length === 1
                      ? "Worker is busy"
                      : reason + "\nignored diagnostic detail",
                };
              }

              operation = operationFor(
                command,
                scenario === "verification" ? "failed" : "completed",
              );

              return { ok: true, result: operation };
            }

            if (command.type === "provider.installation.get")
              return {
                ok: true,
                result: { operation, held: false, holdOwner: null },
              };
            throw new Error("Unexpected RPC " + command.type);
          },
        });

        try {
          await beginProviderCliStartup(harness.deps, host.id, session.id);
        } finally {
          clock.mockRestore();
        }

        expect(operationIds).toHaveLength(scenario === "verification" ? 1 : 2);
        expect(new Set(operationIds).size).toBe(1);
        expect(isHostUpdateDraining(harness.deps, host.id)).toBe(false);
        expect(
          responder.requests.some(
            ({ command }) => command.type === "thread.stop",
          ),
        ).toBe(false);

        const response = await harness.app.request(
          `/api/v1/hosts/${host.id}/provider-clis/status`,
        );

        expect(response.status).toBe(200);
        const failure = (await response.json()).codex.startupUpdateError;

        if (scenario === "ready") expect(failure).toBeUndefined();
        else
          expect(failure).toBe(
            "Automatic CLI update failed. " +
              (scenario === "timeout"
                ? reason
                : "The installed version did not change."),
          );
      });
    },
  );

  it.each(["completed", "failed"] as const)(
    "holds startup dispatch through a %s provider update",
    async (outcome) => {
      await withTestHarness(async (harness) => {
        const fixture = seedRunningThread(
          harness,
          `startup-${outcome}`,
          "idle",
        );

        const statusReady = deferred();
        const finish = deferred();
        let operation: ProviderInstallationOperation | null = null;

        const responder = registerHostRpcResponder(harness, {
          hostId: fixture.host.id,
          sessionId: fixture.session.id,
          async handle(request) {
            if (request.command.type === "provider.health")
              return { ok: true, result: { supported: false } };

            if (request.command.type === "provider.installation.status")
              return startupStatus(request.command.providerId);

            if (request.command.type === "provider.installation.start") {
              operation = operationFor(request.command, "installing");

              return { ok: true, result: operation };
            }

            if (request.command.type === "provider.installation.get") {
              statusReady.resolve();
              await finish.promise;

              if (operation === null) throw new Error("Update did not start");
              operation = {
                ...operation,
                state: outcome,
                events: [
                  {
                    type: "completed",
                    provider: "codex",
                    success: outcome === "completed",
                    exitCode: outcome === "completed" ? 0 : 1,
                    signal: null,
                  },
                ],
              };

              return {
                ok: true,
                result: { operation, held: false, holdOwner: null },
              };
            }

            return contextResponse(request);
          },
        });

        const startup = beginProviderCliStartup(
          harness.deps,
          fixture.host.id,
          fixture.session.id,
        );

        expect(isHostUpdateDraining(harness.deps, fixture.host.id)).toBe(true);
        expect(
          beginProviderCliStartup(
            harness.deps,
            fixture.host.id,
            fixture.session.id,
          ),
        ).toBe(startup);
        await statusReady.promise;
        expect(isHostUpdateDraining(harness.deps, fixture.host.id)).toBe(true);
        expect(
          responder.requests.filter(
            ({ command }) => command.type === "provider.installation.start",
          ),
        ).toHaveLength(1);
        finish.resolve();
        await startup;
        expect(isHostUpdateDraining(harness.deps, fixture.host.id)).toBe(false);
        await beginProviderCliStartup(
          harness.deps,
          fixture.host.id,
          fixture.session.id,
        );
        expect(
          responder.requests.filter(
            ({ command }) => command.type === "provider.installation.start",
          ),
        ).toHaveLength(outcome === "completed" ? 1 : 2);

        const statusResponse = await harness.app.request(
          `/api/v1/hosts/${fixture.host.id}/provider-clis/status`,
        );

        expect(statusResponse.status).toBe(200);
        const statuses = await statusResponse.json();

        if (outcome === "failed")
          expect(statuses.codex.startupUpdateError).toContain(
            "exited with code 1",
          );
        else expect(statuses.codex.startupUpdateError).toBeUndefined();
      });
    },
  );
  it("reconciles an uncertain update on the same session with latest CLIs and automatic updates disabled", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "startup-pending-existing",
      });

      const observed = deferred();
      const finish = deferred();
      let loseResponse = true;
      let restoreClock = () => {};

      let operation: ProviderInstallationOperation | null = null;

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        async handle(request) {
          if (request.command.type === "provider.installation.status")
            return {
              ok: true,
              result: {
                executableName: "codex",
                executablePath: "/bin/codex",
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
              },
            };

          if (request.command.type === "provider.health")
            return { ok: true, result: { supported: false } };

          if (request.command.type === "provider.installation.start") {
            operation = operationFor(request.command, "installing");

            return { ok: true, result: operation };
          }

          if (request.command.type === "provider.installation.get") {
            if (loseResponse) {
              loseResponse = false;

              const now = vi
                .spyOn(Date, "now")
                .mockReturnValue(Date.now() + 16 * 60_000);

              restoreClock = () => now.mockRestore();

              return {
                ok: true,
                result: {
                  operation: null,
                  held: true,
                  holdOwner: request.command.operationId,
                },
              };
            }

            observed.resolve();
            await finish.promise;

            if (operation === null) throw new Error("No installation");
            operation = {
              ...operation,
              state: "completed",
              events: [
                {
                  type: "completed",
                  provider: "codex",
                  success: true,
                  exitCode: 0,
                  signal: null,
                },
              ],
            };

            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };
          }

          return contextResponse(request);
        },
      });

      await beginProviderCliStartup(harness.deps, host.id, session.id);
      const first = await startUpdate(harness, host.id);

      try {
        expect(readEvents(await first.text())).toContainEqual(
          expect.objectContaining({
            type: "error",
            code: "provider_cli_update_outcome_unknown",
          }),
        );
      } finally {
        restoreClock();
      }

      setAppSettings(harness.db, {
        ...getAppSettings(harness.db),
        autoUpdateProviderClisOnStartup: false,
      });

      const reconnect = beginProviderCliStartup(
        harness.deps,
        host.id,
        session.id,
      );

      expect(isHostUpdateDraining(harness.deps, host.id)).toBe(true);
      await observed.promise;
      finish.resolve();
      await reconnect;
      expect(isHostUpdateDraining(harness.deps, host.id)).toBe(false);
      expect(
        responder.requests.filter(
          ({ command }) => command.type === "provider.installation.start",
        ),
      ).toHaveLength(1);
    });
  });

  it("surfaces failed status checks and clears the failure after all installed CLIs are verified current", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "startup-status-unavailable",
      });

      let statusUnavailable = true;

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle(request) {
          if (
            !statusUnavailable &&
            request.command.type === "provider.installation.status"
          )
            return {
              ok: true,
              result: {
                executableName: "codex",
                executablePath: "/bin/codex",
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
              },
            };

          if (request.command.type === "provider.health")
            return { ok: true, result: { supported: false } };

          return {
            ok: false,
            errorCode: "provider_status_failed",
            errorMessage: "The version query failed",
          };
        },
      });

      await beginProviderCliStartup(harness.deps, host.id, session.id);
      expect(isHostUpdateDraining(harness.deps, host.id)).toBe(false);

      const response = await harness.app.request(
        `/api/v1/hosts/${host.id}/provider-clis/status`,
      );

      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        code: "provider_cli_startup_failed",
        message: "Automatic CLI update failed. The version query failed",
      });
      statusUnavailable = false;

      const rechecked = await harness.app.request(
        `/api/v1/hosts/${host.id}/provider-clis/status`,
      );

      expect(rechecked.status).toBe(200);

      const statuses = await rechecked.json();

      expect(statuses.codex.startupUpdateError).toBeUndefined();
      expect(
        responder.requests.some(
          ({ command }) => command.type === "provider.installation.start",
        ),
      ).toBe(false);
    });
  });

  it("holds new messages only on the selected machine", async () => {
    await withTestHarness(async (harness) => {
      const selected = seedRunningThread(
        harness,
        "cli-queued-selected",
        "idle",
      );

      const unrelated = seedRunningThread(
        harness,
        "cli-queued-unrelated",
        "idle",
      );

      const release = reserveHostUpdateDrain(harness.db, selected.host.id);

      const send = (threadId: string) =>
        harness.app.request(`/api/v1/threads/${threadId}/send`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            mode: "start",
            input: [{ type: "text", text: "A new task" }],
          }),
        });

      const held = await send(selected.thread.id);
      expect(held.status).toBe(200);
      expect(await held.json()).toMatchObject({
        delivery: "queued",
        queuedMessage: { waitingOn: { kind: "server-update" } },
      });
      const running = await send(unrelated.thread.id);
      expect(running.status).toBe(200);
      expect(await running.json()).toMatchObject({ delivery: "sent" });
      expect(getThread(harness.db, unrelated.thread.id)?.status).toBe("active");

      await runQueuedMessageDispatch(harness.deps, {
        kind: "idle-recovery",
        now: Date.now(),
      });
      expect(getThread(harness.db, selected.thread.id)?.status).toBe("idle");
      release();
      await runQueuedMessageDispatch(harness.deps, {
        kind: "idle-recovery",
        now: Date.now(),
      });
      expect(getThread(harness.db, selected.thread.id)?.status).toBe("active");
      expect(listQueuedThreadMessages(harness.db, selected.thread.id)).toEqual(
        [],
      );
    });
  });

  it("updates a provider on an older worker whose protocol is accepted", async () => {
    await withTestHarness({ appVersion: "1.0.50" }, async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "cli-older-runtime",
      });

      harness.hub.recordDaemonSessionRuntimeUpdate(session.id, {
        runtimeVersion: "1.0.49",
        automaticUpdates: true,
      });
      let operation: ProviderInstallationOperation | null = null;

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle(request) {
          if (request.command.type === "provider.installation.start") {
            operation = operationFor(request.command, "completed");

            return { ok: true, result: operation };
          }

          if (request.command.type === "provider.installation.get")
            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };

          return contextResponse(request);
        },
      });

      const response = await startUpdate(harness, host.id);

      expect(response.status).toBe(200);
      expect(readEvents(await response.text())).toContainEqual(
        expect.objectContaining({ type: "completed", success: true }),
      );
      expect(
        responder.requests.filter(
          ({ command }) => command.type === "provider.installation.start",
        ),
      ).toHaveLength(1);
      expect(isHostUpdateDraining(harness.deps, host.id)).toBe(false);
      expect(harness.hub.getDaemonSessionIdForHost(host.id)).toBe(session.id);
      expect(harness.hub.getDaemonSessionRuntimeVersion(session.id)).toBe(
        "1.0.49",
      );
    });
  });

  it.each(["completed", "failed", "busy-then-completed"] as const)(
    "pauses only the selected machine and resumes once after %s",
    async (scenario) => {
      await withTestHarness(async (harness) => {
        const outcome = scenario === "failed" ? "failed" : "completed";
        const selected = seedRunningThread(harness, `cli-selected-${outcome}`);

        const unrelated = seedRunningThread(
          harness,
          `cli-unrelated-${outcome}`,
        );

        const installing = deferred();
        const finish = deferred();
        let operation: ProviderInstallationOperation | null = null;
        let refused = false;

        const requestsBefore = listEvents(harness.db, {
          threadId: selected.thread.id,
        }).filter((event) => event.type === "client/turn/requested");

        const register = () =>
          registerHostRpcResponder(harness, {
            hostId: selected.host.id,
            sessionId: selected.session.id,
            async handle(request) {
              if (request.command.type === "provider.installation.start") {
                if (scenario === "busy-then-completed" && !refused) {
                  refused = true;

                  return {
                    ok: false,
                    errorCode: "runtime_update_busy",
                    errorMessage: "A provider status read is still running.",
                  };
                }

                operation = operationFor(request.command, "installing");

                return { ok: true, result: operation };
              }

              if (request.command.type === "provider.installation.get") {
                installing.resolve();
                await finish.promise;

                if (operation === null)
                  throw new Error("Installation did not start");
                operation = {
                  ...operation,
                  state: outcome,
                  events:
                    outcome === "completed"
                      ? [
                          {
                            type: "completed",
                            provider: "codex",
                            exitCode: 0,
                            signal: null,
                            success: true,
                          },
                        ]
                      : [
                          {
                            type: "error",
                            provider: "codex",
                            code: "provider_installation_verification_failed",
                            message: "The installed version did not change.",
                          },
                        ],
                };

                return {
                  ok: true,
                  result: { operation, held: false, holdOwner: null },
                };
              }

              return contextResponse(request);
            },
          });

        const response = await startUpdate(harness, selected.host.id);
        expect(response.status).toBe(200);
        const eventsPromise = response.text();

        const stop = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.stop" &&
            command.threadId === selected.thread.id,
        );

        const responder = register();
        expect(
          responder.requests.some(
            ({ command }) => command.type === "provider.installation.start",
          ),
        ).toBe(false);
        await reportQueuedCommandSuccess(harness, stop, {
          providerCheckpointId: null,
        });

        const reachedInstallation = await Promise.race([
          installing.promise.then(() => true),
          eventsPromise.then(() => false),
        ]);

        expect(reachedInstallation).toBe(true);

        expect(isHostUpdateDraining(harness.deps, selected.host.id)).toBe(true);
        expect(
          listQueuedThreadMessages(harness.db, selected.thread.id),
        ).toHaveLength(1);
        expect(isHostUpdateDraining(harness.deps, unrelated.host.id)).toBe(
          false,
        );
        expect(getThread(harness.db, unrelated.thread.id)?.status).toBe(
          "active",
        );
        expect(
          listQueuedThreadMessages(harness.db, unrelated.thread.id),
        ).toEqual([]);

        await runQueuedMessageDispatch(harness.deps, {
          kind: "idle-recovery",
          now: Date.now(),
        });
        expect(
          listEvents(harness.db, { threadId: selected.thread.id }).filter(
            (event) => event.type === "client/turn/requested",
          ),
        ).toHaveLength(requestsBefore.length);

        finish.resolve();
        const events = readEvents(await eventsPromise);
        expect(
          events
            .filter((event) => event.type === "progress")
            .map((event) => event.phase),
        ).toEqual(["pausing", "waiting-for-host", "installing", "resuming"]);
        expect(isHostUpdateDraining(harness.deps, selected.host.id)).toBe(
          false,
        );

        const operationIds = responder.requests.flatMap(({ command }) =>
          command.type === "provider.installation.start"
            ? [command.operationId]
            : [],
        );

        expect(operationIds).toHaveLength(
          scenario === "busy-then-completed" ? 2 : 1,
        );
        expect(new Set(operationIds).size).toBe(1);
        await runQueuedMessageDispatch(harness.deps, {
          kind: "idle-recovery",
          now: Date.now(),
        });
        await runQueuedMessageDispatch(harness.deps, {
          kind: "idle-recovery",
          now: Date.now(),
        });
        expect(
          listEvents(harness.db, { threadId: selected.thread.id }).filter(
            (event) => event.type === "client/turn/requested",
          ),
        ).toHaveLength(requestsBefore.length + 1);
        expect(
          listQueuedThreadMessages(harness.db, selected.thread.id),
        ).toEqual([]);
        expect(
          events.some((event) => event.type === "completed" && event.success),
        ).toBe(outcome === "completed");
      });
    },
  );

  it("reconciles a lost start response and observer disconnect without replaying installation", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "cli-observer-disconnect",
      });

      let operation: ProviderInstallationOperation | null = null;
      const finish = deferred();
      const observed = deferred();

      const responder = registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        async handle(request) {
          if (request.command.type === "provider.installation.start") {
            operation = operationFor(request.command, "completed");

            return {
              ok: false,
              errorCode: "command_timeout",
              errorMessage: "Start response was lost",
            };
          }

          if (request.command.type === "provider.installation.get") {
            observed.resolve();
            await finish.promise;

            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };
          }

          return contextResponse(request);
        },
      });

      const first = await startUpdate(harness, host.id);
      await first.body?.cancel();
      await observed.promise;
      expect(isHostUpdateDraining(harness.deps, host.id)).toBe(true);
      const second = await startUpdate(harness, host.id);
      const result = second.text();
      finish.resolve();
      expect(
        readEvents(await result).some(
          (event) => event.type === "completed" && event.success,
        ),
      ).toBe(true);
      expect(isHostUpdateDraining(harness.deps, host.id)).toBe(false);
      expect(
        responder.requests.filter(
          ({ command }) => command.type === "provider.installation.start",
        ),
      ).toHaveLength(1);
    });
  });

  it("keeps chats paused until the worker releases even a terminal operation's hold", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "cli-held-terminal",
      });

      const observed = deferred();
      const released = deferred();
      let operation: ProviderInstallationOperation | null = null;
      let reads = 0;

      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        async handle(request) {
          if (request.command.type === "provider.installation.start") {
            operation = operationFor(request.command, "failed");

            return { ok: true, result: operation };
          }

          if (request.command.type === "provider.installation.get") {
            reads += 1;

            if (reads === 1) {
              observed.resolve();

              return {
                ok: true,
                result: {
                  operation,
                  held: true,
                  holdOwner: request.command.operationId,
                },
              };
            }

            await released.promise;

            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };
          }

          return contextResponse(request);
        },
      });

      const response = await startUpdate(harness, host.id);
      const result = response.text();
      await observed.promise;
      expect(isHostUpdateDraining(harness.deps, host.id)).toBe(true);
      released.resolve();
      const events = readEvents(await result);
      expect(
        events.some(
          (event) =>
            event.type === "error" &&
            event.code === "provider_installation_verification_failed",
        ),
      ).toBe(true);
      expect(isHostUpdateDraining(harness.deps, host.id)).toBe(false);
      expect(reads).toBe(2);
    });
  });

  it("shares the pause deadline with persistent busy refusals and resumes once", async () => {
    await withTestHarness(async (harness) => {
      const { host, session, thread } = seedRunningThread(
        harness,
        "cli-busy-deadline",
      );

      const startedAt = Date.now();
      let elapsedMs = 0;
      let starts = 0;

      const clock = vi
        .spyOn(Date, "now")
        .mockImplementation(() => startedAt + elapsedMs);

      try {
        const response = await startUpdate(harness, host.id);
        const result = response.text();

        const stop = await waitForQueuedCommand(
          harness,
          ({ command }) =>
            command.type === "thread.stop" && command.threadId === thread.id,
        );

        const responder = registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle(request) {
            if (request.command.type === "provider.installation.start") {
              elapsedMs = starts === 0 ? 30_000 : 60_000;
              starts += 1;

              return {
                ok: false,
                errorCode: "runtime_update_busy",
                errorMessage: "Active provider work has not stopped.",
              };
            }

            return contextResponse(request);
          },
        });

        elapsedMs = 20_000;
        await reportQueuedCommandSuccess(harness, stop, {
          providerCheckpointId: null,
        });
        const events = readEvents(await result);

        expect(events.at(-1)).toMatchObject({
          type: "error",
          code: "runtime_update_busy",
        });
        expect(
          events.filter(
            (event) => event.type === "progress" && event.phase === "pausing",
          ),
        ).toHaveLength(1);
        expect(
          events.filter(
            (event) => event.type === "progress" && event.phase === "resuming",
          ),
        ).toHaveLength(1);
        expect(isHostUpdateDraining(harness.deps, host.id)).toBe(false);
        expect(
          responder.requests.filter(
            ({ command }) => command.type === "provider.installation.start",
          ),
        ).toHaveLength(1);
        expect(
          responder.requests.some(
            ({ command }) => command.type === "provider.installation.get",
          ),
        ).toBe(false);
      } finally {
        clock.mockRestore();
      }
    });
  });

  it.each(["provider_installation_operation_conflict", "direct_access_held"])(
    "does not retry a guarded %s refusal",
    async (code) => {
      await withTestHarness(async (harness) => {
        const { host, session } = seedHostSession(harness.deps, {
          id: `cli-refused-${code}`,
        });

        const responder = registerHostRpcResponder(harness, {
          hostId: host.id,
          sessionId: session.id,
          handle(request) {
            if (request.command.type === "provider.installation.start")
              return {
                ok: false,
                errorCode: code,
                errorMessage: "Another operation owns admission.",
              };

            return contextResponse(request);
          },
        });

        const response = await startUpdate(harness, host.id);

        expect(readEvents(await response.text()).at(-1)).toMatchObject({
          type: "error",
          code,
        });
        expect(isHostUpdateDraining(harness.deps, host.id)).toBe(false);
        expect(responder.requests).toHaveLength(1);
      });
    },
  );

  it("refuses with 409 threads_running for non-forced updates when chats are active", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedRunningThread(harness, "non-forced-busy", "active");

      const responder = registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle(request) {
          return contextResponse(request);
        },
      });

      const response = await harness.app.request(
        `/api/v1/hosts/${fixture.host.id}/provider-clis/install`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "codex",
            actionKind: "update",
            confirmInterruptingThreads: false,
          }),
        },
      );

      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({
        code: "threads_running",
        details: { runningThreadCount: 1 },
      });
      expect(responder.requests).toHaveLength(0);
    });
  });

  it("skips automatic startup CLI updates when active chats are already running on the host", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedRunningThread(
        harness,
        "startup-active-busy",
        "active",
      );

      const responder = registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle(request) {
          return contextResponse(request);
        },
      });

      await beginProviderCliStartup(
        harness.deps,
        fixture.host.id,
        fixture.session.id,
      );
      expect(isHostUpdateDraining(harness.deps, fixture.host.id)).toBe(false);
      expect(responder.requests).toHaveLength(0);
    });
  });

  it("recovers skipped startup updates automatically once active chats finish", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedRunningThread(
        harness,
        "sweep-recover-after-idle",
        "active",
      );

      let operation: ProviderInstallationOperation | null = null;
      const started: string[] = [];

      registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle({ command }) {
          if (command.type === "provider.health")
            return { ok: true, result: { supported: false } };

          if (command.type === "provider.installation.status")
            return startupStatus(command.providerId);

          if (command.type === "provider.installation.start") {
            started.push(command.providerId);
            operation = operationFor(command, "completed");

            return { ok: true, result: operation };
          }

          if (command.type === "provider.installation.get")
            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };

          throw new Error("Unexpected RPC " + command.type);
        },
      });

      await beginProviderCliStartup(
        harness.deps,
        fixture.host.id,
        fixture.session.id,
      );
      expect(started).toEqual([]);

      await sweepAutomaticProviderCliUpdates(harness.deps);
      expect(started).toEqual([]);

      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, fixture.thread.id))
        .run();

      await sweepAutomaticProviderCliUpdates(harness.deps);
      expect(started).toEqual(["codex"]);
    });
  });

  it("automatically installs missing enabled CLIs on startup and idle install requests", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "auto-install-missing",
      });

      let operation: ProviderInstallationOperation | null = null;
      const started: Array<{ providerId: string; action: string }> = [];

      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle({ command }) {
          if (command.type === "provider.health")
            return { ok: true, result: { supported: false } };

          if (command.type === "provider.installation.status") {
            return {
              ok: true,
              result: {
                executableName: command.providerId,
                executablePath: null,
                installed: false,
                installSource: "notInstalled",
                currentVersion: null,
                latestVersion: "1.0.0",
                minimumSupportedVersion: null,
                npmPackageName: null,
                npmGlobalPackageVersion: null,
                installAction:
                  command.providerId === "codex"
                    ? {
                        kind: "install",
                        label: "Install",
                        command: "npm install -g @openai/codex@latest",
                      }
                    : null,
                needsUpdate: false,
                versionUnsupported: false,
              },
            };
          }

          if (command.type === "provider.installation.start") {
            started.push({
              providerId: command.providerId,
              action: command.action,
            });
            operation = operationFor(command, "completed");

            return { ok: true, result: operation };
          }

          if (command.type === "provider.installation.get")
            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };

          throw new Error("Unexpected RPC " + command.type);
        },
      });

      await beginProviderCliStartup(harness.deps, host.id, session.id);
      expect(started).toEqual([{ providerId: "codex", action: "install" }]);

      started.length = 0;
      expect(
        requestAutomaticProviderCliInstall(harness.deps, host.id, "codex"),
      ).toBe(true);
      await whenProviderCliStartupSettled(harness.deps.db, host.id);
      expect(started).toEqual([{ providerId: "codex", action: "install" }]);

      setAppSettings(harness.db, {
        ...getAppSettings(harness.db),
        autoUpdateProviderClisOnStartup: false,
      });
      started.length = 0;
      expect(
        requestAutomaticProviderCliInstall(harness.deps, host.id, "codex"),
      ).toBe(false);
      expect(started).toEqual([]);
    });
  });

  it("retries failed automatic updates after backoff and checks hourly when idle", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "sweep-backoff-hourly",
      });

      const baseNow = Date.now();
      let nowMs = baseNow;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => nowMs);
      let failUpdate = true;
      let latestVersion = "2.0.0";
      let currentVersion = "1.0.0";
      let operation: ProviderInstallationOperation | null = null;
      const started: string[] = [];

      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle({ command }) {
          if (command.type === "provider.health")
            return { ok: true, result: { supported: false } };

          if (command.type === "provider.installation.status")
            return {
              ok: true,
              result: {
                executableName: "codex",
                executablePath: "/bin/codex",
                installed: command.providerId === "codex",
                installSource: "external",
                currentVersion,
                latestVersion,
                minimumSupportedVersion: null,
                npmPackageName: null,
                npmGlobalPackageVersion: null,
                installAction:
                  currentVersion !== latestVersion
                    ? {
                        kind: "update",
                        label: "Update",
                        command: "codex update",
                      }
                    : null,
                needsUpdate: currentVersion !== latestVersion,
                versionUnsupported: false,
              },
            };

          if (command.type === "provider.installation.start") {
            started.push(command.providerId);
            operation = operationFor(
              command,
              failUpdate ? "failed" : "completed",
            );

            if (!failUpdate) currentVersion = latestVersion;

            return { ok: true, result: operation };
          }

          if (command.type === "provider.installation.get")
            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };

          throw new Error("Unexpected RPC " + command.type);
        },
      });

      try {
        await beginProviderCliStartup(harness.deps, host.id, session.id);
        expect(started).toHaveLength(1);

        nowMs = baseNow + 30_000;
        await sweepAutomaticProviderCliUpdates(harness.deps, nowMs);
        expect(started).toHaveLength(1);

        failUpdate = false;
        nowMs = baseNow + 60_000;
        await sweepAutomaticProviderCliUpdates(harness.deps, nowMs);
        expect(started).toHaveLength(2);

        const afterRecovery = await harness.app.request(
          `/api/v1/hosts/${host.id}/provider-clis/status`,
        );

        expect((await afterRecovery.json()).codex.startupUpdateError).toBe(
          undefined,
        );

        latestVersion = "3.0.0";
        nowMs = baseNow + 60_000 + 30 * 60_000;
        await sweepAutomaticProviderCliUpdates(harness.deps, nowMs);
        expect(started).toHaveLength(2);

        nowMs = baseNow + 60_000 + 60 * 60_000;
        await sweepAutomaticProviderCliUpdates(harness.deps, nowMs);
        expect(started).toHaveLength(3);

        setAppSettings(harness.db, {
          ...getAppSettings(harness.db),
          autoUpdateProviderClisOnStartup: false,
        });
        latestVersion = "4.0.0";
        nowMs += 2 * 60 * 60_000;
        await sweepAutomaticProviderCliUpdates(harness.deps, nowMs);
        expect(started).toHaveLength(3);
      } finally {
        clock.mockRestore();
      }
    });
  });

  it("continues updating claude-code when another provider fails during startup", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "startup-continue-after-failure",
      });

      const started: string[] = [];
      let operation: ProviderInstallationOperation | null = null;

      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle({ command }) {
          if (command.type === "provider.health")
            return { ok: true, result: { supported: false } };

          if (command.type === "provider.installation.status")
            return {
              ok: true,
              result: {
                executableName: command.providerId,
                executablePath: `/bin/${command.providerId}`,
                installed:
                  command.providerId === "codex" ||
                  command.providerId === "claude-code",
                installSource: "external",
                currentVersion: "1.0.0",
                latestVersion: "2.0.0",
                minimumSupportedVersion: null,
                npmPackageName: null,
                npmGlobalPackageVersion: null,
                installAction: {
                  kind: "update",
                  label: "Update",
                  command: `${command.providerId} update`,
                },
                needsUpdate: true,
                versionUnsupported: false,
              },
            };

          if (command.type === "provider.installation.start") {
            started.push(command.providerId);
            operation = operationFor(
              command,
              command.providerId === "claude-code" ? "completed" : "failed",
            );

            return { ok: true, result: operation };
          }

          if (command.type === "provider.installation.get")
            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };

          throw new Error("Unexpected RPC " + command.type);
        },
      });

      await beginProviderCliStartup(harness.deps, host.id, session.id);
      expect(started).toContain("claude-code");
      expect(started.length).toBeGreaterThanOrEqual(2);
    });
  });

  it("does not mark the session checked when active chats interrupt mid-loop", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedRunningThread(
        harness,
        "startup-interrupted-mid-loop",
        "idle",
      );

      harness.db
        .update(threads)
        .set({ providerId: "claude-code" })
        .where(eq(threads.id, fixture.thread.id))
        .run();

      const started: string[] = [];
      let operation: ProviderInstallationOperation | null = null;
      let statusCalls = 0;

      registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle({ command }) {
          if (command.type === "provider.health")
            return { ok: true, result: { supported: false } };

          if (command.type === "provider.installation.status") {
            statusCalls += 1;

            return {
              ok: true,
              result: {
                executableName: command.providerId,
                executablePath: `/bin/${command.providerId}`,
                installed:
                  command.providerId === "codex" ||
                  command.providerId === "claude-code",
                installSource: "external",
                currentVersion: "1.0.0",
                latestVersion: "2.0.0",
                minimumSupportedVersion: null,
                npmPackageName: null,
                npmGlobalPackageVersion: null,
                installAction: {
                  kind: "update",
                  label: "Update",
                  command: `${command.providerId} update`,
                },
                needsUpdate: true,
                versionUnsupported: false,
              },
            };
          }

          if (command.type === "provider.installation.start") {
            started.push(command.providerId);
            operation = operationFor(command, "completed");

            harness.db
              .update(threads)
              .set({ status: "active" })
              .where(eq(threads.id, fixture.thread.id))
              .run();

            return { ok: true, result: operation };
          }

          if (command.type === "provider.installation.get")
            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };

          throw new Error("Unexpected RPC " + command.type);
        },
      });

      await beginProviderCliStartup(
        harness.deps,
        fixture.host.id,
        fixture.session.id,
      );
      expect(started).toHaveLength(1);
      const callsAfterFirst = statusCalls;

      harness.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, fixture.thread.id))
        .run();
      await sweepAutomaticProviderCliUpdates(harness.deps);
      expect(statusCalls).toBeGreaterThan(callsAfterFirst);
    });
  });

  it("waits for startup provider CLI updates before prewarming model catalogs", async () => {
    await withTestHarness(async (harness) => {
      const { host, session } = seedHostSession(harness.deps, {
        id: "prewarm-after-cli-update",
      });

      const statusGate = deferred();
      const order: string[] = [];

      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        async handle({ command }) {
          if (command.type === "provider.installation.status") {
            order.push("cli-status");
            await statusGate.promise;

            return {
              ok: true,
              result: {
                executableName: command.providerId,
                executablePath: `/bin/${command.providerId}`,
                installed: false,
                installSource: "notInstalled",
                currentVersion: null,
                latestVersion: null,
                minimumSupportedVersion: null,
                npmPackageName: null,
                npmGlobalPackageVersion: null,
                installAction: null,
                needsUpdate: false,
                versionUnsupported: false,
              },
            };
          }

          if (command.type === "provider.health")
            return { ok: true, result: { supported: false } };

          if (command.type === "provider.list_models") {
            order.push("list-models");

            return {
              ok: true,
              result: { models: [], selectedOnlyModels: [] },
            };
          }

          throw new Error(`Unexpected RPC command ${command.type}`);
        },
      });

      const startup = beginProviderCliStartup(
        harness.deps,
        host.id,
        session.id,
      );

      const prewarm = installProviderModelCatalogPrewarm(harness.deps);

      try {
        await new Promise((resolve) => setTimeout(resolve, 30));
        expect(order).toContain("cli-status");
        expect(order).not.toContain("list-models");

        statusGate.resolve();
        await startup;
        await vi.waitFor(() => {
          expect(order).toContain("list-models");
        });
        expect(order.indexOf("cli-status")).toBeLessThan(
          order.indexOf("list-models"),
        );
      } finally {
        prewarm.stop();
      }
    });
  });

  it("allows installing a missing provider CLI while another provider has an active thread", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedThreadFixture(harness, {
        session: { id: "install-nonblocking" },
        thread: { status: "active", providerId: "claude-code" },
      });

      const responder = registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle({ command }) {
          if (command.type === "provider.installation.run") {
            expect(isHostUpdateDraining(harness.deps, fixture.host.id)).toBe(
              false,
            );

            return {
              ok: true,
              result: {
                events: [
                  {
                    type: "completed",
                    provider: command.providerId,
                    exitCode: 0,
                    signal: null,
                    success: true,
                  },
                ],
              },
            };
          }

          throw new Error(`Unexpected RPC ${command.type}`);
        },
      });

      const response = await harness.app.request(
        `/api/v1/hosts/${fixture.host.id}/provider-clis/install`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "codex",
            actionKind: "install",
            confirmInterruptingThreads: false,
          }),
        },
      );

      expect(response.status).toBe(200);
      expect(readEvents(await response.text())).toEqual([
        expect.objectContaining({
          type: "completed",
          provider: "codex",
          success: true,
        }),
      ]);
      expect(isHostUpdateDraining(harness.deps, fixture.host.id)).toBe(false);
      expect(
        responder.requests.some(
          ({ command }) => command.type === "provider.installation.run",
        ),
      ).toBe(true);
    });
  });

  it("scopes update admission checks to the requested providerId", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedThreadFixture(harness, {
        session: { id: "update-scoped-provider" },
        thread: { status: "active", providerId: "claude-code" },
      });

      registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle({ command }) {
          if (command.type === "provider.installation.run") {
            return {
              ok: true,
              result: {
                events: [
                  {
                    type: "completed",
                    provider: command.providerId,
                    exitCode: 0,
                    signal: null,
                    success: true,
                  },
                ],
              },
            };
          }

          throw new Error(`Unexpected RPC ${command.type}`);
        },
      });

      const unrelated = await harness.app.request(
        `/api/v1/hosts/${fixture.host.id}/provider-clis/install`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "codex",
            actionKind: "update",
            confirmInterruptingThreads: false,
          }),
        },
      );

      expect(unrelated.status).toBe(200);

      seedThread(harness.deps, {
        projectId: fixture.project.id,
        environmentId: fixture.environment.id,
        status: "active",
        providerId: "codex",
      });

      const sameProvider = await harness.app.request(
        `/api/v1/hosts/${fixture.host.id}/provider-clis/install`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: "codex",
            actionKind: "update",
            confirmInterruptingThreads: false,
          }),
        },
      );

      expect(sameProvider.status).toBe(409);
      expect(await sameProvider.json()).toMatchObject({
        code: "threads_running",
      });
    });
  });

  it("auto-installs a missing CLI without draining when another provider has an active thread", async () => {
    await withTestHarness(async (harness) => {
      const fixture = seedThreadFixture(harness, {
        session: { id: "auto-install-nonblocking" },
        thread: { status: "active", providerId: "claude-code" },
      });

      setAppSettings(harness.db, {
        ...getAppSettings(harness.db),
        autoUpdateProviderClisOnStartup: true,
      });

      let operation: ProviderInstallationOperation | null = null;
      const started = deferred();

      registerHostRpcResponder(harness, {
        hostId: fixture.host.id,
        sessionId: fixture.session.id,
        handle({ command }) {
          if (command.type === "provider.installation.status") {
            return {
              ok: true,
              result: {
                executableName: command.providerId,
                executablePath: null,
                installed: false,
                installSource: "notInstalled",
                currentVersion: null,
                latestVersion: "1.0.0",
                minimumSupportedVersion: null,
                npmPackageName: null,
                npmGlobalPackageVersion: null,
                installAction:
                  command.providerId === "codex"
                    ? {
                        kind: "install",
                        label: "Install",
                        command: "npm install -g @openai/codex@latest",
                      }
                    : null,
                needsUpdate: false,
                versionUnsupported: false,
              },
            };
          }

          if (command.type === "provider.installation.start") {
            expect(isHostUpdateDraining(harness.deps, fixture.host.id)).toBe(
              false,
            );
            operation = operationFor(command, "completed");
            started.resolve();

            return { ok: true, result: operation };
          }

          if (command.type === "provider.installation.get") {
            return {
              ok: true,
              result: { operation, held: false, holdOwner: null },
            };
          }

          throw new Error(`Unexpected RPC ${command.type}`);
        },
      });

      expect(
        requestAutomaticProviderCliInstall(
          harness.deps,
          fixture.host.id,
          "codex",
        ),
      ).toBe(true);
      await started.promise;
      expect(isHostUpdateDraining(harness.deps, fixture.host.id)).toBe(false);
    });
  });
});
