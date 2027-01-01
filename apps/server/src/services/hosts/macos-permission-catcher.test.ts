import { eq } from "drizzle-orm";
import { hosts, threads } from "@omnyo/db";
import type { HostDaemonEventEnvelope } from "@omnyo/host-daemon-contract";
import type { HostMacosPermissionsResponse } from "@omnyo/server-contract";
import { afterEach, describe, expect, it } from "vitest";
import { registerHostRpcResponder } from "../../../test/helpers/host-rpc.js";
import { readJson } from "../../../test/helpers/json.js";
import {
  seedHostSession,
  seedPrimaryHost,
  seedThreadFixture,
} from "../../../test/helpers/seed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../../test/helpers/test-app.js";
import {
  clearPendingMacosLaunchAgentRepair,
  maybeRunPendingMacosLaunchAgentRepair,
  scheduleMacosLaunchAgentRepairWhenIdle,
} from "./macos-launch-agent-repair.js";
import {
  classifyMacosPermissionFailure,
  normalizeMacosTargetPath,
  observeDaemonEventsForMacosPermissions,
  observeHostRpcErrorForMacosPermissions,
  reconcileCaughtMacosPermissions,
} from "./macos-permission-catcher.js";
import { callHostOnlineRpcForWork } from "./online-rpc.js";

let harness: TestAppHarness | undefined;

afterEach(async () => {
  if (harness !== undefined) {
    for (const host of harness.deps.hub.listConnectedHostIds()) {
      clearPendingMacosLaunchAgentRepair(harness.deps.db, host);
    }

    await harness.cleanup();
    harness = undefined;
  }
});

describe("classifyMacosPermissionFailure", () => {
  it("normalizes macOS home directory prefixes and truncates overly long paths", () => {
    expect(
      normalizeMacosTargetPath(
        '"/Users/alex/Library/Containers/me.offlocalhost.Paraspeech/Data/":',
      ),
    ).toBe("~/Library/Containers/me.offlocalhost.Paraspeech/Data");

    const veryLong = `/Users/alex/Library/Containers/${"a".repeat(140)}/file.txt`;
    const normalized = normalizeMacosTargetPath(veryLong);

    expect(normalized).not.toBeNull();
    expect(normalized!.length).toBeLessThanOrEqual(120);
    expect(normalized!.startsWith("...")).toBe(true);
  });

  it("classifies Automation, Accessibility, Screen Recording, and Microphone denials", () => {
    expect(
      classifyMacosPermissionFailure({
        source: "command",
        text: "execution error: Not authorized to send Apple events to System Events. (-1743)",
        command:
          'osascript -e \'tell application "System Events" to keystroke "a"\'',
      }),
    )?.toMatchObject({ permission: "automation" });

    expect(
      classifyMacosPermissionFailure({
        source: "command",
        text: "System Events got an error: osascript is not allowed assistive access. (-1719)",
        command: "osascript click.scpt",
      }),
    )?.toMatchObject({ permission: "accessibility" });

    expect(
      classifyMacosPermissionFailure({
        source: "tool",
        text: "CGWindowListCreateImage denied screen recording permission (-3801)",
      }),
    )?.toMatchObject({ permission: "screenRecording" });

    expect(
      classifyMacosPermissionFailure({
        source: "tool",
        text: "User not authorized to access the microphone (kTCCServiceMicrophone)",
      }),
    )?.toMatchObject({ permission: "microphone" });
  });

  it("classifies Full Disk Access and Files and Folders denials by path", () => {
    const fda = classifyMacosPermissionFailure({
      source: "command",
      command:
        'ls "/Users/alex/Library/Containers/me.offlocalhost.Paraspeech/Data"',
      text: "ls: /Users/alex/Library/Containers/me.offlocalhost.Paraspeech/Data: Operation not permitted",
    });

    expect(fda).toEqual({
      permission: "fullDiskAccess",
      summary: "Full Disk Access blocked",
      detail:
        "Blocked accessing protected path ~/Library/Containers/me.offlocalhost.Paraspeech/Data.",
      targetPath: "~/Library/Containers/me.offlocalhost.Paraspeech/Data",
    });

    const folder = classifyMacosPermissionFailure({
      source: "host_rpc",
      text: "EPERM: operation not permitted, scandir '/Users/alex/Desktop/Taxes'",
      pathHint: "/Users/alex/Desktop/Taxes",
      errorCode: "EPERM",
    });

    expect(folder).toEqual({
      permission: "filesAndFolders",
      summary: "Files and Folders access blocked",
      detail: "Blocked accessing protected folder ~/Desktop/Taxes.",
      targetPath: "~/Desktop/Taxes",
    });
  });

  it("ignores search/test command matches unless stderr matches genuine OS failure", () => {
    expect(
      classifyMacosPermissionFailure({
        source: "command",
        command: "rg 'Operation not permitted' apps/",
        text: "apps/server/macos-permissions.test.ts:12: Operation not permitted in /Users/alex/Library/Containers/app",
      }),
    ).toBeNull();

    expect(
      classifyMacosPermissionFailure({
        source: "command",
        command: "pnpm --filter @omnyo/server test",
        text: "Operation not permitted ~/Library/Containers/foo",
      }),
    ).toBeNull();

    expect(
      classifyMacosPermissionFailure({
        source: "command",
        command: "rg pattern ~/Desktop/secret",
        text: "rg: /Users/alex/Desktop/secret: Operation not permitted",
      }),
    ).toBeNull();

    expect(
      classifyMacosPermissionFailure({
        source: "command",
        command: "rg pattern",
        text: "sh: /Users/alex/Desktop/secret: Operation not permitted",
      }),
    )?.toMatchObject({ permission: "filesAndFolders" });
  });
});

describe("macos permission catcher runtime & routes", () => {
  it("observes daemon events only on darwin hosts and ignores agentMessage or zero-exit commands", async () => {
    harness = await createTestAppHarness();

    const { host: macHost, session: macSession } = seedHostSession(
      harness.deps,
      { name: "Mac Studio", platform: "darwin" },
    );

    const { host: linuxHost, session: linuxSession } = seedHostSession(
      harness.deps,
      { name: "Linux Box", platform: "linux" },
    );

    registerHostRpcResponder(harness, {
      hostId: macHost.id,
      sessionId: macSession.id,
      handle: () => ({ ok: true, result: { installed: false } }),
    });
    registerHostRpcResponder(harness, {
      hostId: linuxHost.id,
      sessionId: linuxSession.id,
      handle: () => ({ ok: true, result: { installed: false } }),
    });

    const noisyEvents: HostDaemonEventEnvelope[] = [
      {
        threadId: "thr_1",
        event: {
          scope: { kind: "turn", turnId: "turn_1" },
          type: "item/completed",
          threadId: "thr_1",
          providerThreadId: "prov_1",
          item: {
            type: "agentMessage",
            id: "msg_1",
            text: "Operation not permitted on /Users/alex/Library/Messages",
          },
        },
      },
      {
        threadId: "thr_1",
        event: {
          scope: { kind: "turn", turnId: "turn_1" },
          type: "item/completed",
          threadId: "thr_1",
          providerThreadId: "prov_1",
          item: {
            type: "commandExecution",
            id: "cmd_ok",
            command: "echo Operation not permitted ~/Library/Messages",
            cwd: "/tmp",
            status: "completed",
            approvalStatus: null,
            aggregatedOutput: "Operation not permitted ~/Library/Messages",
            exitCode: 0,
          },
        },
      },
    ];

    observeDaemonEventsForMacosPermissions(harness.deps, {
      hostId: macHost.id,
      events: noisyEvents,
    });

    expect(
      reconcileCaughtMacosPermissions(harness.deps.db, macHost.id, {
        platform: "darwin",
        fullDiskAccess: { status: "denied" },
      }),
    ).toEqual([]);

    const deniedEvent: HostDaemonEventEnvelope = {
      threadId: "thr_2",
      event: {
        scope: { kind: "turn", turnId: "turn_2" },
        type: "item/completed",
        threadId: "thr_2",
        providerThreadId: "prov_2",
        item: {
          type: "commandExecution",
          id: "cmd_fail",
          command: "ls ~/Library/Mail",
          cwd: "/Users/alex",
          status: "failed",
          approvalStatus: null,
          aggregatedOutput:
            "ls: /Users/alex/Library/Mail: Operation not permitted",
          exitCode: 1,
        },
      },
    };

    observeDaemonEventsForMacosPermissions(harness.deps, {
      hostId: linuxHost.id,
      events: [deniedEvent],
    });
    expect(
      reconcileCaughtMacosPermissions(harness.deps.db, linuxHost.id, {
        platform: "darwin",
        fullDiskAccess: { status: "denied" },
      }),
    ).toEqual([]);

    observeDaemonEventsForMacosPermissions(harness.deps, {
      hostId: macHost.id,
      events: [deniedEvent],
      now: new Date("2026-12-09T19:00:00.000Z"),
    });
    observeDaemonEventsForMacosPermissions(harness.deps, {
      hostId: macHost.id,
      events: [deniedEvent],
      now: new Date("2026-12-09T19:01:00.000Z"),
    });

    const issues = reconcileCaughtMacosPermissions(
      harness.deps.db,
      macHost.id,
      {
        platform: "darwin",
        fullDiskAccess: { status: "denied" },
      },
      new Date("2026-12-09T19:02:00.000Z"),
    );

    expect(issues).toEqual([
      {
        permission: "fullDiskAccess",
        source: "command",
        summary: "Full Disk Access blocked",
        detail: "Blocked accessing protected path ~/Library/Mail.",
        targetPath: "~/Library/Mail",
        threadId: "thr_2",
        detectedAt: "2026-12-09T19:01:00.000Z",
        occurrenceCount: 2,
      },
    ]);

    observeHostRpcErrorForMacosPermissions(harness.deps, {
      hostId: macHost.id,
      command: {
        type: "host.browse_directory",
        path: "/Users/test/Library/Messages",
      },
      errorCode: "EPERM",
      errorMessage: "Operation not permitted",
      now: new Date("2026-12-09T19:02:00.000Z"),
    });
    expect(
      reconcileCaughtMacosPermissions(
        harness.deps.db,
        macHost.id,
        {
          platform: "darwin",
          fullDiskAccess: { status: "denied" },
        },
        new Date("2026-12-09T19:02:30.000Z"),
      ),
    ).toMatchObject([
      {
        source: "host_rpc",
        threadId: null,
        targetPath: "~/Library/Messages",
        occurrenceCount: 1,
      },
    ]);

    observeDaemonEventsForMacosPermissions(harness.deps, {
      hostId: macHost.id,
      events: [
        {
          threadId: "thr_3",
          event: {
            scope: { kind: "turn", turnId: "turn_3" },
            type: "item/completed",
            threadId: "thr_3",
            providerThreadId: "prov_3",
            item: {
              type: "toolCall",
              id: "tool_1",
              tool: "apple_script",
              status: "failed",
              error: "Not authorized to send Apple events to Calendar. (-1743)",
            },
          },
        },
      ],
      now: new Date("2026-12-09T19:03:00.000Z"),
    });

    const afterFdaGranted = reconcileCaughtMacosPermissions(
      harness.deps.db,
      macHost.id,
      {
        platform: "darwin",
        fullDiskAccess: { status: "granted" },
      },
      new Date("2026-12-09T19:04:00.000Z"),
    );

    expect(afterFdaGranted.map((item) => item.permission)).toEqual([
      "automation",
    ]);

    const dismissal = await harness.app.request(
      `/api/v1/hosts/${macHost.id}/macos-permissions/dismiss`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-omnyo-gate-user-role": "owner",
          "x-omnyo-gate-auth": "machine",
          "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        },
        body: JSON.stringify({ permission: "automation" }),
      },
    );

    expect(dismissal.status).toBe(200);
    expect(await dismissal.json()).toEqual({ dismissed: 1 });
    expect(
      reconcileCaughtMacosPermissions(harness.deps.db, macHost.id, {
        platform: "darwin",
        fullDiskAccess: { status: "denied" },
      }),
    ).toEqual([]);
  });

  it("clears caught screenRecording issues as soon as live Screen Recording status is granted", async () => {
    harness = await createTestAppHarness();

    const { host, session } = seedHostSession(harness.deps, {
      name: "Mac Pro",
      platform: "darwin",
    });

    seedPrimaryHost(harness.deps, host.id);

    let screenRecordingStatus: "denied" | "granted" | "unknown" | undefined =
      "denied";

    registerHostRpcResponder(harness, {
      hostId: host.id,
      sessionId: session.id,
      handle: (request) => {
        if (request.command.type === "host.macos_permissions") {
          return {
            ok: true,
            result: {
              platform: "darwin",
              checkedAt: new Date().toISOString(),
              overall: "ready",
              fullDiskAccess: { status: "granted" },
              ...(screenRecordingStatus === undefined
                ? {}
                : { screenRecording: { status: screenRecordingStatus } }),
              launchAgentAttribution: {
                status: "appBundle",
                plistPath:
                  "/Users/alex/Library/LaunchAgents/app.omnyo.private-coordinator.plist",
                label: "app.omnyo.private-coordinator",
                currentProgram: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
                appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
                appBundleInstalled: true,
                plistUpdatedPendingRestart: false,
                canRepairInApp: false,
              },
            },
          };
        }

        throw new Error(`Unexpected command ${request.command.type}`);
      },
    });

    observeDaemonEventsForMacosPermissions(harness.deps, {
      hostId: host.id,
      events: [
        {
          threadId: "thr_sr",
          event: {
            scope: { kind: "turn", turnId: "turn_sr" },
            type: "item/completed",
            threadId: "thr_sr",
            providerThreadId: "prov_sr",
            item: {
              type: "toolCall",
              id: "tool_sr",
              tool: "capture_screen",
              status: "failed",
              error:
                "CGWindowListCreateImage denied screen recording permission",
            },
          },
        },
      ],
    });

    for (const status of ["denied", "unknown", undefined] as const) {
      screenRecordingStatus = status;

      const response = await harness.app.request(
        `/api/v1/hosts/${host.id}/macos-permissions?refresh=true`,
      );

      expect(response.status).toBe(200);

      const body = (await readJson(response)) as HostMacosPermissionsResponse;
      expect(body.overall).toBe("needsAttention");
      expect(body.caughtIssues.map((issue) => issue.permission)).toEqual([
        "screenRecording",
      ]);
    }

    screenRecordingStatus = "granted";

    const grantedResponse = await harness.app.request(
      `/api/v1/hosts/${host.id}/macos-permissions?refresh=true`,
    );

    expect(grantedResponse.status).toBe(200);

    const grantedBody = (await readJson(
      grantedResponse,
    )) as HostMacosPermissionsResponse;

    expect(grantedBody.overall).toBe("ready");
    expect(grantedBody.screenRecording).toEqual({ status: "granted" });
    expect(grantedBody.caughtIssues).toEqual([]);
  });

  it("opens setup on the paired worker only and refuses the primary Mac", async () => {
    harness = await createTestAppHarness();
    const primary = seedHostSession(harness.deps, { name: "Mac Pro" });
    seedPrimaryHost(harness.deps, primary.host.id);

    const { host, session } = seedHostSession(harness.deps, {
      name: "MacBook Air",
    });

    harness.deps.db
      .update(hosts)
      .set({ machineProviderId: "manual" })
      .where(eq(hosts.id, host.id))
      .run();
    const commands: unknown[] = [];
    registerHostRpcResponder(harness, {
      hostId: host.id,
      sessionId: session.id,
      handle: (request) => {
        commands.push(request.command);

        return { ok: true, result: { opened: true } };
      },
    });
    const app = harness.app;

    const setup = (id: string) =>
      app.request(`/api/v1/hosts/${id}/macos-permissions/open-settings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ permission: "workerSetup" }),
      });

    expect((await setup(primary.host.id)).status).toBe(400);
    expect((await setup(host.id)).status).toBe(200);
    expect(commands).toEqual([
      {
        type: "host.macos_permissions.open_settings",
        permission: "workerSetup",
      },
    ]);
  });

  it("catches host RPC EPERM errors through callHostOnlineRpcForWork and exposes them in GET /hosts/:id/macos-permissions", async () => {
    harness = await createTestAppHarness();

    const { host, session } = seedHostSession(harness.deps, {
      name: "Mac Pro",
      platform: "darwin",
    });

    seedPrimaryHost(harness.deps, host.id);

    registerHostRpcResponder(harness, {
      hostId: host.id,
      sessionId: session.id,
      handle: (request) => {
        if (request.command.type === "host.browse_directory") {
          return {
            ok: false,
            errorCode: "EPERM",
            errorMessage:
              "EPERM: operation not permitted, scandir '/Users/alex/Library/Containers/me.offlocalhost.Paraspeech/Data'",
          };
        }

        if (request.command.type === "host.macos_permissions") {
          return {
            ok: true,
            result: {
              platform: "darwin",
              checkedAt: "2026-12-09T19:10:00.000Z",
              overall: "unknown",
              fullDiskAccess: { status: "unknown" },
              launchAgentAttribution: {
                status: "standaloneNode",
                plistPath:
                  "/Users/alex/Library/LaunchAgents/app.omnyo.private-coordinator.plist",
                label: "app.omnyo.private-coordinator",
                currentProgram: "/opt/homebrew/bin/node",
                appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
                appBundleInstalled: true,
                plistUpdatedPendingRestart: false,
                canRepairInApp: true,
              },
            },
          };
        }

        if (request.command.type === "host.macos_permissions.open_settings") {
          return {
            ok: true,
            result: { opened: true },
          };
        }

        if (
          request.command.type === "host.macos_permissions.repair_launch_agent"
        ) {
          return {
            ok: true,
            result: {
              status: request.command.restart ? "restarting" : "plist_updated",
              plistPath:
                "/Users/alex/Library/LaunchAgents/app.omnyo.private-coordinator.plist",
              label: "app.omnyo.private-coordinator",
              appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
              supervisorPath: "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
              backupPath:
                "/Users/alex/Library/LaunchAgents/app.omnyo.private-coordinator.plist.bak",
            },
          };
        }

        throw new Error(`Unexpected command ${request.command.type}`);
      },
    });

    await expect(
      callHostOnlineRpcForWork(harness.deps, {
        hostId: host.id,
        timeoutMs: 5_000,
        command: {
          type: "host.browse_directory",
          path: "/Users/alex/Library/Containers/me.offlocalhost.Paraspeech/Data",
        },
      }),
    ).rejects.toThrow(/operation not permitted/u);

    const statusResponse = await harness.app.request(
      `/api/v1/hosts/${host.id}/macos-permissions`,
    );

    expect(statusResponse.status).toBe(200);

    const statusBody = (await readJson(
      statusResponse,
    )) as HostMacosPermissionsResponse;

    expect(statusBody.overall).toBe("needsAttention");
    expect(statusBody.caughtIssues).toHaveLength(1);
    expect(statusBody.caughtIssues[0]).toMatchObject({
      permission: "fullDiskAccess",
      source: "host_rpc",
      targetPath: "~/Library/Containers/me.offlocalhost.Paraspeech/Data",
    });

    const openSettingsResponse = await harness.app.request(
      `/api/v1/hosts/${host.id}/macos-permissions/open-settings`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ permission: "fullDiskAccess" }),
      },
    );

    expect(openSettingsResponse.status).toBe(200);
    expect(await readJson(openSettingsResponse)).toEqual({ opened: true });

    const dismissResponse = await harness.app.request(
      `/api/v1/hosts/${host.id}/macos-permissions/dismiss`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ permission: "fullDiskAccess" }),
      },
    );

    expect(dismissResponse.status).toBe(200);
    expect(await readJson(dismissResponse)).toEqual({ dismissed: 1 });

    const repairResponse = await harness.app.request(
      `/api/v1/hosts/${host.id}/macos-permissions/repair-launch-agent`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mode: "auto" }),
      },
    );

    expect(repairResponse.status).toBe(200);
    expect(await readJson(repairResponse)).toEqual({
      status: "restarting",
      activeThreadCount: 0,
      plistPath:
        "/Users/alex/Library/LaunchAgents/app.omnyo.private-coordinator.plist",
      label: "app.omnyo.private-coordinator",
      appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
    });
  });

  it.each([
    ["standaloneNode", true],
    ["appBundle", true],
    ["appBundle", false],
  ] as const)(
    "keeps the idle repair queued when %s reports pending restart = %s",
    async (status, pendingRestart) => {
      harness = await createTestAppHarness();

      const { host, session, thread } = seedThreadFixture(harness, {
        session: { name: "Mac Pro", platform: "darwin" },
        thread: { status: "active" },
      });

      seedPrimaryHost(harness.deps, host.id);

      const rpcCommands: Array<{ type: string; restart?: boolean }> = [];

      registerHostRpcResponder(harness, {
        hostId: host.id,
        sessionId: session.id,
        handle: (request) => {
          if (
            request.command.type ===
            "host.macos_permissions.repair_launch_agent"
          ) {
            rpcCommands.push({
              type: request.command.type,
              restart: request.command.restart,
            });

            return {
              ok: true,
              result: {
                status: request.command.restart
                  ? "restarting"
                  : "plist_updated",
                plistPath:
                  "/Users/alex/Library/LaunchAgents/app.omnyo.private-coordinator.plist",
                label: "app.omnyo.private-coordinator",
                appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
                supervisorPath: "/Users/alex/.omnyo/bin/launchd-supervisor.mjs",
                backupPath:
                  "/Users/alex/Library/LaunchAgents/app.omnyo.private-coordinator.plist.bak",
              },
            };
          }

          if (request.command.type === "host.macos_permissions") {
            return {
              ok: true,
              result: {
                platform: "darwin",
                checkedAt: "2026-12-09T19:10:00.000Z",
                overall: pendingRestart ? "needsAttention" : "ready",
                fullDiskAccess: {
                  status: pendingRestart ? "denied" : "granted",
                },
                launchAgentAttribution: {
                  status,
                  plistPath:
                    "/Users/alex/Library/LaunchAgents/app.omnyo.private-coordinator.plist",
                  label: "app.omnyo.private-coordinator",
                  currentProgram:
                    status === "appBundle"
                      ? "/Applications/Omnyo.app/Contents/MacOS/Omnyo"
                      : "/opt/homebrew/bin/node",
                  appBundlePath: "/Applications/Omnyo.app/Contents/MacOS/Omnyo",
                  appBundleInstalled: true,
                  plistUpdatedPendingRestart: pendingRestart,
                  canRepairInApp: pendingRestart,
                },
              },
            };
          }

          throw new Error(`Unexpected command ${request.command.type}`);
        },
      });

      const repairResponse = await harness.app.request(
        `/api/v1/hosts/${host.id}/macos-permissions/repair-launch-agent`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ mode: "auto" }),
        },
      );

      expect(repairResponse.status).toBe(200);
      expect(await readJson(repairResponse)).toMatchObject({
        status: "scheduled_when_idle",
        activeThreadCount: 1,
      });
      expect(rpcCommands).toEqual([
        {
          type: "host.macos_permissions.repair_launch_agent",
          restart: false,
        },
      ]);

      const recheck = await harness.app.request(
        `/api/v1/hosts/${host.id}/macos-permissions`,
      );

      expect(await readJson(recheck)).toMatchObject({
        launchAgentRepair: { pendingWhenIdle: true },
      });

      const didRunWhileActive = await maybeRunPendingMacosLaunchAgentRepair(
        harness.deps,
        host.id,
      );

      expect(didRunWhileActive).toBe(false);

      harness.deps.db
        .update(threads)
        .set({ status: "idle" })
        .where(eq(threads.id, thread.id))
        .run();

      const didRunWhenIdle = await maybeRunPendingMacosLaunchAgentRepair(
        harness.deps,
        host.id,
      );

      expect(didRunWhenIdle).toBe(true);
      expect(rpcCommands).toEqual([
        {
          type: "host.macos_permissions.repair_launch_agent",
          restart: false,
        },
        {
          type: "host.macos_permissions.repair_launch_agent",
          restart: true,
        },
      ]);

      const statusResponse = await harness.app.request(
        `/api/v1/hosts/${host.id}/macos-permissions`,
      );

      expect(statusResponse.status).toBe(200);

      const statusBody = (await readJson(
        statusResponse,
      )) as HostMacosPermissionsResponse;

      expect(statusBody.launchAgentRepair).toEqual({
        pendingWhenIdle: false,
        activeThreadCount: 0,
      });

      scheduleMacosLaunchAgentRepairWhenIdle(harness.deps, host.id);
      clearPendingMacosLaunchAgentRepair(harness.deps.db, host.id);
      observeHostRpcErrorForMacosPermissions(harness.deps, {
        hostId: host.id,
        command: {
          type: "host.browse_directory",
          path: "/Users/alex/Downloads",
        },
        errorCode: "EACCES",
        errorMessage:
          "EACCES: permission denied, scandir '/Users/alex/Downloads'",
      });
    },
  );
});
