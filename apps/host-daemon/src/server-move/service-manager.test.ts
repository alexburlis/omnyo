import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import type { ServiceDefinition } from "./service-definition.js";
import {
  LAUNCHD_RESTART_SCRIPT,
  restartService,
  type DetachedSpawnRequest,
  type ServerMoveCommandRunner,
} from "./service-manager.js";

function definition(
  manager: ServiceDefinition["manager"],
  unitName: string,
): ServiceDefinition {
  return {
    manager,
    path: `/services/${unitName}`,
    unitName,
    programArguments: ["node", "omnyo-app", "start"],
    environment: { OMNYO_DATA_DIR: "/data" },
    content: "",
  };
}

describe("restartService", () => {
  it.each([
    ["systemd-user", "--user"],
    ["systemd-system", "--system"],
  ] as const)(
    "reloads and restarts a %s unit without blocking on its own stop",
    async (manager, scope) => {
      const commands: string[][] = [];

      const runCommand: ServerMoveCommandRunner = async (command, args) => {
        commands.push([command, ...args]);
      };

      const spawnDetached = vi.fn(async () => 1);

      await restartService({
        definition: definition(manager, "omnyo-host-daemon-old-me.service"),
        runCommand,
        spawnDetached,
        uid: 1000,
        logPath: "/data/logs/server-move.log",
      });

      expect(commands).toEqual([
        ["systemctl", scope, "daemon-reload"],
        [
          "systemctl",
          scope,
          "restart",
          "--no-block",
          "omnyo-host-daemon-old-me.service",
        ],
      ]);
      expect(spawnDetached).not.toHaveBeenCalled();
    },
  );

  it("does not restart when daemon-reload fails", async () => {
    const commands: string[][] = [];

    const runCommand: ServerMoveCommandRunner = async (command, args) => {
      commands.push([command, ...args]);
      throw new Error("Failed to connect to bus");
    };

    await expect(
      restartService({
        definition: definition("systemd-user", "omnyo-host-daemon-x.service"),
        runCommand,
        spawnDetached: vi.fn(async () => 1),
        uid: 1000,
        logPath: "/data/logs/server-move.log",
      }),
    ).rejects.toThrow("Failed to connect to bus");
    expect(commands).toEqual([["systemctl", "--user", "daemon-reload"]]);
  });

  it("hands a launch agent restart to a detached helper that boots out then bootstraps", async () => {
    const requests: DetachedSpawnRequest[] = [];
    const runCommand = vi.fn<ServerMoveCommandRunner>(async () => undefined);

    await restartService({
      definition: {
        ...definition("launchd", "app.omnyo.host-daemon.old-me"),
        path: "/Users/me/Library/LaunchAgents/app.omnyo.host-daemon.old-me.plist",
      },
      runCommand,
      spawnDetached: async (request) => {
        requests.push(request);

        return 4242;
      },
      uid: 501,
      logPath: "/data/logs/server-move.log",
    });

    expect(runCommand).not.toHaveBeenCalled();
    expect(requests).toEqual([
      {
        command: process.execPath,
        args: [
          "-e",
          LAUNCHD_RESTART_SCRIPT,
          "--",
          "gui/501",
          "/Users/me/Library/LaunchAgents/app.omnyo.host-daemon.old-me.plist",
        ],
        env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
        logPath: "/data/logs/server-move.log",
      },
    ]);
  });

  it("boots out before retrying bootstrap with the same plist argument", async () => {
    const plist = "/Users/me a/Library/LaunchAgents/app's service.plist";

    const spawnSync = vi
      .fn()
      .mockReturnValueOnce({ status: 1 })
      .mockReturnValueOnce({ status: 1 })
      .mockReturnValueOnce({ status: 0 });

    const sleep = vi.fn(async () => {});
    const process = { argv: ["node", "gui/501", plist] };

    await runInNewContext(LAUNCHD_RESTART_SCRIPT, {
      process,
      require: (name: string) =>
        name === "node:child_process" ? { spawnSync } : { setTimeout: sleep },
    });

    expect(spawnSync.mock.calls).toEqual([
      ["/bin/launchctl", ["bootout", "gui/501", plist], { stdio: "ignore" }],
      ["/bin/launchctl", ["bootstrap", "gui/501", plist], { stdio: "inherit" }],
      ["/bin/launchctl", ["bootstrap", "gui/501", plist], { stdio: "inherit" }],
    ]);
    expect(sleep.mock.calls).toEqual([[1000], [1000]]);
    expect(process).not.toHaveProperty("exitCode");
  });
});
